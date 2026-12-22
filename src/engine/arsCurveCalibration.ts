/**
 * Calibración única del mercado en pesos.
 *
 * De los mismos precios (mid) salen, en este orden:
 * 1. Tramo líquido: LECAP/BONCAP cero cupón → curva nominal hasta T_cut.
 * 2. Sendero TAMAR hasta T_cut: bonos TAMAR cortos descontados con (1).
 * 3. Tramo largo: nivel de TAMAR a largo plazo y prima sobre TAMAR, resueltos en conjunto
 *    para repreciar los TAMAR posteriores a T_cut (que identifican la prima: el nivel de la
 *    tasa se cancela entre cupón y descuento) y el BONTE a tasa fija (que identifica el nivel).
 *    Después del último TAMAR rige un segundo escalón de prima, el de los duales CER/TAMAR.
 * 4. Curvas propias de CER y de dólar linked, como spread suave sobre (nominal × índice REM).
 *    De ahí salen la inflación y la devaluación implícitas.
 *
 * La misma calibración se usa para extraer los senderos implícitos y para descontar. Antes
 * eran dos curvas nominales distintas, y la diferencia aparecía como oportunidad en los CER
 * largos aunque el mercado estuviera perfectamente arbitrado.
 *
 * Puro: sin React ni fetch.
 */

import { addDays, addMonths, format, parseISO } from "date-fns";
import { addArgBusinessDays, adjustFollowingBusinessDay, countArgBusinessDays, subArgBusinessDays } from "@/lib/calendarAR";
import { fitYieldCurve } from "@/engine/analyticsEngine";
import { cerSeriesLastPublishedDate, DEFAULT_CER_LAG_BUSINESS_DAYS } from "@/engine/cerProjection";
import {
  curveSamplePrice,
  isZeroCouponFixed,
  MIN_ARS_CURVE_NODES,
  selectCurveNodes,
  type CurveNodeCandidate,
} from "@/engine/curveNodes";
import {
  A3500_LAG_BUSINESS_DAYS,
  a3500AnchorDate,
  computeImpliedTEA,
  createGlobalFromRem,
  DEFAULT_LONG_END_SPREAD_BPS,
  diffCalendarDays,
  diffDays30_360,
  getMacroForMonth,
  getSettlementDateTPlus1,
  iterateMonthlySegments,
  projectA3500Fixing,
  resolveBondCer,
  resolveTamarHistoricalAverage,
  tamarTnaToTea,
  valuateBond,
  type ArsIndexation,
  type DiscountCurveResolver,
} from "@/engine/dcfEngine";
import { fitSpreadCurve, type SpreadCurveFit, type SpreadCurveNode } from "@/engine/spreadCurve";
import { FAILSAFE_NODE_WEIGHT } from "@/engine/zeroCurve";
import { normalizeDollarLinkedPrice } from "@/engine/syntheticsEngine";
import type {
  BondCatalogItem,
  CurveCalibrationReport,
  LongTermAssumptions,
  MarketQuote,
  MonthlyMacroPoint,
  PriceMode,
  QuoteQuality,
  RemDefaults,
  ScenarioAssumptions,
} from "@/types/turbonos";

/** Tramo nominal observado: curva LECAP/BONCAP hasta su último nodo (T_cut). */
export interface LiquidArsCurve {
  /** T_cut en días desde liquidación (0 sin curva). */
  cutDays: number;
  cutDate: string;
  lastTicker: string | null;
  /** TEA spot (%) del tramo líquido; null sin curva. */
  teaAt: ((days: number) => number | null) | null;
  nodeCount: number;
  report: CurveCalibrationReport;
}

/** Prima sobre TAMAR en el tramo largo, en dos escalones. */
export interface LongEndSpread {
  /** Desde T_cut hasta el último TAMAR que cotiza (pb). */
  nearBps: number;
  /** Desde ahí en adelante (pb). */
  farBps: number;
  /** Fecha del cambio de escalón; null = un solo escalón. */
  farFrom: string | null;
}

export type TamarSource = "tamar_bonds" | "fixed_proxy" | "rem";

export interface ArsMarketCalibration {
  liquid: LiquidArsCurve;
  /** Senderos implícitos (dólar linked como fuente de devaluación). */
  monthly: MonthlyMacroPoint[];
  longTerm: LongTermAssumptions;
  /** Prima sobre TAMAR en el tramo largo, inferida del mercado. null sin bonos TAMAR. */
  marketLongEndSpread: LongEndSpread | null;
  /** Bonos que fijan el tramo largo: casi no muestran upside propio. */
  longEndAnchorTickers: string[];
  /**
   * CER y dólar linked que vencen después del último nodo bien cotizado de su curva: su valor
   * es una extrapolación, así que el desvío no es una oportunidad operable.
   */
  extrapolatedTickers: string[];
  /**
   * Corrección del descuento nominal para un flujo indexado: hace que el flujo proyectado con
   * los senderos implícitos valga lo que vale en la curva propia del índice.
   */
  indexationBasis: (index: ArsIndexation, days: number, paymentDateISO: string) => number;
  counts: { fixed: number; cer: number; dl: number; tamar: number };
  sources: { inflation: "cer_vs_fixed" | "rem"; tamar: TamarSource; deval: "dl" | "rem" };
}

