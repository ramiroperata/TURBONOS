import bondsCatalogData from "@/data/bonds_catalog.json";
import corporateCatalogData from "@/data/corporate_bonds_catalog.json";
import provincialCatalogData from "@/data/provinciales_catalog.json";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { BCRA_DAILY_REVALIDATE_SEC, BCRA_SERIES, CER_HISTORY_REVALIDATE_SEC } from "@/lib/bcraSeries";
import { fetchData912Histories, type Data912History } from "@/lib/data912History";
import { buildFxHistory, type FxHistoryPoint } from "@/lib/historyBackfill";
import { readCorporateSnapshotDates, readStoredSnapshots } from "@/lib/historyStore";
import { getKvConfig, kvCommand } from "@/lib/kvRest";
import { fetchBcraPoints } from "@/lib/macro/sources/bcra";
import { SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import { paysInDollars, type PayingBond } from "@/lib/pastBondFlows";
import {
  HISTORY_MIN_DATE,
  adjustSplits,
  bondPayments,
  cleanCloses,
  parseFeedKey,
  type RawClose,
} from "@/lib/portfolio/historyPayload";
import { MATURED_BONDS_FILE } from "@/lib/maturedBonds";
import { provincialBondsWithSchedule } from "@/lib/provincialBonds";
import type { Ccy, FeedKey, HistoryPayment, LastTrade, PriceAdjustment } from "@/types/portfolio";
import type {
  BondCatalogItem,
  CorporateBondItem,
  CorporateSnapshotEntry,
  DailyCorporateSnapshot,
  DailyMarketSnapshot,
  DailySeriesPoint,
  ProvincialBondItem,
} from "@/types/turbonos";

/** Historia limpia de un precio: sin ruedas corruptas y con los splits ajustados. */
export interface CleanHistory {
  currency: Ccy;
  /** De la rueda más vieja a la más nueva. */
  closes: Array<{ date: string; close: number }>;
  payments: HistoryPayment[];
  adjustments: PriceAdjustment[];
  /** Solo acciones y CEDEARs: lo operado de un bono suma todas sus especies. */
  lastTrade?: LastTrade;
  /** Operado en cada rueda, en pesos y sin ajustar por splits: el monto no cambia. Solo acciones y CEDEARs. */
  turnoverArs?: ReadonlyMap<string, number>;
}

/** Lo que no llegó en este tiempo queda como falla, para contestar antes de que corte el servidor. */
const DATA912_BUDGET_MS = 20_000;
/** Un poco antes de la primera rueda: el CER de un pago es el de 10 días hábiles antes. */
const BCRA_FROM = "2018-11-01";
const PLAZO_FIJO_SERIES = 12;
const FX_KEYS = ["bonds:AL30", "bonds:AL30D", "bonds:AL30C"] as const;

const bcraBreaker = new SourceBreaker();

// ---------------------------------------------------------------------------
// Catálogo por especie
// ---------------------------------------------------------------------------

type Species = "ars" | "mep" | "ccl";

export interface BondSpecies {
  bond: PayingBond;
  species: Species;
  currency: Ccy;
}

const bondsBySpecies: ReadonlyMap<string, BondSpecies> = new Map(
  [
    ...(bondsCatalogData as unknown as { bonds: BondCatalogItem[] }).bonds,
    ...provincialBondsWithSchedule(provincialCatalogData as ProvincialBondItem[]),
    ...(corporateCatalogData as unknown as { bonds: CorporateBondItem[] }).bonds.map((b) => ({ ...b, cashflows: b.cashflows ?? [] })),
    ...MATURED_BONDS_FILE.bonds,
    ...MATURED_BONDS_FILE.corporate.map((b) => ({ ...b, cashflows: b.cashflows ?? [] })),
  ].flatMap((bond): Array<[string, BondSpecies]> => [
    [bond.ticker, { bond, species: "ars", currency: "ARS" }],
    ...(paysInDollars(bond) && bond.tickerMEP ? [[bond.tickerMEP, { bond, species: "mep", currency: "USD" }] as [string, BondSpecies]] : []),
    ...(paysInDollars(bond) && bond.tickerCCL ? [[bond.tickerCCL, { bond, species: "ccl", currency: "USD" }] as [string, BondSpecies]] : []),
  ])
);

export const bondOfSpecies = (ticker: string): BondSpecies | undefined => bondsBySpecies.get(ticker);

// ---------------------------------------------------------------------------
// Lo guardado en la base, para lo que Data912 no tiene
// ---------------------------------------------------------------------------

/**
 * Cierres de un bono en las fotos diarias. El precio guardado es el de la especie D en los que pagan en
 * dólares y el de pesos en el resto: de las otras especies no hay nada guardado.
 */
export function storedBondCloses(snapshots: readonly DailyMarketSnapshot[], { bond, species }: BondSpecies): RawClose[] {
  if (species !== (paysInDollars(bond) ? "mep" : "ars")) return [];
  return snapshots.flatMap((s) => {
    const price = s.bonds[bond.ticker]?.price;
    return typeof price === "number" && price > 0 ? [{ date: s.date, close: price }] : [];
  });
}

/** Precio de la foto de una ON: el que se usó para su TIR, o el último operado. */
export const corporateClose = (e: CorporateSnapshotEntry | undefined): number | null => e?.price ?? e?.last ?? null;

/** Un año de ruedas: cada día trae cientos de especies y leer más tarda demasiado. */
const CORPORATE_SESSIONS = 260;
const CORPORATE_BATCH = 25;
const CORPORATE_HASH_KEY = "turbonos:history:corporate:v1";
/** Precios de las ONs del catálogo por día. Un día guardado no cambia, salvo el último. */
const corporateDays = new Map<string, Record<string, number>>();

async function loadCorporateDays(todayISO: string): Promise<Map<string, Record<string, number>>> {
  const kv = getKvConfig();
  if (!kv) return new Map();
  const dates = (await readCorporateSnapshotDates()).slice(-CORPORATE_SESSIONS);
  const pending = dates.filter((d) => d === todayISO || !corporateDays.has(d));
  const batches: string[][] = [];
  for (let i = 0; i < pending.length; i += CORPORATE_BATCH) batches.push(pending.slice(i, i + CORPORATE_BATCH));
  await Promise.all(
    batches.map(async (batch) => {
      const values = await kvCommand(kv, ["HMGET", CORPORATE_HASH_KEY, ...batch], 10_000);
      if (!Array.isArray(values)) throw new Error("La base devolvió una respuesta inesperada");
      batch.forEach((date, i) => {
        const raw: unknown = values[i];
        if (typeof raw !== "string") return;
        try {
          const { species } = JSON.parse(raw) as DailyCorporateSnapshot;
          corporateDays.set(
            date,
            Object.fromEntries(
              Object.entries(species ?? {}).flatMap(([ticker, entry]): Array<[string, number]> => {
                const close = bondsBySpecies.has(ticker) ? corporateClose(entry) : null;
                return close !== null && close > 0 ? [[ticker, close]] : [];
              })
            )
          );
        } catch {
          // Un día ilegible no invalida el resto.
        }
      });
    })
  );
  return corporateDays;
}

// ---------------------------------------------------------------------------
// Carga
// ---------------------------------------------------------------------------

export interface HistoryBundle {
  histories: Partial<Record<FeedKey, CleanHistory>>;
  /** Días con cierre de AL30, también los que se descartaron por tener mal el precio. */
  sessions: Array<{ date: string }>;
  fx: FxHistoryPoint[];
  cer: DailySeriesPoint[];
  official: DailySeriesPoint[];
  plazoFijo: DailySeriesPoint[];
  tamar: DailySeriesPoint[];
  /** Alguna fuente no contestó: conviene volver a pedir pronto. */
  isPartial: boolean;
}

async function loadBcra(todayISO: string) {
  const load = (id: number, revalidateSec: number) =>
    fetchBcraPoints(id, { desde: BCRA_FROM, hasta: todayISO, allowsNonPositive: false, revalidateSec }, bcraBreaker);
  const results = await Promise.allSettled([
    load(BCRA_SERIES.CER, CER_HISTORY_REVALIDATE_SEC),
    load(BCRA_SERIES.A3500, BCRA_DAILY_REVALIDATE_SEC),
    load(PLAZO_FIJO_SERIES, BCRA_DAILY_REVALIDATE_SEC),
    load(BCRA_SERIES.TAMAR_TNA, BCRA_DAILY_REVALIDATE_SEC),
  ]);
  const [cer, official, plazoFijo, tamar] = results.map((r) =>
    r.status === "fulfilled" ? r.value.map(([date, value]) => ({ date, value })) : []
  );
  return { cer, official, plazoFijo, tamar, failed: results.some((r) => r.status === "rejected") };
}

/** Todo lo que necesita la respuesta de la historia. Una fuente caída deja su parte vacía. */
export async function loadHistoryBundle(keys: readonly FeedKey[]): Promise<HistoryBundle> {
  const todayISO = getTodayBuenosAiresISO();
  const wanted = [...new Set<FeedKey>([...FX_KEYS, ...keys])].flatMap((key) => parseFeedKey(key) ?? []);
  const [fetched, bcra] = await Promise.all([fetchData912Histories(wanted, DATA912_BUDGET_MS), loadBcra(todayISO)]);
  const byKey = new Map<string, Data912History>(wanted.map((w, i) => [w.key, fetched[i]]));
  const cleaned = new Map(wanted.map((w) => [w.key, cleanCloses(byKey.get(w.key)?.points ?? [])]));
  let isPartial = bcra.failed || fetched.some((h) => h.failed);

  // La última rueda también lleva dólar: sale de los mismos cierres que los precios.
  const tomorrow = new Date(Date.parse(`${todayISO}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const [ars, mep, cable] = FX_KEYS.map((k) => cleaned.get(k) ?? []);
  const fx = buildFxHistory({ ars, mep, cable }, tomorrow);
  const mepAt = (date: string) => fx.findLast((p) => p.date <= date && p.mep !== null)?.mep ?? null;
  const cerByDate = new Map(bcra.cer.map((p) => [p.date, p.value]));

  const unresolved = wanted.filter((w) => w.kind === "bonds" && cleaned.get(w.key)?.length === 0 && bondOfSpecies(w.ticker));
  if (unresolved.length > 0) {
    const isOn = (ticker: string) => "couponTnaPct" in (bondOfSpecies(ticker)?.bond ?? {});
    const needsBonds = unresolved.some((w) => !isOn(w.ticker));
    const needsOns = unresolved.some((w) => isOn(w.ticker) && bondOfSpecies(w.ticker)?.species !== "ars");
    const [stored, days] = await Promise.all([
      needsBonds ? readStoredSnapshots() : null,
      needsOns
        ? loadCorporateDays(todayISO).catch((err: unknown) => {
            console.warn("[portfolio/history] Historia de ONs no disponible:", String(err));
            return null;
          })
        : undefined,
    ]);
    if (stored?.readOk === false || days === null) isPartial = true;
    for (const { key, ticker } of unresolved) {
      const species = bondOfSpecies(ticker)!;
      const closes = isOn(ticker)
        ? [...(days ?? [])]
            .flatMap(([date, prices]) => (prices[ticker] ? [{ date, close: prices[ticker] }] : []))
            .sort((a, b) => a.date.localeCompare(b.date))
        : storedBondCloses(stored?.snapshots ?? [], species);
      cleaned.set(key, cleanCloses(closes));
    }
  }

  const histories: HistoryBundle["histories"] = {};
  for (const { key, kind, ticker } of wanted) {
    const points = cleaned.get(key) ?? [];
    if (points.length === 0) continue;
    if (kind !== "bonds") {
      const { date, volume } = points[points.length - 1];
      histories[key] = {
        currency: "ARS",
        payments: [],
        ...adjustSplits(key, points),
        ...(volume !== undefined && volume > 0 ? { lastTrade: { date, volume } } : {}),
        turnoverArs: new Map(points.flatMap((p): Array<[string, number]> => (p.volume ? [[p.date, p.close * p.volume]] : []))),
      };
      continue;
    }
    // Sin el bono en el catálogo no se sabe qué pagó, y cada pago parecería una caída.
    const species = bondOfSpecies(ticker);
    if (!species) continue;
    histories[key] = {
      currency: species.currency,
      closes: points.map(({ date, close }) => ({ date, close })),
      payments: bondPayments(species.bond, {
        currency: species.currency,
        fromISO: points[0].date,
        toISO: points[points.length - 1].date,
        cerByDate,
        mepAt,
      }),
      adjustments: [],
    };
  }

  return {
    histories,
    sessions: (byKey.get(FX_KEYS[0])?.points ?? []).filter((p) => p.date >= HISTORY_MIN_DATE).map(({ date }) => ({ date })),
    fx,
    cer: bcra.cer,
    official: bcra.official,
    plazoFijo: bcra.plazoFijo,
    tamar: bcra.tamar,
    isPartial,
  };
}

/** Historias desde 2019, del servidor. Falta la que ninguna fuente tiene. */
export async function loadCleanHistories(keys: readonly FeedKey[]): Promise<Partial<Record<FeedKey, CleanHistory>>> {
  const { histories } = await loadHistoryBundle(keys);
  return Object.fromEntries(keys.flatMap((key) => (histories[key] ? [[key, histories[key]]] : [])));
}
