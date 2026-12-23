/**
 * Motor puro de Valor Relativo con historia real:
 * - Z-scores móviles causales (out-of-sample) y bandas ±1σ / ±2σ.
 * - Vida media de reversión a la media (proceso Ornstein-Uhlenbeck por OLS).
 * - Universo de spreads: legislación (GD vs AL), pendiente entre tramos, butterflies,
 *   canje CCL/MEP, relativo CER y riesgo país (EMBI).
 *
 * Los spreads entre bonos distintos se miden en TIR (pb), no en precio: AL30/GD30
 * amortizan 8 VN cada 9/1 y 9/7 y el precio cae ~12% sin que cambie el valor
 * relativo; un ratio o butterfly de precios dispara z-scores falsos de −3σ/−5σ en
 * cada corte y no es neutral a duration. Los soberanos del canje 2020 tienen el contrato
 * completo (ver sovereignUsdTerms), así que su TIR se calcula para toda la historia de
 * precios. En el resto solo desde el último pago (antes el precio incluía flujos que el
 * catálogo ya no lista), y para atrás se usan las TIR que guardó el cron.
 * El par CER sigue la misma regla con TIR real: precio, flujos reales y CER oficial del
 * BCRA con el lag de 10 hábiles, con la misma cuenta que dcfEngine.
 */
import { addDays, addMonths, format, parseISO } from "date-fns";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { buildBondTrack, historicalSettlementDate } from "@/engine/bondTrack";
import { USD_TERMS_VALID_FROM, contractualUsdFlows, fullUsdFlows } from "@/lib/sovereignUsdTerms";
import { cerReferenceDate } from "@/engine/cerProjection";
import {
  buildCerRealFlows,
  computeImpliedTEA,
  diffCalendarDays,
  getSettlementDateTPlus1,
} from "@/engine/dcfEngine";
import type { SignalEvidence } from "@/engine/signalBacktestEngine";
import type { BondCatalogItem, DailyMarketSnapshot } from "@/types/turbonos";

export type RelativeValueCategory =
  | "legislation"
  | "parity_ratio"
  | "butterfly"
  | "fx_canje"
  | "cer_relative"
  | "macro";

export interface HistoricalPricePoint {
  date: string;
  close: number;
  /** Operado de la rueda según la fuente. 0 = el cierre es de una rueda anterior. */
  volume?: number;
}

export interface RelativeValuePoint {
  date: string;
  value: number;
  mean: number | null;
  std: number | null;
  upper1: number | null;
  lower1: number | null;
  upper2: number | null;
  lower2: number | null;
  zScore: number | null;
}

export interface RelativeValueSeries {
  id: string;
  label: string;
  category: RelativeValueCategory;
  unit: "%" | "ratio" | "pts" | "pb";
  description: string;
  legs: string[];
  windowDays: number;
  totalPoints: number;
  latestDate: string | null;
  currentValue: number | null;
  mean: number | null;
  std: number | null;
  zScore: number | null;
  percentile: number | null;
  halfLifeDays: number | null;
  signal: "rich" | "cheap" | "neutral" | "nodata";
  signalLabel: string;
  /** Por qué el par no tiene historia suficiente. Ausente si alcanza. */
  insufficientReason?: string;
  points: RelativeValuePoint[];
}

export interface RelativeValueApiResponse {
  source: "data912_historical" | "partial" | "empty";
  updatedAt: string;
  windowDays: number;
  series: RelativeValueSeries[];
  tickersLoaded: string[];
  /** Prueba histórica de cada señal, por id de serie. */
  evidence?: Record<string, SignalEvidence>;
}

const MIN_WINDOW_OBS = 20;

/** Patas del par CER, medidas en TIR real. */
export const CER_PAIR_TICKERS = ["TX28", "DICP"] as const;

/** Días corridos previos al primer corte útil: cubren el lag de 10 hábiles más feriados. */
const CER_LOOKBACK_DAYS = 25;
/** El BCRA publica el CER hasta el 15 del mes siguiente. */
const CER_LOOKAHEAD_DAYS = 45;

/**
 * Estima la vida media de reversión (en ruedas) mediante OLS sobre:
 * Δx_t = α + β * x_{t-1} + ε_t
 * Si β < 0 y 1 + β > 0, half-life = -ln(2) / ln(1 + β).
 */