export interface ArsCalibrationInput {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  rem: RemDefaults;
  valuationDateISO: string;
  priceMode?: PriceMode;
  quoteQuality?: Record<string, QuoteQuality>;
}

/** Desvíos esperables de las incógnitas del tramo largo, y de sus precios. */
const LONG_TAMAR_PRIOR_SD_PP = 5;
const LONG_SPREAD_PRIOR_SD_BPS = 400;
/** Ventana previa a T_cut donde se observa la prima de LECAP sobre TAMAR (días). */
const SPLICE_WINDOW_DAYS = 120;
/** Rango admisible de la prima de mercado (pb). Más amplio que el del ajuste manual. */
const MARKET_SPREAD_RANGE_BPS = [-1000, 4000] as const;
const TAMAR_PRICE_SD = 0.0015;
const FIXED_LONG_PRICE_SD = 0.0025;
/** Peso de cotización desde el que un nodo define la curva a su plazo. */
const GOOD_NODE_QUALITY = 0.5;
const MAX_LONG_END_PASSES = 6;
const LONG_END_TOLERANCE_BPS = 5;
/** Los duales incluyen una opción cuyo valor depende de la volatilidad supuesta. */
const DUAL_PRICE_SD = 0.01;
/** Mínimo de nodos CER / DL para derivar un sendero implícito. */
const MIN_INDEXED_NODES = 2;
/** Un precio a menos de la mitad o más del doble de su referencia es un dato roto, no un spread. */
const MAX_PRICE_TO_REFERENCE = 2;
const LT_WINDOW_DAYS = 730;

const flatSpread = (bps: number): LongEndSpread => ({ nearBps: bps, farBps: bps, farFrom: null });
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number, decimals: number) => Math.round(v * 10 ** decimals) / 10 ** decimals;
const addDaysISO = (iso: string, days: number) =>
  format(addDays(parseISO(`${iso}T12:00:00`), days), "yyyy-MM-dd");
const addMonthsISO = (iso: string, months: number) =>
  format(addMonths(parseISO(`${iso}T12:00:00`), months), "yyyy-MM-dd");

function teaPctToTamarTna(teaPct: number): number {
  const k = 365 / 32;
  return (Math.pow(1 + Math.max(-0.95, teaPct / 100), 1 / k) - 1) * k * 100;
}

function fitLiquidArsCurve(
  { catalog, quotes, priceMode = "mid", quoteQuality }: ArsCalibrationInput,
  settlementDate: string
): LiquidArsCurve {
  const candidates: CurveNodeCandidate[] = [];
  for (const bond of catalog) {
    // Solo cero cupón (LECAP/BONCAP): un BONTE con cupones (TY30P) no es un punto de la
    // curva spot y estiraría el tramo líquido hasta 2030 por extrapolación.
    if (!isZeroCouponFixed(bond)) continue;
    const sample = curveSamplePrice(quotes[bond.ticker], priceMode);
    if (!sample) continue;
    const cf = bond.cashflows[0];
    const nominalAmount = cf.amount ?? (cf.amortization ?? 0) + (cf.interest ?? 0);
    const days = diffCalendarDays(settlementDate, adjustFollowingBusinessDay(cf.date));
    if (!(days > 0) || !(nominalAmount > 0)) continue;
    const tea = computeImpliedTEA([{ daysFromSettlement: days, nominalAmount }], sample.price);
    if (tea === null || tea < -5 || tea > 150) continue;
    candidates.push({
      ticker: bond.ticker,
      x: days,
      y: tea,
      weight: sample.weight,
      quality: quoteQuality?.[bond.ticker],
    });
  }
  const { nodes, report } = selectCurveNodes(candidates, MIN_ARS_CURVE_NODES);
  if (nodes.length < 2) {
    return { cutDays: 0, cutDate: settlementDate, lastTicker: null, teaAt: null, nodeCount: nodes.length, report };
  }
  const last = nodes[nodes.length - 1];
  const fit = fitYieldCurve(nodes);
  return {
    cutDays: last.x,
    cutDate: addDaysISO(settlementDate, last.x),
    lastTicker: last.ticker,
    teaAt: (days) => {
      const pred = fit.predict(Math.max(15, days));
      return pred !== null && Number.isFinite(pred) ? clamp(pred, -5, 180) : null;
    },
    nodeCount: nodes.length,
    report,
  };
}

/**
 * Factor de descuento nominal en pesos: tramo líquido hasta T_cut y después
 *   D(t) = D(T_cut) · Π (1 + TEA(TAMAR_fwd,k + prima))^(−Δt_k/365).
 * El ancla es el factor del tramo líquido en T_cut, así D(t) es continuo en la costura. La
 * prima suma sobre la TNA TAMAR y recién ahí se convierte a TEA (365/32).
 */
