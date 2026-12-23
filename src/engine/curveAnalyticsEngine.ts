import type {
  BondValuation,
  MarketQuote,
  QuoteQuality,
  UsdYieldConvention,
  UstCurvePoint,
} from "@/types/turbonos";
import { subArgBusinessDays } from "@/lib/calendarAR";
import { isUnreliableQuote } from "@/lib/quoteMid";
import { fitYieldCurve } from "./analyticsEngine";
import { computeImpliedTEA, teaToSemiannualYield, type DiscountCurveResolver } from "./dcfEngine";
import { interpolateUstYield } from "./ecosystemEngine";
import { atPutHorizon, horizonFlows, horizonTicker } from "./putHorizon";
import { usdFlowsAtDate } from "./relativeValueEngine";

/**
 * Analítica de curva para soberanos y tasa fija:
 * - Z-spread sobre la curva UST cero cupón (bootstrapeada desde rendimientos par).
 * - Descomposición de retorno esperado: carry + roll-down con curva estática.
 * - Constructor de carteras bullet / barbell / ladder para una duration objetivo.
 */

// ---------------------------------------------------------------------------
// Z-spread
// ---------------------------------------------------------------------------

/**
 * Bootstrap de tasas cero (TEA, %) cada 6 meses hasta 30 años desde rendimientos par semestrales.
 * Hasta 1 año los rendimientos se toman como cero cupón (letras del Tesoro).
 */
export function bootstrapUstZeroCurve(ustCurve: UstCurvePoint[]): Array<{ years: number; zeroTeaPct: number }> {
  if (ustCurve.length === 0) return [];
  const out: Array<{ years: number; zeroTeaPct: number }> = [];
  const dfs: number[] = [];
  for (let n = 1; n <= 60; n++) {
    const t = n / 2;
    const par = interpolateUstYield(ustCurve, t) / 100;
    let df: number;
    if (t <= 1) {
      df = 1 / Math.pow(1 + par / 2, 2 * t);
    } else {
      const c = par / 2;
      const sumPrev = dfs.reduce((s, d) => s + d, 0);
      df = (1 - c * sumPrev) / (1 + c);
    }
    dfs.push(df);
    out.push({ years: t, zeroTeaPct: (Math.pow(df, -1 / t) - 1) * 100 });
  }
  return out;
}

function zeroAt(zero: Array<{ years: number; zeroTeaPct: number }>, years: number): number {
  if (zero.length === 0) return 0;
  if (years <= zero[0].years) return zero[0].zeroTeaPct;
  const last = zero[zero.length - 1];
  if (years >= last.years) return last.zeroTeaPct;
  const i = Math.min(zero.length - 2, Math.floor(years * 2) - 1);
  const p0 = zero[Math.max(0, i)];
  const p1 = zero[Math.max(0, i) + 1];
  const w = (years - p0.years) / (p1.years - p0.years);
  return p0.zeroTeaPct + (p1.zeroTeaPct - p0.zeroTeaPct) * w;
}

/**
 * Spread constante s (en pb) tal que Σ CF_i / (1 + z(t_i) + s)^t_i = precio.
 * A diferencia del spread simple contra un solo Treasury, descuenta cada flujo contra su nodo.
 * Con "sa" la curva y el spread capitalizan por semestre, la convención de Nueva York.
 */
export function computeZSpreadBps(
  flows: Array<{ daysFromSettlement: number; nominalAmount: number }>,
  price: number,
  zero: Array<{ years: number; zeroTeaPct: number }>,
  convention: UsdYieldConvention = "tea"
): number | null {
  const fut = flows.filter((f) => f.daysFromSettlement > 0 && f.nominalAmount > 0);
  if (!(price > 0) || fut.length === 0 || zero.length === 0) return null;
  const pv = (s: number) =>
    fut.reduce((acc, f) => {
      const t = f.daysFromSettlement / 365;
      const z = zeroAt(zero, t);
      return convention === "sa"
        ? acc + f.nominalAmount / Math.pow(1 + (teaToSemiannualYield(z) / 100 + s) / 2, 2 * t)
        : acc + f.nominalAmount / Math.pow(1 + z / 100 + s, t);
    }, 0);
  let lo = -0.05;
  let hi = 5;
  if (pv(lo) < price || pv(hi) > price) return null;
  for (let k = 0; k < 100; k++) {
    const mid = (lo + hi) / 2;
    if (pv(mid) > price) lo = mid;
    else hi = mid;
  }
  return Math.round(((lo + hi) / 2) * 10_000);
}