export function computeMeanReversionHalfLife(values: number[]): number | null {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length < 30) return null;

  const n = clean.length - 1;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += clean[i];
    sumY += clean[i + 1] - clean[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let cov = 0;
  let varX = 0;
  for (let i = 0; i < n; i++) {
    const dx = clean[i] - meanX;
    const dy = clean[i + 1] - clean[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
  }
  if (varX <= 1e-12) return null;

  const beta = cov / varX;
  if (!(beta < -0.001) || 1 + beta <= 0) return null;

  const halfLife = -Math.log(2) / Math.log(1 + beta);
  if (!Number.isFinite(halfLife) || halfLife <= 0) return null;
  return Number(Math.min(250, Math.max(1, halfLife)).toFixed(1));
}

function signalLabelFor(
  category: RelativeValueCategory,
  signal: RelativeValueSeries["signal"],
  legs: string[]
): string {
  if (signal === "nodata") return "Historia insuficiente";
  if (signal === "neutral") return "En rango";
  if (category === "legislation" && legs.length >= 2) {
    return signal === "rich"
      ? `Prima NY cara (ir a ${legs[1]})`
      : `Prima NY barata (ir a ${legs[0]})`;
  }
  if (category === "fx_canje") {
    return signal === "rich" ? "Canje caro (alto)" : "Canje barato (bajo)";
  }
  if (category === "macro") {
    return signal === "rich" ? "Riesgo país alto vs media" : "Riesgo país comprimido";
  }
  if (category === "cer_relative" && legs.length >= 2) {
    // Spread de TIR legs[0] − legs[1]: alto = legs[0] rinde de más, o sea está barato.
    return `${legs[0]} ${signal === "rich" ? "barato" : "caro"} contra ${legs[1]}`;
  }
  return signal === "rich" ? "Spread caro (+σ)" : "Spread barato (−σ)";
}

export function buildRelativeValueSeries(params: {
  id: string;
  label: string;
  category: RelativeValueCategory;
  unit: RelativeValueSeries["unit"];
  description: string;
  legs: string[];
  rawPoints: Array<{ date: string; value: number }>;
  windowDays: number;
  maxReturnPoints?: number;
}): RelativeValueSeries {
  const {
    id,
    label,
    category,
    unit,
    description,
    legs,
    rawPoints,
    windowDays,
    maxReturnPoints = 320,
  } = params;

  const sorted = [...rawPoints]
    .filter((p) => Number.isFinite(p.value))
    .sort((a, b) => a.date.localeCompare(b.date));

  const points: RelativeValuePoint[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = Math.max(0, i - windowDays);
    // Ventana causal (no incluye el punto i para evitar look-ahead en z-score)
    const slice = sorted.slice(start, i);
    if (slice.length < MIN_WINDOW_OBS) {
      points.push({
        date: sorted[i].date,
        value: Number(sorted[i].value.toFixed(4)),
        mean: null,
        std: null,
        upper1: null,
        lower1: null,
        upper2: null,
        lower2: null,
        zScore: null,
      });
      continue;
    }
    const mean = slice.reduce((a, p) => a + p.value, 0) / slice.length;
    const variance =
      slice.reduce((a, p) => a + Math.pow(p.value - mean, 2), 0) /
      Math.max(1, slice.length - 1);
    const std = Math.sqrt(variance);
    const zScore = std > 1e-8 ? (sorted[i].value - mean) / std : 0;

    points.push({
      date: sorted[i].date,
      value: Number(sorted[i].value.toFixed(4)),
      mean: Number(mean.toFixed(4)),
      std: Number(std.toFixed(4)),
      upper1: Number((mean + std).toFixed(4)),
      lower1: Number((mean - std).toFixed(4)),
      upper2: Number((mean + 2 * std).toFixed(4)),
      lower2: Number((mean - 2 * std).toFixed(4)),
      zScore: Number(zScore.toFixed(2)),
    });
  }

  const latest = points[points.length - 1] ?? null;
  const recentRaw = sorted.slice(-windowDays).map((p) => p.value);
  let percentile: number | null = null;
  if (latest && recentRaw.length >= MIN_WINDOW_OBS) {
    const below = recentRaw.filter((v) => v < latest.value).length;
    percentile = Number(((below / recentRaw.length) * 100).toFixed(1));
  }

  const halfLifeDays = computeMeanReversionHalfLife(recentRaw);

  let signal: RelativeValueSeries["signal"] = "nodata";
  if (latest && latest.zScore !== null) {
    if (latest.zScore >= 1.5) signal = "rich";
    else if (latest.zScore <= -1.5) signal = "cheap";
    else signal = "neutral";
  }

  return {
    id,
    label,
    category,
    unit,
    description,
    legs,
    windowDays,
    totalPoints: sorted.length,
    latestDate: latest?.date ?? null,
    currentValue: latest?.value ?? null,
    mean: latest?.mean ?? null,
    std: latest?.std ?? null,
    zScore: latest?.zScore ?? null,
    percentile,
    halfLifeDays,
    signal,
    signalLabel: signalLabelFor(category, signal, legs),
    points: points.slice(-maxReturnPoints),
  };
}

function toDateMap(series?: HistoricalPricePoint[]): Map<string, number> {
  const map = new Map<string, number>();
  if (!series) return map;
  for (const pt of series) {
    if (pt.date && Number.isFinite(pt.close) && pt.close > 0) {
      map.set(pt.date, pt.close);
    }
  }
  return map;
}

function alignAndCompute(
  maps: Array<Map<string, number>>,
  fn: (vals: number[]) => number | null
): Array<{ date: string; value: number }> {
  if (maps.length === 0) return [];
  const baseDates = Array.from(maps[0].keys()).sort();
  const out: Array<{ date: string; value: number }> = [];
  for (const date of baseDates) {
    const vals: number[] = [];
    let ok = true;
    for (const m of maps) {
      const v = m.get(date);
      if (v === undefined || !Number.isFinite(v) || v <= 0) {
        ok = false;
        break;
      }
      vals.push(v);
    }
    if (!ok) continue;
    const computed = fn(vals);
    if (computed !== null && Number.isFinite(computed)) {
      out.push({ date, value: computed });
    }
  }
  return out;
}

/** Meses entre cupones inferidos del catálogo (1, 3 o 6). */
function couponPeriodMonths(bond: BondCatalogItem): number {
  if (bond.cashflows.length < 2) return 6;
  const gap = diffCalendarDays(bond.cashflows[0].date, bond.cashflows[1].date);
  return gap <= 45 ? 1 : gap <= 120 ? 3 : 6;
}

/**
 * Primera liquidación para la que los flujos del catálogo están completos: el catálogo
 * arranca en el próximo pago, así que una rueda que liquidó antes del pago anterior
 * cotizaba con un flujo que ya no figura.
 */
export function catalogFlowsValidFrom(bond: BondCatalogItem): string | null {
  const first = bond.cashflows[0]?.date;
  if (!first) return null;
  const prev = addMonths(parseISO(`${first}T12:00:00`), -couponPeriodMonths(bond));
  return adjustFollowingBusinessDay(format(prev, "yyyy-MM-dd"));
}

/** Descarta TIR absurdas, que salen de un precio mal cargado. */
const inUsdYieldRange = (y: number | null | undefined): number | null =>
  typeof y === "number" && Number.isFinite(y) && y > -20 && y < 150 ? y : null;

/**
 * Primera liquidación con flujos completos de un bono en dólares: los del canje 2020 tienen el
 * contrato entero reconstruido; el resto depende de lo que liste el catálogo.
 */
export function usdFlowsValidFrom(bond: BondCatalogItem): string | null {
  return contractualUsdFlows(bond) ? USD_TERMS_VALID_FROM : catalogFlowsValidFrom(bond);
}

/**
 * Lo que cobraba quien compró un bono en dólares en una rueda: los flujos posteriores a su
 * liquidación, incluidos los que ya se pagaron. Vacío antes de usdFlowsValidFrom.
 */
export function usdFlowsAtDate(bond: BondCatalogItem, date: string): Array<{ daysFromSettlement: number; nominalAmount: number }> {
  const validFrom = usdFlowsValidFrom(bond);
  const settle = historicalSettlementDate(date);
  if (validFrom === null || settle < validFrom) return [];
  const flows: Array<{ daysFromSettlement: number; nominalAmount: number }> = [];
  for (const cf of fullUsdFlows(bond)) {
    const pay = adjustFollowingBusinessDay(cf.date);
    const days = diffCalendarDays(settle, pay);
    if (days <= 0) continue;
    const amount = cf.amount ?? (cf.interest ?? 0) + (cf.amortization ?? 0);
    if (amount > 0) flows.push({ daysFromSettlement: days, nominalAmount: amount });
  }
  return flows;
}

/** TIR (TEA %) de un bono en dólares en una rueda. null antes de usdFlowsValidFrom. */
export function usdYieldAtDate(
  bond: BondCatalogItem,
  date: string,
  price: number
): number | null {
  const flows = usdFlowsAtDate(bond, date);
  if (flows.length === 0 || !(price > 0)) return null;
  return inUsdYieldRange(computeImpliedTEA(flows, price));
}

/** Rango de CER oficial que hace falta para recalcular el par CER. null si no hay bonos. */
export function cerHistoryWindow(
  catalog: BondCatalogItem[],
  todayISO: string
): { desde: string; hasta: string } | null {
  const from = CER_PAIR_TICKERS.map((tk) => catalog.find((b) => b.ticker === tk))
    .flatMap((bond) => (bond ? (catalogFlowsValidFrom(bond) ?? []) : []))
    .sort()[0];
  if (from === undefined) return null;
  const shift = (iso: string, days: number) =>
    format(addDays(parseISO(`${iso}T12:00:00`), days), "yyyy-MM-dd");
  return { desde: shift(from, -CER_LOOKBACK_DAYS), hasta: shift(todayISO, CER_LOOKAHEAD_DAYS) };
}

/** TIR real (%) admisible: fuera de esto, el precio o el CER de esa rueda están mal. */
const CER_REAL_YIELD_RANGE_PCT = [-20, 60] as const;

/**
 * TIR real (TEA %) de un bono CER en cada rueda, con la misma cuenta que dcfEngine y el
 * CER publicado para la liquidación T+1 menos el lag hábil del bono. null si la rueda es
 * anterior a catalogFlowsValidFrom o si falta el CER exacto de esa fecha (no se interpola).
 */
export function cerRealYieldAtDate(
  bond: BondCatalogItem,
  date: string,
  price: number,
  cerByDate: ReadonlyMap<string, number>
): number | null {
  const validFrom = catalogFlowsValidFrom(bond);
  if (validFrom === null || date < validFrom || !(price > 0)) return null;
  if (!bond.cerBase || bond.cerBase <= 0) return null;
  const settle = getSettlementDateTPlus1(date);
  const cer = cerByDate.get(cerReferenceDate(settle, bond.cerLagBusinessDays));
  if (cer === undefined || !(cer > 0)) return null;
  const y = computeImpliedTEA(buildCerRealFlows(bond, settle, cer / bond.cerBase), price);
  const [min, max] = CER_REAL_YIELD_RANGE_PCT;
  return y !== null && Number.isFinite(y) && y > min && y < max ? y : null;
}

/** TIR guardadas en los snapshots diarios, por ticker de catálogo. */
export function storedYieldsFromSnapshots(
  snapshots: DailyMarketSnapshot[]
): Record<string, Array<{ date: string; value: number }>> {
  const out: Record<string, Array<{ date: string; value: number }>> = {};
  for (const snap of snapshots) {
    for (const [tk, b] of Object.entries(snap.bonds ?? {})) {
      if (b?.yieldPct === null || b?.yieldPct === undefined) continue;
      (out[tk] ??= []).push({ date: snap.date, value: b.yieldPct });
    }
  }
  return out;
}

/**
 * Serie de TIR por fecha: la TIR guardada (calculada con los flujos vigentes en ese
 * momento) tiene prioridad; si no hay, se calcula del precio. catalogFlowsValidFrom
 * acota solo ese recálculo, nunca lo guardado: tras un corte de cupón, las ruedas
 * anteriores siguen aportando su TIR.
 */
function yieldMapFor(
  bond: BondCatalogItem | undefined,
  prices: HistoricalPricePoint[] | undefined,
  stored: Array<{ date: string; value: number }> | undefined,
  yieldAt: (bond: BondCatalogItem, date: string, price: number) => number | null = usdYieldAtDate
): Map<string, number> {
  const map = new Map<string, number>();
  if (bond && prices) {
    for (const pt of prices) {
      const y = yieldAt(bond, pt.date, pt.close);
      if (y !== null) map.set(pt.date, y);
    }
  }
  for (const pt of stored ?? []) {
    if (Number.isFinite(pt.value)) map.set(pt.date, pt.value);
  }
  return map;
}

/** Alinea por fecha mapas de valores que pueden ser negativos o cero (TIR). */
function alignValues(
  maps: Array<Map<string, number>>,
  fn: (vals: number[]) => number
): Array<{ date: string; value: number }> {
  if (maps.length === 0) return [];
  const out: Array<{ date: string; value: number }> = [];
  for (const date of Array.from(maps[0].keys()).sort()) {
    const vals = maps.map((m) => m.get(date));
    if (vals.some((v) => v === undefined || !Number.isFinite(v))) continue;
    const value = fn(vals as number[]);
    if (Number.isFinite(value)) out.push({ date, value });
  }
  return out;
}

export function computeRelativeValueUniverse(params: {
  pricesByTicker: Record<string, HistoricalPricePoint[]>;
  embiSeries: Array<{ date: string; value: number }>;
  windowDays: number;
  /** Catálogo por ticker (AL30, GD35…): flujos para pasar precios a TIR. */
  catalogByTicker?: Record<string, BondCatalogItem>;
  /** TIR diarias guardadas por el cron, por ticker de catálogo. */
  storedYieldsByTicker?: Record<string, Array<{ date: string; value: number }>>;
  /** CER oficial diario (BCRA, serie 30). Vacío si el BCRA no respondió. */
  cerSeries?: Array<{ date: string; value: number }>;
}): RelativeValueSeries[] {
  const { pricesByTicker, embiSeries, windowDays } = params;
  const catalogByTicker = params.catalogByTicker ?? {};
  const storedYields = params.storedYieldsByTicker ?? {};
  const mapOf = (tk: string) => toDateMap(pricesByTicker[tk]);
  // tk en especie D (AL30D): flujos del bono base (AL30).
  const yieldCache = new Map<string, Map<string, number>>();
  const yieldsOf = (tk: string) => {
    const cached = yieldCache.get(tk);
    if (cached) return cached;
    const base = tk.replace(/D$/, "");
    const bond = catalogByTicker[base];
    // Con el contrato completo alcanza una pasada de Newton: años de ruedas en milisegundos.
    const track = bond && contractualUsdFlows(bond) ? buildBondTrack(bond, pricesByTicker[tk] ?? []) : null;
    const map = yieldMapFor(
      bond,
      pricesByTicker[tk],
      storedYields[base],
      track ? (_, date) => inUsdYieldRange(track.get(date)?.yieldPct) : usdYieldAtDate
    );
    yieldCache.set(tk, map);
    return map;
  };
  const series: RelativeValueSeries[] = [];

  // 1. Spreads de legislación (GD vs AL/AE en USD MEP)
  const legPairs: Array<[string, string]> = [
    ["GD29D", "AL29D"],
    ["GD30D", "AL30D"],
    ["GD35D", "AL35D"],
    ["GD38D", "AE38D"],
    ["GD41D", "AL41D"],
  ];
  for (const [ny, arg] of legPairs) {
    // Spread de TIR Ley ARG − Ley NY en pb: alto = prima NY cara. En % de precio la
    // prima escalaba con la duration (AL29/GD29 casi nunca disparaba).
    const raw = alignValues([yieldsOf(ny), yieldsOf(arg)], ([yNy, yArg]) => (yArg - yNy) * 100);
    if (raw.length >= MIN_WINDOW_OBS) {
      const shortNy = ny.replace(/D$/, "");
      const shortArg = arg.replace(/D$/, "");
      series.push(
        buildRelativeValueSeries({
          id: `leg-${shortNy}-${shortArg}`,
          label: `${shortNy} vs ${shortArg}`,
          category: "legislation",
          unit: "pb",
          description: `Spread de TIR (pb) de ${shortArg} (Ley ARG) sobre ${shortNy} (Ley NY).`,
          legs: [shortNy, shortArg],
          rawPoints: raw,
          windowDays,
        })
      );
    }
  }

  // 2. Pendiente entre tramos: TIR largo − TIR corto (pb). Alto = corto caro.
  const ratioPairs: Array<[string, string, string]> = [
    ["AL30D", "AL35D", "Corto vs largo Ley ARG."],
    ["GD30D", "GD35D", "Corto vs largo Ley NY."],
    ["GD35D", "GD41D", "Cupón bajo vs cupón alto (Ley NY)."],
    ["GD38D", "GD35D", "Indenture 2005 (GD38) vs 2016 (GD35)."],
  ];
  for (const [a, b, desc] of ratioPairs) {
    const raw = alignValues([yieldsOf(a), yieldsOf(b)], ([ya, yb]) => (yb - ya) * 100);
    if (raw.length >= MIN_WINDOW_OBS) {
      const sa = a.replace(/D$/, "");
      const sb = b.replace(/D$/, "");
      series.push(
        buildRelativeValueSeries({
          id: `ratio-${sa}-${sb}`,
          label: `${sa} / ${sb}`,
          category: "parity_ratio",
          unit: "pb",
          description: `Spread de TIR ${sb} − ${sa} (pb). ${desc}`,
          legs: [sa, sb],
          rawPoints: raw,
          windowDays,
        })
      );
    }
  }

  // 3. Butterflies de TIR: (Corto + Largo) − 2 × Medio, en pb. Alto = panza cara.
  const flies: Array<[string, string, string]> = [
    ["GD30D", "GD35D", "GD41D"],
    ["AL30D", "AL35D", "AL41D"],
    ["GD35D", "GD38D", "GD46D"],
  ];
  for (const [s, m, l] of flies) {
    const raw = alignValues(
      [yieldsOf(s), yieldsOf(m), yieldsOf(l)],
      ([ys, ym, yl]) => (ys + yl - 2 * ym) * 100
    );
    if (raw.length >= MIN_WINDOW_OBS) {
      const ss = s.replace(/D$/, "");
      const sm = m.replace(/D$/, "");
      const sl = l.replace(/D$/, "");
      series.push(
        buildRelativeValueSeries({
          id: `fly-${ss}-${sm}-${sl}`,
          label: `Fly ${ss}/${sm}/${sl}`,
          category: "butterfly",
          unit: "pb",
          description: `Butterfly de TIR (${ss} + ${sl}) − 2×${sm} en pb.`,
          legs: [ss, sm, sl],
          rawPoints: raw,
          windowDays,
        })
      );
    }
  }

  // 4. Canje implícito CCL / MEP (AL30D / AL30C - 1)
  const canjeRaw = alignAndCompute([mapOf("AL30D"), mapOf("AL30C")], ([pD, pC]) => (pD / pC - 1) * 100);
  if (canjeRaw.length >= MIN_WINDOW_OBS) {
    series.push(
      buildRelativeValueSeries({
        id: "fx-canje-al30",
        label: "Canje CCL / MEP (AL30)",
        category: "fx_canje",
        unit: "%",
        description: "Costo implícito (%) de convertir dólar MEP a Cable vía AL30D/AL30C.",
        legs: ["AL30D", "AL30C"],
        rawPoints: canjeRaw,
        windowDays,
      })
    );
  }

  // 5. Relativo CER: TIR real TX28 − TIR real DICP (pb). Alto = TX28 barato. Se informa
  // siempre: sin historia suficiente queda como "nodata" con el motivo, nunca en precios.
  const cerByDate = new Map((params.cerSeries ?? []).map((p) => [p.date, p.value]));
  const realYieldsOf = (tk: string) =>
    yieldMapFor(catalogByTicker[tk], pricesByTicker[tk], storedYields[tk], (bond, date, price) =>
      cerRealYieldAtDate(bond, date, price, cerByDate)
    );
  const cerRaw = alignValues(
    [realYieldsOf("TX28"), realYieldsOf("DICP")],
    ([yTx28, yDicp]) => (yTx28 - yDicp) * 100
  );
  const cerSpread = buildRelativeValueSeries({
    id: "cer-tx28-dicp",
    label: "Spread TIR real TX28 − DICP",
    category: "cer_relative",
    unit: "pb",
    description: "TIR real del tramo medio CER (TX28) menos la del largo (DICP), en pb.",
    legs: ["TX28", "DICP"],
    rawPoints: cerRaw,
    windowDays,
  });
  if (cerRaw.length < MIN_WINDOW_OBS) {
    const cause =
      cerByDate.size === 0
        ? "El CER oficial del BCRA no está disponible y no alcanza la historia guardada."
        : "Falta historia de precios, CER o TIR guardadas.";
    cerSpread.insufficientReason = `Datos insuficientes: hacen falta al menos ${MIN_WINDOW_OBS} ruedas reales con TIR de ambos bonos. ${cause}`;
  }
  series.push(cerSpread);

  // 6. Macro: Riesgo País (EMBI)
  if (embiSeries.length >= MIN_WINDOW_OBS) {
    series.push(
      buildRelativeValueSeries({
        id: "macro-embi",
        label: "Riesgo País (EMBI)",
        category: "macro",
        unit: "pb",
        description: "Índice de spread soberano argentino (EMBI+) en puntos básicos.",
        legs: ["EMBI"],
        rawPoints: embiSeries.slice(-600),
        windowDays,
      })
    );
  }

  return series.sort((a, b) => Math.abs(b.zScore ?? -1) - Math.abs(a.zScore ?? -1));
}
