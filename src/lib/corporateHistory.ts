import { addMonths, format, parseISO } from "date-fns";
import corporateCatalogData from "@/data/corporate_bonds_catalog.json";
import { diffCalendarDays, getSettlementDateTPlus1 } from "@/engine/dcfEngine";
import { computeCorporateBondsRows } from "@/engine/ecosystemEngine";
import { MIN_DAYS_TO_ANNUALIZE } from "@/engine/yieldToWorstEngine";
import { adjustFollowingBusinessDay, getMarketSessionAR, isArgTradingDay } from "@/lib/calendarAR";
import { writeCorporateSnapshot, type UpsertSnapshotResult } from "@/lib/historyStore";
import { normalizeData912Quote, type RawData912Quote } from "@/lib/priceProviders";
import { fetchData912Rows, type FeedFetchOptions } from "@/lib/publicPriceFeeds";
import { STATIC_UST_CURVE, fetchUstCurve } from "@/lib/ustCurve";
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
  dateISO: string,
  bonds: CorporateBondItem[] = catalog
): Record<string, Pick<CorporateSnapshotEntry, "price" | "teaPct" | "worstTeaPct" | "ustSpreadBps" | "duration">> {
  const speciesOf = (item: CorporateBondItem) => (basis === "mep" ? item.tickerMEP : item.tickerCCL);
  const items = bonds.filter((item) => quotes[speciesOf(item) ?? ""] !== undefined);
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
  const session = getMarketSessionAR(new Date(capturedAt));
  const quotes: Record<string, MarketQuote> = {};
  for (const raw of rows) {
    const q = normalizeData912Quote(raw, session);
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

/** Barra de `GET /broker/market-data/{symbol}/bars` de IOL. */
export interface IolBar {
  timestamp: number;
  close: number;
  volume: number;
}

/**
 * Cierre y nominales de cada rueda. IOL trae una barra por día, salvo los últimos dos, que vienen
 * con el intradiario: la última barra ya tiene el cierre y el volumen del día completo. Las barras
 * sin volumen repiten el cierre anterior y alguna viene con precio 0: no son una rueda operada.
 */
export function dailyClosesFromIolBars(bars: IolBar[]): Map<string, { close: number; volume: number }> {
  const lastBar = new Map<string, IolBar>();
  for (const bar of bars) {
    if (!Number.isFinite(bar?.timestamp)) continue;
    // Argentina es UTC−3 todo el año.
    const date = new Date((bar.timestamp - 3 * 3600) * 1000).toISOString().slice(0, 10);
    const prev = lastBar.get(date);
    if (!prev || bar.timestamp >= prev.timestamp) lastBar.set(date, bar);
  }
  return new Map(
    [...lastBar]
      .filter(([date, b]) => b.close > 0 && b.volume > 0 && isArgTradingDay(date))
      .map(([date, b]) => [date, { close: b.close, volume: b.volume }])
  );
}

/**
 * Primera liquidación con los flujos completos. El cronograma de una ON puede empezar después de
 * la emisión: antes del cupón previo al primero cargado, el precio incluía un pago que no figura.
 */
export function corporateFlowsValidFrom(item: CorporateBondItem): string | null {
  const first = item.cashflows?.[0];
  if (!first) return null;
  if (first.accrualStart) return first.accrualStart;
  const months = Math.max(1, Math.round(12 / Math.max(1, item.paymentsPerYear)));
  const prev = format(addMonths(parseISO(`${first.date}T12:00:00`), -months), "yyyy-MM-dd");
  return item.issueDate && item.issueDate > prev ? item.issueDate : adjustFollowingBusinessDay(prev);
}

/** Ruedas anteriores a `beforeISO` reconstruidas con los cierres de IOL. Sin puntas: IOL no las archiva. */
export function buildCorporateHistoryFromIol(params: {
  series: Array<{ ticker: string; bars: IolBar[] }>;
  /** Curvas del Tesoro ordenadas por fecha. Cada rueda usa la última publicada hasta ese día. */
  ustCurves: UstCurve[];
  beforeISO: string;
}): DailyCorporateSnapshot[] {
  const { series, ustCurves, beforeISO } = params;
  const known = new Set(catalog.flatMap((item) => [item.tickerMEP, item.tickerCCL]));
  const byDate = new Map<string, Record<string, MarketQuote>>();
  for (const { ticker, bars } of series) {
    if (!known.has(ticker)) continue;
    for (const [date, { close, volume }] of dailyClosesFromIolBars(bars ?? [])) {
      if (date >= beforeISO) continue;
      const quotes = byDate.get(date) ?? {};
      const quote = normalizeData912Quote({ symbol: ticker, c: close, v: volume }, "CLOSED");
      if (quote) quotes[ticker] = quote;
      byDate.set(date, quotes);
    }
  }
  return [...byDate]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, quotes]) => {
      const settle = getSettlementDateTPlus1(date);
      const valuable = catalog.filter((item) => {
        const validFrom = corporateFlowsValidFrom(item);
        return validFrom !== null && settle >= validFrom;
      });
      // Más de una semana sin curva es un hueco en los datos del Tesoro, no un feriado.
      const latest = ustCurves.filter((c) => c.asOfDate <= date).at(-1);
      const ust = latest && diffCalendarDays(latest.asOfDate, date) <= 7 ? latest : STATIC_UST_CURVE;
      const valued = {
        ...valuedEntries("mep", quotes, ust, date, valuable),
        ...valuedEntries("ccl", quotes, ust, date, valuable),
      };
      return {
        date,
        capturedAt: `${date}T20:00:00.000Z`,
        ustAsOf: ust === STATIC_UST_CURVE ? null : ust.asOfDate,
        species: Object.fromEntries(
          Object.values(quotes).map((q) => [q.ticker, { last: q.last!, volume: q.volume!, ...valued[q.ticker] }])
        ),
      };
    });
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