export function computeZSpreads(
  valuations: BondValuation[],
  ustCurve: UstCurvePoint[],
  convention: UsdYieldConvention = "tea"
): Record<string, number> {
  const zero = bootstrapUstZeroCurve(ustCurve);
  const out: Record<string, number> = {};
  if (zero.length === 0) return out;
  for (const v of valuations) {
    if (v.bond.type !== "HARD_DOLLAR" && v.bond.type !== "BOPREAL") continue;
    if (v.isAnomalousQuote || v.marketPrice === null) continue;
    const z = computeZSpreadBps(v.projectedFlows, v.marketPrice, zero, convention);
    if (z !== null) out[v.bond.ticker] = z;
  }
  return out;
}

export interface CountryRiskEstimate {
  bps: number;
  /** Globales que entraron, con su Z-spread y su peso. */
  members: Array<{ ticker: string; zSpreadBps: number; weightPct: number }>;
}

/** Con menos Globales que estos, un solo precio malo mueve el promedio: no se estima. */
const MIN_COUNTRY_RISK_MEMBERS = 3;

/** Promedio ponderado por valor de mercado. */
const weightedSpread = (members: ReadonlyArray<{ zSpreadBps: number; value: number }>) =>
  members.reduce((s, m) => s + m.zSpreadBps * m.value, 0) / members.reduce((s, m) => s + m.value, 0);

/**
 * Riesgo país en vivo con la receta del EMBI: promedio de los Z-spreads semestrales de los
 * Globales Ley NY sobre la curva cero del Tesoro, ponderado por valor de mercado
 * (VN en circulación × precio cable). Usa siempre la especie C, aunque la app muestre MEP,
 * y deja afuera los precios no operables.
 */
export function estimateCountryRisk(params: {
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  ustCurve: UstCurvePoint[];
  outstandingUsdM: Record<string, number>;
  quoteQualityByTicker?: Record<string, QuoteQuality>;
}): CountryRiskEstimate | null {
  const zero = bootstrapUstZeroCurve(params.ustCurve);
  const members: Array<{ ticker: string; zSpreadBps: number; value: number }> = [];
  for (const v of params.valuations) {
    const { bond } = v;
    if (bond.type !== "HARD_DOLLAR" || bond.law !== "NY" || !bond.tickerCCL) continue;
    const quote = params.quotes[bond.tickerCCL];
    if (!quote || quote.isDerived || isUnreliableQuote(params.quoteQualityByTicker?.[bond.tickerCCL])) continue;
    const price = quote.mid ?? quote.last;
    const vn = params.outstandingUsdM[bond.ticker];
    if (!price || !(vn > 0)) continue;
    const zSpreadBps = computeZSpreadBps(v.projectedFlows, price, zero, "sa");
    if (zSpreadBps === null) continue;
    members.push({ ticker: bond.ticker, zSpreadBps, value: vn * price });
  }
  if (members.length < MIN_COUNTRY_RISK_MEMBERS) return null;
  const total = members.reduce((s, m) => s + m.value, 0);
  return {
    bps: Math.round(weightedSpread(members)),
    members: members.map((m) => ({
      ticker: m.ticker,
      zSpreadBps: m.zSpreadBps,
      weightPct: (m.value / total) * 100,
    })),
  };
}

/** El riesgo país de una rueda que todavía no tiene dato publicado. */
export interface LiveCountryRisk {
  bps: number;
  /** Lo que se movió en la rueda. */
  changeBps: number;
  /** El publicado del que parte. */
  from: { date: string; bps: number };
  /** Globales con precio de las dos ruedas, y cuánto cambió el spread de cada uno. */
  members: Array<{ ticker: string; changeBps: number }>;
}

/**
 * El último riesgo país publicado más lo que cambió en la rueda el spread de los Globales. La
 * estimación de arriba no tiene el nivel del EMBI, que usa otros precios y ponderadores: el
 * 22/12/2026 daba 818 contra 793. Al lado del publicado, esa diferencia parece una suba.
 *
 * Los dos lados llevan los mismos bonos, la misma receta y la misma curva del Tesoro de EE.UU., así
 * que mide lo que se movieron los bonos y no lo que se movió esa curva en el día. El cierre anterior
 * sale del último precio y su variación, y se mide con los flujos de su propia liquidación.
 *
 * null si el publicado no es el de la rueda anterior: el cambio de un día no alcanza para llegar a hoy.
 */