export function nominalArsDiscountFactor(
  liquid: LiquidArsCurve,
  scenario: ScenarioAssumptions,
  spread: LongEndSpread,
  fallbackTeaPct: number,
  days: number,
  paymentDateISO: string
): number {
  if (days <= 0) return 1;
  const liquidDf = (d: number) =>
    Math.pow(1 + (liquid.teaAt?.(d) ?? fallbackTeaPct) / 100, -d / 365);
  if (liquid.teaAt && days <= liquid.cutDays) return liquidDf(days);
  let accum = 1;
  const accrue = (fromISO: string, toISO: string, spreadBps: number) => {
    for (const seg of iterateMonthlySegments(fromISO, toISO)) {
      const tna = getMacroForMonth(seg.month, scenario).tamarTNA + spreadBps / 100;
      accum *= Math.pow(1 + Math.max(-0.5, tamarTnaToTea(tna) / 100), seg.days / 365);
    }
  };
  if (spread.farFrom && paymentDateISO > spread.farFrom) {
    accrue(liquid.cutDate, spread.farFrom, spread.nearBps);
    accrue(spread.farFrom, paymentDateISO, spread.farBps);
  } else {
    accrue(liquid.cutDate, paymentDateISO, spread.nearBps);
  }
  return (liquid.cutDays > 0 ? liquidDf(liquid.cutDays) : 1) / accum;
}

/** Curva propia de un índice (CER o A3500), como spread sobre nominal × índice REM. */
interface IndexedCurve {
  fit: SpreadCurveFit | null;
  /** Spread acumulado a un plazo; 0 mientras el índice ya está publicado. */
  cumulative: (days: number) => number;
  knownDays: number;
  count: number;
  maxDays: number;
  extrapolated: string[];
}

/** Ventana (días desde liquidación) de cada mes del escenario. */
function monthWindow(settlementDate: string, month: string, index: number): { start: number; end: number } {
  const start = Math.max(0, diffCalendarDays(settlementDate, `${month}-01`));
  const end = diffCalendarDays(settlementDate, addMonthsISO(`${month}-01`, 1));
  return end <= start || (index === 0 && end - start <= 5) ? { start, end: start + 30 } : { start, end };
}

interface TamarPath {
  source: TamarSource;
  monthly: number[];
  /** Índice del primer mes que no está cubierto por nodos cortos. */
  firstOpenMonth: number;
  /** Última tasa forward identificada por los nodos cortos. */
  lastForward: number;
  /** Centro del prior de la TAMAR de largo plazo. */
  longTermPrior: number;
  sampleCount: number;
}

