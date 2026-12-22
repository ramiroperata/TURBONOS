import corporateCatalogData from "@/data/corporate_bonds_catalog.json";
import { computeCorporateBondsRows } from "@/engine/ecosystemEngine";
import { MIN_DAYS_TO_ANNUALIZE } from "@/engine/yieldToWorstEngine";
import { writeCorporateSnapshot, type UpsertSnapshotResult } from "@/lib/historyStore";
import { normalizeData912Quote, type RawData912Quote } from "@/lib/priceProviders";
import { fetchData912Rows, type FeedFetchOptions } from "@/lib/publicPriceFeeds";
import { fetchUstCurve } from "@/lib/ustCurve";
import type {
  CorporateBondItem,
  CorporateSnapshotEntry,
  DailyCorporateSnapshot,
  MarketQuote,
  UstCurve,
} from "@/types/turbonos";

/**
 * Foto diaria de las ONs en dólares. Guarda la punta y el último de todas las especies D y C,
 * estén o no en el catálogo: así una ON que se carga más adelante ya tiene su historia, y una
 * corrección de flujos permite recalcular las TIR desde el precio.
 */
export const DATA912_CORP_URL = "https://data912.com/live/arg_corp";

const catalog = (corporateCatalogData as { bonds: CorporateBondItem[] }).bonds;

const round = (v: number | null, digits: number) => (v === null ? null : Number(v.toFixed(digits)));

/** TIR de las ONs del catálogo en una sola moneda, sin que el motor caiga a la otra especie. */
function valuedEntries(
  basis: "mep" | "ccl",
  quotes: Record<string, MarketQuote>,
  ust: UstCurve,
  dateISO: string
): Record<string, Pick<CorporateSnapshotEntry, "price" | "teaPct" | "worstTeaPct" | "ustSpreadBps" | "duration">> {
  const speciesOf = (item: CorporateBondItem) => (basis === "mep" ? item.tickerMEP : item.tickerCCL);
  const items = catalog.filter((item) => quotes[speciesOf(item) ?? ""] !== undefined);
  const species = Object.fromEntries(items.map((item) => [speciesOf(item)!, quotes[speciesOf(item)!]]));
  const rows = computeCorporateBondsRows({
    catalog: items,
    corpQuotes: species,
    ustCurve: ust.points,
    usdPriceBasis: basis,
    usdYieldConvention: "sa",
    valuationDateISO: dateISO,
  });
  return Object.fromEntries(
    rows.flatMap((row) => {
      const quote = species[row.displayTicker];
      const traded = (quote.volume ?? 0) > 0 || (quote.operationsCount ?? 0) > 0;
      // Sin operaciones hoy ni puntas razonables, el último es de otra rueda: no es la TIR de hoy.
      if (row.price === null || row.impliedTirTeaPct === null || (row.priceWarning !== null && !traded)) return [];
      return [
        [
          row.displayTicker,
          {
            price: round(row.price, 4)!,
            teaPct: round(row.impliedTirTeaPct, 3)!,
            // Sin la cláusula leída, o con un rescate tan cercano que anualizarlo no dice nada, queda sin dato.
            ...(row.yieldToWorst && row.yieldToWorst.teaPct !== null && row.yieldToWorst.daysToDate >= MIN_DAYS_TO_ANNUALIZE
              ? { worstTeaPct: round(row.yieldToWorst.teaPct, 3)! }
              : {}),
            ...(row.modifiedDuration !== null ? { duration: round(row.modifiedDuration, 3)! } : {}),
            // La curva de respaldo es de otra fecha: con ella el spread guardado sería falso.
            ...(ust.source === "US_TREASURY_OFFICIAL" && row.spreadOverUstBps !== null
              ? { ustSpreadBps: row.spreadOverUstBps }
              : {}),
          },
        ] as const,
      ];
    })
  );
}

export function buildCorporateSnapshot(params: {
  rows: RawData912Quote[];
  ust: UstCurve;
  dateISO: string;
  capturedAt: string;
}): DailyCorporateSnapshot {
  const { rows, ust, dateISO, capturedAt } = params;
  const quotes: Record<string, MarketQuote> = {};
  for (const raw of rows) {
    const q = normalizeData912Quote(raw);
    if (q && /[DC]$/.test(q.ticker)) quotes[q.ticker] = q;
  }
  const valued = { ...valuedEntries("mep", quotes, ust, dateISO), ...valuedEntries("ccl", quotes, ust, dateISO) };
  const species: Record<string, CorporateSnapshotEntry> = {};
  for (const q of Object.values(quotes)) {
    const traded = (q.volume ?? 0) > 0 || (q.operationsCount ?? 0) > 0;
    // Un último sin operaciones ni puntas repite una rueda anterior.
    if (!traded && q.bid === null && q.ask === null) continue;
    species[q.ticker] = {
      ...(traded && q.last !== null ? { last: q.last } : {}),
      ...(q.bid !== null ? { bid: q.bid } : {}),
      ...(q.ask !== null ? { ask: q.ask } : {}),
      ...(q.volume !== null ? { volume: q.volume } : {}),
      ...valued[q.ticker],
    };
  }
  return {
    date: dateISO,
    capturedAt,
    ustAsOf: ust.source === "US_TREASURY_OFFICIAL" ? ust.asOfDate : null,
    species,
  };
}

export type CorporateCaptureResult =
  | ({ ok: boolean; speciesCaptured: number; yieldsCaptured: number } & UpsertSnapshotResult)
  | { ok: false; error: string };

/** Captura y guarda las ONs de la rueda. Nunca lanza: una falla acá no puede frenar la foto de los soberanos. */
export async function captureCorporateSnapshot(
  dateISO: string,
  options: FeedFetchOptions
): Promise<CorporateCaptureResult> {
  try {
    const [rows, ust] = await Promise.all([fetchData912Rows(DATA912_CORP_URL, options), fetchUstCurve(dateISO)]);
    const snapshot = buildCorporateSnapshot({ rows, ust, dateISO, capturedAt: new Date().toISOString() });
    const entries = Object.values(snapshot.species);
    if (!entries.some((e) => e.last !== undefined)) throw new Error("Data912 no trae ONs en dólares operadas hoy");
    const saved = await writeCorporateSnapshot(snapshot);
    return {
      ok: saved.persisted,
      speciesCaptured: entries.length,
      yieldsCaptured: entries.filter((e) => e.teaPct !== undefined).length,
      ...saved,
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error("[cron/snapshot] ONs sin guardar:", error);
    return { ok: false, error };
  }
}