export function projectCountryRisk(params: {
  estimate: CountryRiskEstimate | null;
  published: readonly [date: string, bps: number] | null;
  sessionISO: string;
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  ustCurve: UstCurvePoint[];
  outstandingUsdM: Record<string, number>;
}): LiveCountryRisk | null {
  const { estimate, published, sessionISO, valuations, quotes, ustCurve, outstandingUsdM } = params;
  const previousISO = subArgBusinessDays(sessionISO, 1);
  if (!estimate || !published || published[0] !== previousISO) return null;
  const zero = bootstrapUstZeroCurve(ustCurve);
  const both = estimate.members.flatMap((m) => {
    const bond = valuations.find((v) => v.bond.ticker === m.ticker)!.bond;
    const quote = quotes[bond.tickerCCL!];
    if (!quote.last || quote.pctChange == null || quote.pctChange <= -100) return [];
    const close = quote.last / (1 + quote.pctChange / 100);
    const before = computeZSpreadBps(usdFlowsAtDate(bond, previousISO), close, zero, "sa");
    if (before === null) return [];
    const vn = outstandingUsdM[m.ticker];
    return [{ ticker: m.ticker, now: { zSpreadBps: m.zSpreadBps, value: m.weightPct }, before: { zSpreadBps: before, value: vn * close } }];
  });
  if (both.length < MIN_COUNTRY_RISK_MEMBERS) return null;
  const changeBps = Math.round(weightedSpread(both.map((m) => m.now)) - weightedSpread(both.map((m) => m.before)));
  const from = { date: published[0], bps: Math.round(published[1]) };
  return {
    bps: from.bps + changeBps,
    changeBps,
    from,
    members: both.map(({ ticker, now, before }) => ({ ticker, changeBps: now.zSpreadBps - before.zSpreadBps })),
  };
}

// ---------------------------------------------------------------------------
// Carry + roll-down
// ---------------------------------------------------------------------------

export interface RollDownRow {
  ticker: string;
  quoteTicker: string;
  yearsToMaturity: number;
  yieldPct: number;
  /** Rendimiento esperado en la TIR del horizonte si la curva no se mueve. */
  horizonYieldPct: number;
  /** Retorno total en el horizonte (%), sin reinvertir cobros. */
  totalPct: number;
  /** Parte del retorno que viene de mantener la propia TIR. */
  carryPct: number;
  /** Parte que viene de deslizarse por la curva (negativa en curvas invertidas). */
  rollDownPct: number;
  /** La curva cambia tanto en ese tramo que el roll depende más del ajuste que del bono. */
  isSteepSegment: boolean;
}

/** Cambio de TIR de la curva en el horizonte a partir del cual el roll es solo orientativo. */
const STEEP_ROLL_PP = 2.5;

function priceAtYield(
  flows: Array<{ daysFromSettlement: number; nominalAmount: number }>,
  fromDays: number,
  yieldPct: number
): { price: number; received: number } {
  const r = yieldPct / 100;
  let price = 0;
  let received = 0;
  for (const f of flows) {
    if (f.daysFromSettlement <= 0) continue;
    if (f.daysFromSettlement <= fromDays) {
      received += f.nominalAmount;
    } else {
      price += f.nominalAmount / Math.pow(1 + r, (f.daysFromSettlement - fromDays) / 365);
    }
  }
  return { price, received };
}

type UsdMarketCurve = Pick<DiscountCurveResolver, "getUsdDiscountFactor" | "getUsdHorizonDiscountFactor">;

/**
 * Roll-down de un soberano flujo por flujo. El bono conserva el spread que hoy lo hace valer lo
 * que cotiza, y al horizonte cada pago se descuenta con la misma curva a un plazo más corto. La
 * prima de la Ley ARG se conserva por fecha: el cambio de gobierno se acerca, no se corre.
 */