/** Sendero TAMAR hasta T_cut, invirtiendo los bonos TAMAR contra el tramo líquido. */
function deriveShortTamarPath(
  { catalog, quotes, rem, priceMode = "mid", quoteQuality }: ArsCalibrationInput,
  settlementDate: string,
  liquid: LiquidArsCurve
): TamarPath {
  const remPath = rem.monthly.map((pt) => pt.tamarTNA);
  if (!liquid.teaAt) {
    return {
      source: "rem",
      monthly: remPath,
      firstOpenMonth: remPath.length,
      lastForward: rem.longTerm.tamarTNA,
      longTermPrior: rem.longTerm.tamarTNA,
      sampleCount: 0,
    };
  }
  const spot = clamp(rem.monthly[0]?.tamarTNA ?? rem.longTerm.tamarTNA, 5, 120);
  const teaAt = (days: number) => liquid.teaAt?.(clamp(days, 15, liquid.cutDays)) ?? 0;

  const samples: Array<{ ticker: string; x: number; y: number; weight?: number; qualityWeight?: number }> = [];
  for (const bond of catalog) {
    if (bond.type !== "TAMAR" || !bond.issueDate) continue;
    const quality = quoteQuality?.[bond.ticker];
    if (quality && quality.curveWeight <= 0) continue;
    const sample = curveSamplePrice(quotes[bond.ticker], priceMode);
    if (!sample) continue;
    const days = diffCalendarDays(settlementDate, adjustFollowingBusinessDay(bond.maturityDate));
    const accrualDays = diffDays30_360(bond.issueDate, bond.maturityDate);
    if (days < 20 || accrualDays <= 0) continue;

    // Valor final que justifica el precio → TEM → TAMAR promedio de toda la vida.
    const finalValue = sample.price * Math.pow(1 + teaAt(days) / 100, days / 365);
    const tem = Math.pow(finalValue / 100, 30 / accrualDays) - 1;
    const k = 365 / 32;
    const wholeLifeAvg =
      k * (Math.pow(1 + Math.max(-0.5, tem), 12 / k) - 1) * 100 - (bond.spreadTNA ?? 0) * 100;

    // Descuenta el tramo del promedio ya observado (catálogo + serie BCRA).
    const lag = bond.tamarLagBusinessDays ?? 10;
    const totalObs = countArgBusinessDays(
      subArgBusinessDays(bond.issueDate, lag),
      subArgBusinessDays(bond.maturityDate, lag)
    );
    const hist = resolveTamarHistoricalAverage(bond, rem.tamarHistory, subArgBusinessDays(settlementDate, lag));
    const future =
      hist && hist.obsDays > 0 && totalObs > hist.obsDays
        ? (wholeLifeAvg * totalObs - hist.avgTna * hist.obsDays) / (totalObs - hist.obsDays)
        : wholeLifeAvg;
    if (!Number.isFinite(future) || future < 5 || future > 120) continue;
    samples.push({ ticker: bond.ticker, x: days, y: future, weight: sample.weight, qualityWeight: quality?.curveWeight });
  }

  const remMonthAt = (idx: number) => remPath[Math.min(idx, remPath.length - 1)] ?? rem.longTerm.tamarTNA;
  const windows = rem.monthly.map((pt, idx) => monthWindow(settlementDate, pt.month, idx));
  const withLongTermPrior = (
    source: TamarSource,
    monthly: number[],
    firstOpenMonth: number,
    lastForward: number
  ): TamarPath => ({
    source,
    monthly,
    firstOpenMonth,
    lastForward,
    // El consenso aporta la pendiente entre el corto y el largo; el mercado, el nivel.
    longTermPrior: clamp(rem.longTerm.tamarTNA + lastForward - remMonthAt(Math.max(0, firstOpenMonth - 1)), 5, 120),
    sampleCount: samples.length,
  });

  if (samples.length >= 2) {
    // Los TAMAR posteriores a T_cut no entran acá: dependen de la prima larga, que se
    // resuelve después. Solo se usan si no alcanzan los cortos.
    const short = samples.filter((s) => s.x <= liquid.cutDays);
    const used = short.length >= 2 ? short : samples;
    const maxDays = Math.max(...used.map((s) => s.x));
    const fit = fitYieldCurve([
      // Ancla al spot BCRA con el peso del bono más líquido de la muestra
      { ticker: "__SPOT__", x: 1, y: spot, weight: Math.max(1e6, ...used.map((s) => s.weight ?? 0)) },
      ...used,
    ]);
    const avgAt = (days: number) => {
      if (days <= 0) return spot;
      const pred = fit.predict(clamp(days, 1, maxDays));
      return pred !== null && Number.isFinite(pred) ? clamp(pred, 5, 120) : spot;
    };
    const forward = (start: number, end: number) =>
      clamp((avgAt(end) * end - avgAt(start) * start) / (end - start), 5, 120);
    const lastForward = forward(Math.max(0, maxDays - 30), maxDays);
    let firstOpenMonth = windows.findIndex((w) => w.end > maxDays);
    if (firstOpenMonth < 0) firstOpenMonth = windows.length;
    return withLongTermPrior(
      "tamar_bonds",
      windows.map((w, idx) => round(idx === 0 ? spot : w.end > maxDays ? lastForward : forward(w.start, w.end), 1)),
      Math.max(1, firstOpenMonth),
      lastForward
    );
  }

  // Sin bonos TAMAR: forward de LECAP menos 2 pp de TNA.
  const proxyForward = (start: number, end: number) => {
    const growth =
      Math.pow(1 + teaAt(end) / 100, end / 365) / Math.pow(1 + teaAt(start) / 100, start / 365);
    return clamp(teaPctToTamarTna((Math.pow(growth, 365 / (end - start)) - 1) * 100) - 2, 5, 120);
  };
  const lastForward = proxyForward(Math.max(0, liquid.cutDays - 30), liquid.cutDays);
  let firstOpenMonth = windows.findIndex((w) => w.end > liquid.cutDays);
  if (firstOpenMonth < 0) firstOpenMonth = windows.length;
  return withLongTermPrior(
    "fixed_proxy",
    windows.map((w, idx) =>
      round(idx === 0 ? spot : w.end > liquid.cutDays ? lastForward : proxyForward(w.start, w.end), 1)
    ),
    Math.max(1, firstOpenMonth),
    lastForward
  );
}

function calibrate(input: ArsCalibrationInput): ArsMarketCalibration {
  const { catalog, quotes, rem, valuationDateISO, priceMode = "mid", quoteQuality } = input;
  const settlementDate = getSettlementDateTPlus1(valuationDateISO);
  const liquid = fitLiquidArsCurve(input, settlementDate);
  const tamar = deriveShortTamarPath(input, settlementDate, liquid);
  const base = createGlobalFromRem(rem);
  const qualityWeight = (ticker: string) => clamp(quoteQuality?.[ticker]?.curveWeight ?? 1, 0, 1);

  if (!liquid.teaAt) {
    return {
      liquid,
      monthly: rem.monthly.map((pt) => ({ ...pt })),
      longTerm: { ...rem.longTerm },
      marketLongEndSpread: null,
      longEndAnchorTickers: [],
      extrapolatedTickers: [],
      indexationBasis: () => 1,
      counts: { fixed: liquid.nodeCount, cer: 0, dl: 0, tamar: 0 },
      sources: { inflation: "rem", tamar: "rem", deval: "rem" },
    };
  }

  // --- Tramo largo: TAMAR de largo plazo y prima, en conjunto -------------------------
  /** Meses sin nodo corto: puente lineal entre el último forward y el largo plazo. */
  const tamarScenario = (longTermTna: number): ScenarioAssumptions => {
    const open = rem.monthly.length - tamar.firstOpenMonth;
    return {
      ...base,
      monthly: rem.monthly.map((pt, idx) => ({
        ...pt,
        tamarTNA:
          idx < tamar.firstOpenMonth
            ? tamar.monthly[idx]
            : round(
                tamar.lastForward +
                  ((longTermTna - tamar.lastForward) * (idx - tamar.firstOpenMonth + 1)) / (open + 1),
                1
              ),
      })),
      longTerm: { ...base.longTerm, tamarTNA: longTermTna },
    };
  };
  const resolverFor = (
    scenario: ScenarioAssumptions,
    longEnd: LongEndSpread,
    indexedDf?: (index: ArsIndexation, days: number, paymentDateISO: string) => number
  ): DiscountCurveResolver => ({
    mode: "market_curve",
    getArsDiscountFactor: (days, paymentDateISO, index) => ({
      discountFactor:
        index && indexedDf
          ? indexedDf(index, days, paymentDateISO)
          : nominalArsDiscountFactor(liquid, scenario, longEnd, 0, days, paymentDateISO),
      spotTeaPct: 0,
    }),
    getUsdDiscountFactor: () => ({ discountFactor: 1, spotTeaPct: 0 }),
  });
  const value = (bond: BondCatalogItem, scenario: ScenarioAssumptions, curve: DiscountCurveResolver) =>
    valuateBond({
      bond,
      rem,
      globalScenario: scenario,
      quote: null,
      priceMode,
      valuationDateISO,
      discountCurve: curve,
      marketSession: "OPEN",
    });

  const longNodes = catalog.flatMap((bond) => {
    const isLongTamar = bond.type === "TAMAR" && tamar.source === "tamar_bonds";
    const isLongFixed = bond.type === "FIXED" && !isZeroCouponFixed(bond);
    if (!isLongTamar && !isLongFixed) return [];
    const days = diffCalendarDays(settlementDate, adjustFollowingBusinessDay(bond.maturityDate));
    const weight = qualityWeight(bond.ticker);
    const sample = curveSamplePrice(quotes[bond.ticker], priceMode);
    if (days <= liquid.cutDays || weight <= 0 || !sample) return [];
    return [{ bond, price: sample.price, weight, sd: isLongTamar ? TAMAR_PRICE_SD : FIXED_LONG_PRICE_SD }];
  });
  const [spreadMin, spreadMax] = MARKET_SPREAD_RANGE_BPS;
  // Punto de partida de la prima: la que LECAP ya paga sobre TAMAR en los meses previos a T_cut.
  const spreadPrior = ((): number => {
    if (tamar.source !== "tamar_bonds") return DEFAULT_LONG_END_SPREAD_BPS;
    const start = Math.max(0, liquid.cutDays - SPLICE_WINDOW_DAYS);
    const df = (days: number) =>
      nominalArsDiscountFactor(liquid, base, flatSpread(0), 0, days, addDaysISO(settlementDate, days));
    const years = (liquid.cutDays - start) / 365;
    const lecapTna = teaPctToTamarTna((Math.pow(df(start) / df(liquid.cutDays), 1 / years) - 1) * 100);
    const path = tamarScenario(tamar.longTermPrior);
    const segments = iterateMonthlySegments(addDaysISO(settlementDate, start), liquid.cutDate);
    const tamarTna =
      segments.reduce((acc, seg) => acc + getMacroForMonth(seg.month, path).tamarTNA * seg.days, 0) /
      segments.reduce((acc, seg) => acc + seg.days, 0);
    const bps = (lecapTna - tamarTna) * 100;
    return Number.isFinite(bps) ? clamp(bps, spreadMin, spreadMax) : DEFAULT_LONG_END_SPREAD_BPS;
  })();
  let longTna = tamar.longTermPrior;
  let spread = spreadPrior;
  let anchors: string[] = [];
  let farStep: { bps: number; from: string } | null = null;
  const withFar = (nearBps: number): LongEndSpread =>
    farStep ? { nearBps, farBps: farStep.bps, farFrom: farStep.from } : flatSpread(nearBps);
  // Con bonos TAMAR hay prima observada en la costura aunque no cotice ninguno largo.
  const spreadIdentified = tamar.source === "tamar_bonds";
  const fitNearAndLevel = () => {
    if (longNodes.length === 0) return;
    const residuals = (tna: number, bps: number) => {
      const scenario = tamarScenario(tna);
      const curve = resolverFor(scenario, withFar(bps));
      return longNodes.map((n) => Math.log(value(n.bond, scenario, curve).presentValue / n.price) / n.sd);
    };
    const usable = residuals(longTna, spread).map(
      (r, i) => Number.isFinite(r) && Math.abs(r * longNodes[i].sd) < Math.log(MAX_PRICE_TO_REFERENCE)
    );
    // Gauss-Newton con priors: donde el precio casi no depende de la incógnita (p. ej. el
    // BONTE con el PUT muy adentro del dinero) manda el prior en vez de un ajuste explosivo.
    for (let iter = 0; iter < 6; iter++) {
      const r0 = residuals(longTna, spread);
      const rT = residuals(longTna + 0.5, spread);
      const rS = residuals(longTna, spread + 50);
      const pT = 1 / LONG_TAMAR_PRIOR_SD_PP ** 2;
      const pS = 1 / LONG_SPREAD_PRIOR_SD_BPS ** 2;
      let a = pT;
      let b = 0;
      let c = pS;
      let gT = pT * (longTna - tamar.longTermPrior);
      let gS = pS * (spread - spreadPrior);
      longNodes.forEach((n, i) => {
        if (!usable[i] || !Number.isFinite(r0[i] + rT[i] + rS[i])) return;
        const jT = (rT[i] - r0[i]) / 0.5;
        const jS = (rS[i] - r0[i]) / 50;
        a += n.weight * jT * jT;
        b += n.weight * jT * jS;
        c += n.weight * jS * jS;
        gT += n.weight * jT * r0[i];
        gS += n.weight * jS * r0[i];
      });
      const det = a * c - b * b;
      if (!(det > 0)) break;
      const stepT = (-c * gT + b * gS) / det;
      const stepS = (b * gT - a * gS) / det;
      longTna = clamp(longTna + clamp(stepT, -15, 15), 5, 120);
      spread = clamp(spread + clamp(stepS, -500, 500), spreadMin, spreadMax);
      if (Math.abs(stepT) < 0.005 && Math.abs(stepS) < 0.5) break;
    }
    anchors = longNodes.filter((_, i) => usable[i]).map((n) => n.bond.ticker);
    longTna = round(longTna, 2);
    spread = Math.round(spread);
  };
  fitNearAndLevel();
  let reference = tamarScenario(longTna);
  const lastTamarMaturity = longNodes
    .filter((n) => n.bond.type === "TAMAR" && anchors.includes(n.bond.ticker))
    .map((n) => adjustFollowingBusinessDay(n.bond.maturityDate))
    .sort()
    .pop();

  // --- Curvas propias de los indexados -------------------------------------------------
  // Los flujos se proyectan con el índice REM y se descuentan con la nominal: el spread que
  // falta es la diferencia de índice que ve el mercado. Al partir del REM, la estacionalidad
  // y el CER ya publicado no ensucian la forma de la curva.
  // El spread corre recién desde que el índice deja de estar publicado: un CER cuyo fixing ya
  // se conoce es un papel a tasa fija y vale lo que diga la curva nominal.
  const daysTo = (iso: string) => diffCalendarDays(settlementDate, iso);
  const cerPayDays = (refISO: string) => daysTo(addArgBusinessDays(refISO, DEFAULT_CER_LAG_BUSINESS_DAYS));
  const a3500PayDays = (refISO: string) => daysTo(addArgBusinessDays(refISO, A3500_LAG_BUSINESS_DAYS));
  const cerKnownDays = Math.max(0, cerPayDays(cerSeriesLastPublishedDate(rem) ?? valuationDateISO));
  const a3500KnownDays = Math.max(0, a3500PayDays(a3500AnchorDate(rem, valuationDateISO)));
  const openYears = (days: number, knownDays: number) => Math.max(0, days - knownDays) / 365;

  const fitIndexed = (
    type: "CER" | "DOLLAR_LINKED",
    knownDays: number,
    longEnd: LongEndSpread
  ): IndexedCurve => {
    const referenceCurve = resolverFor(reference, longEnd);
    const nodes: Array<SpreadCurveNode & { quality: number; maxDays: number }> = [];
    for (const bond of catalog) {
      if (bond.type !== type) continue;
      const sample = curveSamplePrice(quotes[bond.ticker], priceMode);
      if (!sample) continue;
      const v = value(bond, reference, referenceCurve);
      const price =
        type === "DOLLAR_LINKED"
          ? normalizeDollarLinkedPrice(sample.price, rem.fxA3500Current).pricePerUsdVN * 100
          : sample.price;
      const ratio = price / v.presentValue;
      if (!(v.presentValue > 0) || v.daysToMaturity < 20) continue;
      if (!(ratio < MAX_PRICE_TO_REFERENCE && ratio > 1 / MAX_PRICE_TO_REFERENCE)) continue;
      nodes.push({
        ticker: bond.ticker,
        price,
        flows: v.projectedFlows.map((f) => ({ t: openYears(f.daysFromSettlement, knownDays), pv0: f.presentValue })),
        quality: qualityWeight(bond.ticker),
        maxDays: v.daysToMaturity,
      });
    }
    const eligible = nodes.filter((n) => n.quality > 0);
    const used =
      eligible.length >= MIN_INDEXED_NODES
        ? eligible.map((n) => ({ ...n, weight: n.quality }))
        : nodes.map((n) => ({ ...n, weight: n.quality > 0 ? n.quality : FAILSAFE_NODE_WEIGHT }));
    const fit = used.length >= MIN_INDEXED_NODES ? fitSpreadCurve(used) : null;
    const maxDays = Math.max(0, ...used.map((n) => n.maxDays));
    const cumulative = (days: number) => fit?.cumulativeAt(openYears(days, knownDays)) ?? 0;
    const lastGoodDays = Math.max(0, ...nodes.filter((n) => n.quality >= GOOD_NODE_QUALITY).map((n) => n.maxDays));
    const extrapolated = catalog
      .filter((b) => b.type === type && daysTo(adjustFollowingBusinessDay(b.maturityDate)) > lastGoodDays)
      .map((b) => b.ticker);
    return { fit, cumulative, knownDays, count: used.length, maxDays, extrapolated: lastGoodDays > 0 ? extrapolated : [] };
  };

  // Segundo escalón de la prima: lo que pagan los duales CER/TAMAR que vencen después del
  // último TAMAR. Es un solo número para todos, así que las diferencias entre ellos se
  // conservan. Su pata CER vale según la curva real, que no depende de esta incógnita.
  const solveLongEnd = (): LongEndSpread => {
    if (!lastTamarMaturity) return flatSpread(spread);
    const duals = catalog.flatMap((bond) => {
      if (bond.type !== "DUAL_CER_TAMAR" || bond.maturityDate <= lastTamarMaturity) return [];
      const weight = qualityWeight(bond.ticker);
      const sample = curveSamplePrice(quotes[bond.ticker], priceMode);
      return weight > 0 && sample ? [{ bond, weight, price: sample.price }] : [];
    });
    const at = (farBps: number): LongEndSpread => ({ nearBps: spread, farBps, farFrom: lastTamarMaturity });
    if (duals.length === 0) return at(Math.round(spreadPrior));
    const start = at(farStep?.bps ?? spreadPrior);
    const cerStart = fitIndexed("CER", cerKnownDays, start);
    const cerDf = (_index: ArsIndexation, days: number, paymentDateISO: string) =>
      nominalArsDiscountFactor(liquid, reference, start, 0, days, paymentDateISO) *
      Math.exp(-cerStart.cumulative(days));
    const residuals = (farBps: number) => {
      const curve = resolverFor(reference, at(farBps), cerDf);
      return duals.map((d) => Math.log(value(d.bond, reference, curve).presentValue / d.price) / DUAL_PRICE_SD);
    };
    let far = farStep?.bps ?? spreadPrior;
    for (let iter = 0; iter < 6; iter++) {
      const r0 = residuals(far);
      const r1 = residuals(far + 50);
      let a = 1 / LONG_SPREAD_PRIOR_SD_BPS ** 2;
      let g = a * (far - spreadPrior);
      duals.forEach((d, i) => {
        const j = (r1[i] - r0[i]) / 50;
        if (!Number.isFinite(j) || Math.abs(r0[i] * DUAL_PRICE_SD) > Math.log(MAX_PRICE_TO_REFERENCE)) return;
        a += d.weight * j * j;
        g += d.weight * j * r0[i];
      });
      const step = clamp(-g / a, -500, 500);
      far = clamp(far + step, spreadMin, spreadMax);
      if (Math.abs(step) < 0.5) break;
    }
    return at(Math.round(far));
  };
  // El BONTE vence después del último TAMAR: su precio mezcla el nivel con las dos primas. Se
  // alterna entre (nivel, prima cercana) y prima lejana hasta que las tres sean coherentes.
  let longEnd = solveLongEnd();
  for (let pass = 0; pass < MAX_LONG_END_PASSES && longEnd.farFrom; pass++) {
    const before = { tna: longTna, near: spread, far: longEnd.farBps };
    farStep = { bps: longEnd.farBps, from: longEnd.farFrom };
    fitNearAndLevel();
    reference = tamarScenario(longTna);
    longEnd = solveLongEnd();
    const moved = Math.max(
      Math.abs(longEnd.farBps - before.far),
      Math.abs(spread - before.near),
      Math.abs(longTna - before.tna) * 100
    );
    if (moved < LONG_END_TOLERANCE_BPS) break;
  }
  const cer = fitIndexed("CER", cerKnownDays, longEnd);
  const dl = fitIndexed("DOLLAR_LINKED", a3500KnownDays, longEnd);

  /**
   * Tasa mensual implícita: la del REM corregida por el spread acumulado de la curva propia
   * en los días que esa tasa capitaliza.
   */
  const impliedMonthly = (
    indexed: IndexedCurve,
    remPct: number,
    startDays: number,
    endDays: number,
    daysInPeriod: number
  ): number => {
    const t0 = Math.max(0, startDays, indexed.knownDays);
    if (!indexed.fit || endDays <= t0) return remPct;
    const delta = indexed.cumulative(endDays) - indexed.cumulative(t0);
    return ((1 + remPct / 100) * Math.exp((-delta * daysInPeriod) / (endDays - t0)) - 1) * 100;
  };
  // El IPC del mes m capitaliza el CER entre el 16/(m+1) y el 15/(m+2), y el bono lo cobra
  // con el rezago hábil: esos son los días de pago que miden ese mes.
  const monthly: MonthlyMacroPoint[] = rem.monthly.map((pt, idx) => {
    const first = `${pt.month}-01`;
    const cerStart = `${addMonthsISO(first, 1).slice(0, 7)}-15`;
    const cerEnd = `${addMonthsISO(first, 2).slice(0, 7)}-15`;
    const next = addMonthsISO(first, 1);
    return {
      month: pt.month,
      inflationMonthlyPct: round(
        clamp(
          impliedMonthly(cer, pt.inflationMonthlyPct, cerPayDays(cerStart), cerPayDays(cerEnd), diffCalendarDays(cerStart, cerEnd)),
          -1,
          15
        ),
        2
      ),
      tamarTNA: reference.monthly[idx].tamarTNA,
      devalMonthlyPct: round(
        clamp(
          impliedMonthly(
            dl,
            pt.devalMonthlyPct,
            a3500PayDays(first),
            a3500PayDays(next),
            diffCalendarDays(first, next)
          ),
          -2,
          20
        ),
        2
      ),
    };
  });
  const longTermRate = (indexed: IndexedCurve, remPct: number) => {
    const start = rem.monthly.length > 0 ? daysTo(addMonthsISO(`${rem.monthly[rem.monthly.length - 1].month}-01`, 1)) : 365;
    // Sin nodos después del mes 12 el largo plazo mantiene el último ajuste observable.
    const end = Math.max(start + 90, Math.min(start + LT_WINDOW_DAYS, indexed.maxDays));
    return impliedMonthly(indexed, remPct, start, end, 365 / 12);
  };
  const longTerm: LongTermAssumptions = {
    inflationMonthlyPct: round(clamp(longTermRate(cer, rem.longTerm.inflationMonthlyPct), -1, 15), 2),
    tamarTNA: longTna,
    devalMonthlyPct: round(clamp(longTermRate(dl, rem.longTerm.devalMonthlyPct), -2, 20), 2),
  };

  // --- Base entre el sendero mensual (12 puntos + largo plazo) y la curva propia --------
  const implied: ScenarioAssumptions = { ...base, monthly, longTerm };
  const basisCache = new Map<string, number>();
  const indexationBasis = (index: ArsIndexation, days: number, paymentDateISO: string): number => {
    const indexed = index.kind === "CER" ? cer : dl;
    if (!indexed.fit || days <= 0) return 1;
    const key = `${index.kind}|${index.kind === "CER" ? index.lagBusinessDays : ""}|${paymentDateISO}`;
    const hit = basisCache.get(key);
    if (hit !== undefined) return hit;
    const level = (scenario: ScenarioAssumptions) =>
      index.kind === "CER"
        ? resolveBondCer({ cerLagBusinessDays: index.lagBusinessDays }, rem, scenario, paymentDateISO, valuationDateISO).cerValue
        : projectA3500Fixing(rem, scenario, paymentDateISO, valuationDateISO).projectedFx;
    const basis = (level(base) / level(implied)) * Math.exp(-indexed.cumulative(days));
    const safe = Number.isFinite(basis) && basis > 0 ? basis : 1;
    basisCache.set(key, safe);
    return safe;
  };

  return {
    liquid,
    monthly,
    longTerm,
    marketLongEndSpread: spreadIdentified ? longEnd : null,
    longEndAnchorTickers: anchors,
    extrapolatedTickers: [...cer.extrapolated, ...dl.extrapolated],
    indexationBasis,
    counts: { fixed: liquid.nodeCount, cer: cer.count, dl: dl.count, tamar: tamar.sampleCount },
    sources: {
      inflation: cer.fit ? "cer_vs_fixed" : "rem",
      tamar: tamar.source,
      deval: dl.fit ? "dl" : "rem",
    },
  };
}

// La piden el escenario implícito, la curva de descuento y las estrategias con los mismos
// insumos: se calcula una vez por juego de precios. No depende del escenario del usuario,
// así que mover un supuesto no la recalcula.
const CACHE_SIZE = 4;
const cache: Array<{ input: ArsCalibrationInput; result: ArsMarketCalibration }> = [];

export function calibrateArsMarket(input: ArsCalibrationInput): ArsMarketCalibration {
  const priceMode = input.priceMode ?? "mid";
  const hit = cache.find(
    ({ input: c }) =>
      c.catalog === input.catalog &&
      c.quotes === input.quotes &&
      c.rem === input.rem &&
      c.quoteQuality === input.quoteQuality &&
      c.valuationDateISO === input.valuationDateISO &&
      c.priceMode === priceMode
  );
  if (hit) return hit.result;
  const result = calibrate(input);
  cache.unshift({ input: { ...input, priceMode }, result });
  if (cache.length > CACHE_SIZE) cache.pop();
  return result;
}