function rollByFlows(v: BondValuation, horizonDays: number, curve: UsdMarketCurve): RollDownRow | null {
  const horizonDf = curve.getUsdHorizonDiscountFactor;
  const price = v.marketPrice!;
  const y = v.impliedTEA!;
  if (!horizonDf) return null;
  const flows = v.projectedFlows.filter((f) => f.daysFromSettlement > 0 && f.nominalAmount > 0);
  const today = flows.map((f) => ({
    t: f.daysFromSettlement / 365,
    pv: f.nominalAmount * curve.getUsdDiscountFactor(f.daysFromSettlement, v.bond.law, false).discountFactor,
  }));
  const pvAt = (z: number) => today.reduce((s, f) => s + f.pv * Math.exp(-z * f.t), 0);
  let lo = -1;
  let hi = 2;
  if (pvAt(lo) < price || pvAt(hi) > price) return null;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (pvAt(mid) > price) lo = mid;
    else hi = mid;
  }
  const z = (lo + hi) / 2;
  let received = 0;
  let later = 0;
  const left: Array<{ daysFromSettlement: number; nominalAmount: number }> = [];
  for (const f of flows) {
    if (f.daysFromSettlement <= horizonDays) {
      received += f.nominalAmount;
      continue;
    }
    const days = f.daysFromSettlement - horizonDays;
    left.push({ daysFromSettlement: days, nominalAmount: f.nominalAmount });
    later += f.nominalAmount * horizonDf(f.daysFromSettlement, horizonDays, v.bond.law, false) * Math.exp((-z * days) / 365);
  }
  const horizonYieldPct = later > 0 ? computeImpliedTEA(left, later) : null;
  if (horizonYieldPct === null) return null;
  const carryOnly = priceAtYield(flows, horizonDays, y);
  const totalPct = ((later + received) / price - 1) * 100;
  const carryPct = ((carryOnly.price + carryOnly.received) / price - 1) * 100;
  return {
    ticker: v.bond.ticker,
    quoteTicker: v.quoteTicker,
    yearsToMaturity: v.daysToMaturity / 365,
    yieldPct: y,
    horizonYieldPct,
    totalPct,
    carryPct,
    rollDownPct: totalPct - carryPct,
    isSteepSegment: false,
  };
}

/**
 * Retorno esperado a `horizonDays` con curva estática (Ilmanen; Tuckman y Serrat): el bono
 * conserva su spread contra la curva y se desliza a un plazo más corto. Los soberanos van flujo
 * por flujo sobre la curva cero cupón de mercado; la tasa fija, sobre la curva ajustada.
 * Sin curva de mercado en dólares, los soberanos también usan la curva ajustada de su ley.
 */
export function computeRollDown(
  valuations: BondValuation[],
  horizonDays: number,
  marketCurve?: UsdMarketCurve
): RollDownRow[] {
  const groups: Array<{ key: string; filter: (v: BondValuation) => boolean }> = [
    { key: "NY", filter: (v) => v.bond.type === "HARD_DOLLAR" && v.bond.law === "NY" },
    { key: "ARG", filter: (v) => v.bond.type === "HARD_DOLLAR" && v.bond.law !== "NY" },
    { key: "FIXED", filter: (v) => v.bond.type === "FIXED" },
  ];
  const rows: RollDownRow[] = [];
  const h = horizonDays / 365;

  for (const g of groups) {
    // La curva se ajusta con todos los bonos del grupo (incluidos los que vencen antes
    // del horizonte): filtrarlos antes dejaba sin tramo corto a la curva y el roll de
    // los bonos cortos salía de una extrapolación.
    const fitMembers = valuations.map(atPutHorizon).filter(
      (v) =>
        g.filter(v) &&
        !v.isAnomalousQuote &&
        !isUnreliableQuote(v.quoteQuality) &&
        v.impliedTEA !== null &&
        v.marketPrice !== null &&
        v.marketPrice > 0 &&
        v.daysToMaturity > 7
    );
    // Eje: duration (Macaulay) en soberanos, que amortizan; en LECAP/BONCAP es ≈ plazo.
    const xOf = (v: BondValuation) =>
      g.key === "FIXED" || !(v.macaulayDuration && v.macaulayDuration > 0)
        ? v.daysToMaturity / 365
        : v.macaulayDuration;
    if (fitMembers.length < 2) continue;
    const curve = fitYieldCurve(
      fitMembers.map((v) => ({
        ticker: v.bond.ticker,
        x: xOf(v),
        y: v.impliedTEA!,
        weight: v.tradedVolumeMoney ?? 0,
      }))
    );
    const minX = Math.min(...fitMembers.map(xOf));
    const members = fitMembers.filter((v) => v.daysToMaturity > horizonDays);
    for (const v of members) {
      if (g.key !== "FIXED" && marketCurve?.getUsdHorizonDiscountFactor) {
        const row = rollByFlows(v, horizonDays, marketCurve);
        if (row) rows.push(row);
        continue;
      }
      const t = v.daysToMaturity / 365;
      const x = xOf(v);
      const now = curve.predict(x);
      // Sin extrapolar por debajo del bono más corto observado (curva plana ahí).
      const later = curve.predict(Math.max(minX, x - h));
      if (now === null || later === null) continue;
      const y = v.impliedTEA!;
      const yH = y + (later - now);
      const p0 = v.marketPrice!;
      const flows = horizonFlows(v);
      const withRoll = priceAtYield(flows, horizonDays, yH);
      const carryOnly = priceAtYield(flows, horizonDays, y);
      const totalPct = ((withRoll.price + withRoll.received) / p0 - 1) * 100;
      const carryPct = ((carryOnly.price + carryOnly.received) / p0 - 1) * 100;
      rows.push({
        ticker: v.bond.ticker,
        quoteTicker: horizonTicker(v),
        yearsToMaturity: t,
        yieldPct: y,
        horizonYieldPct: yH,
        totalPct,
        carryPct,
        rollDownPct: totalPct - carryPct,
        isSteepSegment: Math.abs(later - now) > STEEP_ROLL_PP,
      });
    }
  }
  return rows.sort((a, b) => b.totalPct - a.totalPct);
}

// ---------------------------------------------------------------------------
// Bullet / Barbell / Ladder
// ---------------------------------------------------------------------------

export interface PortfolioLeg {
  ticker: string;
  quoteTicker: string;
  weight: number;
  modifiedDuration: number;
}

export interface StructureResult {
  kind: "bullet" | "barbell" | "ladder";
  legs: PortfolioLeg[];
  durationYears: number;
  convexity: number;
  yieldPct: number;
  /** Flujo cobrado en los próximos 12 meses por cada USD 100.000 invertidos. */
  cashflow12mPer100k: number;
}

function summarize(kind: StructureResult["kind"], legs: Array<{ v: BondValuation; w: number }>): StructureResult {
  let dur = 0;
  let conv = 0;
  let yld = 0;
  let cf12 = 0;
  for (const { v, w } of legs) {
    dur += w * (v.modifiedDuration ?? 0);
    conv += w * (v.convexity ?? 0);
    yld += w * (v.impliedTEA ?? 0);
    const invested = 100_000 * w;
    const vn = (invested / v.marketPrice!) * 100;
    const flow12 = v.projectedFlows
      .filter((f) => f.daysFromSettlement > 0 && f.daysFromSettlement <= 365)
      .reduce((s, f) => s + f.nominalAmount, 0);
    cf12 += (vn / 100) * flow12;
  }
  return {
    kind,
    legs: legs.map(({ v, w }) => ({
      ticker: v.bond.ticker,
      quoteTicker: v.quoteTicker,
      weight: w,
      modifiedDuration: v.modifiedDuration ?? 0,
    })),
    durationYears: dur,
    convexity: conv,
    yieldPct: yld,
    cashflow12mPer100k: cf12,
  };
}

/**
 * Tres formas de llegar a una duration objetivo con los bonos elegibles:
 * - Bullet: los dos bonos vecinos a la duration objetivo, ponderados para igualarla.
 * - Barbell: el más corto y el más largo, ponderados para igualar la duration.
 * - Ladder: pesos iguales en todos los vencimientos (su duration es la que resulte).
 */
export function buildStructures(
  candidates: BondValuation[],
  targetDuration: number
): StructureResult[] {
  const elig = candidates
    .filter(
      (v) =>
        !v.isAnomalousQuote &&
        !isUnreliableQuote(v.quoteQuality) &&
        v.modifiedDuration !== null &&
        v.modifiedDuration > 0 &&
        v.impliedTEA !== null &&
        v.marketPrice !== null &&
        v.marketPrice > 0
    )
    .sort((a, b) => a.modifiedDuration! - b.modifiedDuration!);
  if (elig.length === 0) return [];
  const out: StructureResult[] = [];

  // Los dos bonos que rodean la duration buscada, ponderados para dar justo esa duration.
  const above = elig.findIndex((v) => v.modifiedDuration! >= targetDuration);
  if (above <= 0) {
    out.push(summarize("bullet", [{ v: above === 0 ? elig[0] : elig[elig.length - 1], w: 1 }]));
  } else {
    const [short, long] = [elig[above - 1], elig[above]];
    const wLong =
      (targetDuration - short.modifiedDuration!) / (long.modifiedDuration! - short.modifiedDuration!);
    out.push(
      summarize("bullet", [{ v: short, w: 1 - wLong }, { v: long, w: wLong }].filter((x) => x.w > 0.0001))
    );
  }

  if (elig.length >= 2) {
    const s = elig[0];
    const l = elig[elig.length - 1];
    const ds = s.modifiedDuration!;
    const dl = l.modifiedDuration!;
    const wl = Math.min(1, Math.max(0, (targetDuration - ds) / (dl - ds)));
    out.push(
      summarize(
        "barbell",
        [
          { v: s, w: 1 - wl },
          { v: l, w: wl },
        ].filter((x) => x.w > 0)
      )
    );
    out.push(summarize("ladder", elig.map((v) => ({ v, w: 1 / elig.length }))));
  }
  return out;
}
