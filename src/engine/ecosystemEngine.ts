import { corporateContractualCashflows, isCorporateMatured } from "@/lib/corporateBonds";
import { computeFlowRecordDates } from "@/engine/couponCutEngine";
import { computeYieldToWorst } from "@/engine/yieldToWorstEngine";
import {
  computeBondRiskMetrics,
  computeImpliedTEA,
  diffCalendarDays,
  getSettlementDateTPlus1,
  teaToSemiannualYield,
  teaToTem,
} from "@/engine/dcfEngine";
import type {
  BondValuation,
  CompositeRating,
  CorporateBondItem,
  CorporateBondRow,
  CurveFitResult,
  EmBucketSummary,
  EmLiveData,
  EmbiQuote,
  SourcedValue,
  EmComparablePeer,
  EmPeerRow,
  MarketQuote,
  RatingAgency,
  RatingBucket,
  RofexArbitrageRow,
  RofexContractInput,
  SovereignRatings,
  UsdPriceBasis,
  UsdYieldConvention,
  YieldToWorst,
  UstCurve,
  UstCurvePoint,
} from "@/types/turbonos";

export function interpolateUstYield(
  ustCurve: UstCurvePoint[],
  years: number
): number {
  if (ustCurve.length === 0) return 4.35;
  const sorted = [...ustCurve].sort((a, b) => a.years - b.years);
  if (years <= sorted[0].years) return sorted[0].yieldPct;
  const last = sorted[sorted.length - 1];
  if (years >= last.years) return last.yieldPct;

  for (let i = 0; i < sorted.length - 1; i++) {
    const p0 = sorted[i];
    const p1 = sorted[i + 1];
    if (years >= p0.years && years <= p1.years) {
      const span = p1.years - p0.years;
      if (span <= 0) return p0.yieldPct;
      const t = (years - p0.years) / span;
      return p0.yieldPct + (p1.yieldPct - p0.yieldPct) * t;
    }
  }
  return last.yieldPct;
}

/**
 * Vida promedio (años) ponderada por capital: el plazo con el que se lee el Treasury en un
 * G-spread. En un bullet es el vencimiento; en un amortizable, el plazo medio de devolución.
 */
export function weightedAverageLife(
  flows: Array<{ daysFromSettlement: number; principal: number }>
): number | null {
  let principal = 0;
  let weighted = 0;
  for (const f of flows) {
    if (f.daysFromSettlement <= 0 || !(f.principal > 0)) continue;
    principal += f.principal;
    weighted += (f.principal * f.daysFromSettlement) / 365;
  }
  return principal > 0 ? weighted / principal : null;
}

export function computeSovereignUstSpreads(
  valuations: BondValuation[],
  ustCurve: UstCurvePoint[],
  usdYieldConvention: UsdYieldConvention
): Record<string, { ustYieldPct: number; spreadOverUstBps: number }> {
  const out: Record<string, { ustYieldPct: number; spreadOverUstBps: number }> = {};
  for (const val of valuations) {
    if (val.bond.type !== "HARD_DOLLAR" && val.bond.type !== "BOPREAL") continue;
    const bondYield =
      usdYieldConvention === "sa" ? val.impliedTirSA : val.impliedTEA;
    if (bondYield === null || val.isAnomalousQuote) continue;
    const yrs =
      weightedAverageLife(
        val.projectedFlows.map((f) => ({ daysFromSettlement: f.daysFromSettlement, principal: f.nominalPrincipal }))
      ) ?? Math.max(0.25, val.daysToMaturity / 365);
    // El Treasury se publica semestral: se compara en la misma convención que la TIR del bono.
    const ustSa = interpolateUstYield(ustCurve, yrs);
    const ustYieldPct = usdYieldConvention === "sa" ? ustSa : semiannualToTeaPct(ustSa);
    out[val.bond.ticker] = {
      ustYieldPct: Number(ustYieldPct.toFixed(2)),
      spreadOverUstBps: Math.round((bondYield - ustYieldPct) * 100),
    };
  }
  return out;
}

/** Flujos que cobra quien liquida en `settlementDate` (excluye los ex-cupón, como dcfEngine) y su capital. */
export function buildCorporateFlows(
  item: CorporateBondItem,
  settlementDate: string
): {
  flows: Array<{ daysFromSettlement: number; nominalAmount: number; principal: number }>;
  residual: number;
} {
  let residual = 0;
  const flows = corporateContractualCashflows(item, settlementDate).flatMap((cf) => {
    const { adjustedPaymentDate, recordDate } = computeFlowRecordDates(cf.date, item);
    const days = diffCalendarDays(settlementDate, adjustedPaymentDate);
    if (days <= 0 || settlementDate > recordDate) return [];
    residual += cf.amortization ?? 0;
    const principal = cf.amortization ?? 0;
    return [{ daysFromSettlement: days, nominalAmount: (cf.interest ?? 0) + principal, principal }];
  });
  return { flows, residual };
}

function evalCurveAt(curve: CurveFitResult | undefined, x: number): number | null {
  if (!curve || curve.points.length === 0) return null;
  const pts = curve.points;
  if (x <= pts[0].x) return pts[0].y;
  const last = pts[pts.length - 1];
  if (x >= last.x) return last.y;
  for (let i = 0; i < pts.length - 1; i++) {
    if (x >= pts[i].x && x <= pts[i + 1].x) {
      const t = (x - pts[i].x) / Math.max(1e-6, pts[i + 1].x - pts[i].x);
      return pts[i].y + (pts[i + 1].y - pts[i].y) * t;
    }
  }
  return null;
}

/** Spread bid-ask máximo para tomar el punto medio de una ON; por encima manda el último operado. */
export const CORPORATE_MAX_BOOK_SPREAD = 0.035;

/** El precio es c/100 VN originales: una ON que ya amortizó cotiza sobre su residual. */
export function isPlausibleCorporatePrice(price: number, residual: number): boolean {
  return residual > 0 && price > residual * 0.2 && price < residual * 1.6;
}

export function computeCorporateBondsRows(params: {
  catalog: CorporateBondItem[];
  corpQuotes: Record<string, MarketQuote>;
  ustCurve: UstCurvePoint[];
  sovereignNyCurve?: CurveFitResult;
  usdPriceBasis: UsdPriceBasis;
  usdYieldConvention: UsdYieldConvention;
  valuationDateISO: string;
  /** MEP para llevar a ARS el volumen de las especies D/C (operan en USD). */
  fxMep?: number | null;
}): CorporateBondRow[] {
  const {
    catalog,
    corpQuotes,
    ustCurve,
    sovereignNyCurve,
    usdPriceBasis,
    usdYieldConvention,
    valuationDateISO,
  } = params;
  const fxMep = params.fxMep && params.fxMep > 0 ? params.fxMep : null;
  const settlementDate = getSettlementDateTPlus1(valuationDateISO);

  return catalog
    .filter((item) => !isCorporateMatured(item, valuationDateISO))
    .map((item): CorporateBondRow => {
      const preferredTicker =
        usdPriceBasis === "ccl" && item.tickerCCL
          ? item.tickerCCL
          : item.tickerMEP ?? item.ticker;
      const quote =
        corpQuotes[preferredTicker] ??
        corpQuotes[item.tickerMEP ?? ""] ??
        corpQuotes[item.ticker] ??
        null;
      const displayTicker = quote?.ticker ?? preferredTicker;
      const bid = quote?.bid ?? null;
      const ask = quote?.ask ?? null;
      const bookSpread =
        bid !== null && ask !== null && bid > 0 && ask > bid ? (ask - bid) / ((ask + bid) / 2) : null;
      // Con puntas razonables manda el punto medio: el último puede ser de hace horas o días.
      const hasTightBook = bookSpread !== null && bookSpread <= CORPORATE_MAX_BOOK_SPREAD;
      const price = (hasTightBook ? quote?.mid : quote?.last) ?? quote?.last ?? quote?.mid ?? null;
      const priceWarning =
        price === null || hasTightBook
          ? null
          : bookSpread === null
            ? "Sin las dos puntas: precio del último operado"
            : `Puntas abiertas (${(bookSpread * 100).toFixed(1).replace(".", ",")}%): precio del último operado`;
      const spreadPct =
        bid !== null && ask !== null && ask > 0
          ? ((ask - bid) / ask) * 100
          : null;
      // Especies D/C cotizan en USD: su monto operado se pasa a ARS con el MEP para
      // que el ranking por volumen no mezcle millones de USD con millones de ARS.
      const isUsdSpecies =
        !!quote &&
        (quote.ticker === item.tickerMEP || quote.ticker === item.tickerCCL);
      const tradedMoney =
        quote?.volume && price !== null ? (quote.volume * price) / 100 : null;
      const volumeArsM =
        tradedMoney === null
          ? null
          : isUsdSpecies
            ? fxMep !== null
              ? Number(((tradedMoney * fxMep) / 1_000_000).toFixed(2))
              : null
            : Number((tradedMoney / 1_000_000).toFixed(2));

      let impliedTirTeaPct: number | null = null;
      let impliedTirSaPct: number | null = null;
      let yieldToWorst: YieldToWorst | null = null;
      let modifiedDuration: number | null = null;
      let spreadOverUstBps: number | null = null;
      let spreadVsSovereignNyBps: number | null = null;

      const { flows, residual } = buildCorporateFlows(item, settlementDate);
      if (price !== null && isPlausibleCorporatePrice(price, residual)) {
        impliedTirTeaPct = computeImpliedTEA(flows, price);
        if (impliedTirTeaPct !== null) {
          impliedTirSaPct = teaToSemiannualYield(impliedTirTeaPct);
          yieldToWorst = computeYieldToWorst(item, settlementDate, price);
          modifiedDuration = computeBondRiskMetrics(
            flows,
            price,
            impliedTirTeaPct
          ).modifiedDuration;
          const refYield =
            usdYieldConvention === "sa" ? impliedTirSaPct : impliedTirTeaPct;
          const yrs = weightedAverageLife(flows) ?? Math.max(0.25, flows[flows.length - 1].daysFromSettlement / 365);
          // Los rendimientos del Tesoro de EE.UU. son semestrales (bond-equivalent):
          // se comparan en la misma convención que la TIR de la ON.
          const ustSa = interpolateUstYield(ustCurve, yrs);
          const ust = usdYieldConvention === "sa" ? ustSa : semiannualToTeaPct(ustSa);
          spreadOverUstBps = Math.round((refYield - ust) * 100);

          // La curva soberana está en duration: se la lee a la duration de la ON.
          const sovNy = evalCurveAt(sovereignNyCurve, modifiedDuration ?? yrs);
          if (sovNy !== null) {
            spreadVsSovereignNyBps = Math.round((impliedTirTeaPct - sovNy) * 100);
          }
        }
      }

      return {
        item,
        displayTicker,
        price,
        bid,
        ask,
        spreadPct,
        pctChange: quote?.pctChange ?? null,
        volumeArsM,
        impliedTirTeaPct,
        impliedTirSaPct,
        yieldToWorst,
        modifiedDuration,
        spreadOverUstBps,
        spreadVsSovereignNyBps,
        priceWarning,
      };
    })
    .sort((a, b) => (b.volumeArsM ?? 0) - (a.volumeArsM ?? 0));
}

function findClosestByDays<T extends { daysToMaturity: number }>(
  items: T[],
  targetDays: number,
  maxGapDays = 95
): T | null {
  let best: T | null = null;
  let bestDiff = Infinity;
  for (const item of items) {
    const d = Math.abs(item.daysToMaturity - targetDays);
    if (d < bestDiff && d <= maxGapDays) {
      best = item;
      bestDiff = d;
    }
  }
  return best;
}

export function computeRofexSyntheticComparison(params: {
  contracts: RofexContractInput[];
  spotA3500: number;
  valuations: BondValuation[];
  valuationDateISO: string;
}): RofexArbitrageRow[] {
  const { contracts, spotA3500, valuations, valuationDateISO } = params;
  if (spotA3500 <= 0) return [];
  const settlementDate = getSettlementDateTPlus1(valuationDateISO);

  const fixedCandidates = valuations.filter(
    (v) =>
      !v.isAnomalousQuote &&
      v.bond.type === "FIXED" &&
      v.bond.cashflows.length === 1 &&
      v.impliedTEA !== null &&
      v.daysToMaturity > 0
  );
  const dlCandidates = valuations.filter(
    (v) =>
      !v.isAnomalousQuote &&
      v.bond.type === "DOLLAR_LINKED" &&
      v.usdOfficialTIR !== null &&
      v.daysToMaturity > 0
  );

  return contracts
    .map((contract): RofexArbitrageRow | null => {
      const daysToExpiry = diffCalendarDays(settlementDate, contract.expiryDate);
      if (daysToExpiry <= 0 || contract.price <= 0) return null;

      const fxFactor = contract.price / spotA3500;
      const directDevalPct = (fxFactor - 1) * 100;
      const impliedTnaPct = (directDevalPct * 365) / daysToExpiry;
      const impliedTeaPct = (Math.pow(fxFactor, 365 / daysToExpiry) - 1) * 100;
      const impliedTemPct = teaToTem(impliedTeaPct);

      const matchedArs = findClosestByDays(fixedCandidates, daysToExpiry, 120);
      const matchedArsTeaPct = matchedArs?.impliedTEA ?? null;
      const syntheticUsdTirPct =
        matchedArsTeaPct !== null
          ? ((1 + matchedArsTeaPct / 100) / (1 + impliedTeaPct / 100) - 1) * 100
          : null;

      const matchedDl = findClosestByDays(dlCandidates, daysToExpiry, 120);
      const matchedDlUsdTirPct = matchedDl?.usdOfficialTIR ?? null;

      const arbitrageBps =
        syntheticUsdTirPct !== null && matchedDlUsdTirPct !== null
          ? Math.round((syntheticUsdTirPct - matchedDlUsdTirPct) * 100)
          : null;

      let winner: RofexArbitrageRow["winner"] = "NEUTRAL";
      if (arbitrageBps !== null) {
        if (arbitrageBps > 25) winner = "SYNTHETIC";
        else if (arbitrageBps < -25) winner = "DL";
      }

      return {
        symbol: contract.symbol,
        label: contract.label,
        expiryDate: contract.expiryDate,
        daysToExpiry,
        futuresPrice: contract.price,
        directDevalPct,
        impliedTnaPct,
        impliedTeaPct,
        impliedTemPct,
        matchedArsTicker: matchedArs?.bond.ticker ?? null,
        matchedArsTeaPct,
        syntheticUsdTirPct,
        matchedDlTicker: matchedDl?.bond.ticker ?? null,
        matchedDlUsdTirPct,
        arbitrageBps,
        winner,
      };
    })
    .filter((r): r is RofexArbitrageRow => r !== null);
}

// ---------------------------------------------------------------------------
// Comparables EM: ratings, buckets y spread argentino a igual duration
// ---------------------------------------------------------------------------

/** Escala S&P / Fitch y Moody's, de mejor a peor. El escalón 21 agrupa C y default. */
const NOTCH_CODES: ReadonlyArray<{ sp: readonly string[]; moodys: readonly string[] }> = [
  { sp: ["AAA"], moodys: ["Aaa"] },
  { sp: ["AA+"], moodys: ["Aa1"] },
  { sp: ["AA"], moodys: ["Aa2"] },
  { sp: ["AA-"], moodys: ["Aa3"] },
  { sp: ["A+"], moodys: ["A1"] },
  { sp: ["A"], moodys: ["A2"] },
  { sp: ["A-"], moodys: ["A3"] },
  { sp: ["BBB+"], moodys: ["Baa1"] },
  { sp: ["BBB"], moodys: ["Baa2"] },
  { sp: ["BBB-"], moodys: ["Baa3"] },
  { sp: ["BB+"], moodys: ["Ba1"] },
  { sp: ["BB"], moodys: ["Ba2"] },
  { sp: ["BB-"], moodys: ["Ba3"] },
  { sp: ["B+"], moodys: ["B1"] },
  { sp: ["B"], moodys: ["B2"] },
  { sp: ["B-"], moodys: ["B3"] },
  { sp: ["CCC+"], moodys: ["Caa1"] },
  { sp: ["CCC"], moodys: ["Caa2"] },
  { sp: ["CCC-"], moodys: ["Caa3"] },
  { sp: ["CC"], moodys: ["Ca"] },
  { sp: ["C", "RD", "SD", "D"], moodys: ["C"] },
];

export const RATING_AGENCIES: readonly RatingAgency[] = ["sp", "moodys", "fitch"];

export const EM_BUCKET_ORDER: ReadonlyArray<Exclude<RatingBucket, "NR">> = ["IG", "BB", "B", "CCC_OR_BELOW"];

/** Código de la agencia → escalón 1 a 21; null si no califica (NR) o el código no existe. */
export function ratingToNotch(agency: RatingAgency, code: string): number | null {
  // Tolera espacios y el signo menos tipográfico (−) de los datos cargados a mano.
  const clean = code.replace(/\s+/g, "").replace(/\u2212/g, "-");
  const idx = NOTCH_CODES.findIndex((n) => (agency === "moodys" ? n.moodys : n.sp).includes(clean));
  return idx >= 0 ? idx + 1 : null;
}

export function notchToBucket(notch: number | null): RatingBucket {
  if (notch === null) return "NR";
  if (notch <= 10) return "IG";
  if (notch <= 13) return "BB";
  if (notch <= 16) return "B";
  return "CCC_OR_BELOW";
}

/**
 * Rating de consenso: mediana con tres agencias, la más conservadora con dos, la única
 * disponible con una y NR sin ninguna.
 */
export function computeCompositeRating(ratings: SovereignRatings): CompositeRating {
  const notches = RATING_AGENCIES.flatMap((agency) => {
    const code = ratings[agency];
    const notch = code === undefined ? null : ratingToNotch(agency, code);
    return notch === null ? [] : [notch];
  }).sort((a, b) => a - b);
  if (notches.length === 0) return { notch: null, label: "NR", bucket: "NR" };
  const notch = notches.length === 3 ? notches[1] : notches[notches.length - 1];
  return { notch, label: NOTCH_CODES[notch - 1].sp[0], bucket: notchToBucket(notch) };
}

/** Duration modificada de un bono a la par, cupón semestral igual a la TIR. */
export function parBondModifiedDuration(yieldPct: number, years: number): number {
  const y = yieldPct / 100;
  if (Math.abs(y) < 1e-9) return years;
  return (1 - Math.pow(1 + y / 2, -2 * years)) / y;
}

/** Interpola la curva sin extrapolar: null fuera del rango de durations con bonos. */
function interpolateWithinCurve(curve: CurveFitResult | null | undefined, x: number): number | null {
  if (!curve || curve.points.length < 2) return null;
  const pts = curve.points;
  if (x < pts[0].x || x > pts[pts.length - 1].x) return null;
  const y = evalCurveAt(curve, x);
  return y !== null && Number.isFinite(y) ? y : null;
}

const spreadBps = (yieldPct: number | null, refPct: number): number | null =>
  yieldPct === null ? null : Math.round((yieldPct - refPct) * 100);

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

/** Pasa una TIR con capitalización semestral (convención USD) a TEA, como la curva argentina. */
export function semiannualToTeaPct(yieldPct: number): number {
  return (Math.pow(1 + yieldPct / 200, 2) - 1) * 100;
}

/** Duration modificada de un bullet semestral en una fecha dada; null si ya venció. */
export function bulletModifiedDuration(
  yieldPct: number,
  couponPct: number,
  maturityISO: string,
  asOfISO: string
): number | null {
  const periods = ((Date.parse(maturityISO) - Date.parse(asOfISO)) / 86_400_000 / 365.25) * 2;
  if (!(periods > 0)) return null;
  const y = yieldPct / 200;
  let pv = 0;
  let weighted = 0;
  for (let t = periods; t > 1e-9; t -= 1) {
    const flow = couponPct / 2 + (t === periods ? 100 : 0);
    const value = flow / Math.pow(1 + y, t);
    pv += value;
    weighted += (value * t) / 2;
  }
  return weighted / pv / (1 + y);
}

/** Gana el dato en vivo, salvo que el guardado tenga un corte posterior. */
function pickLatest(live: SourcedValue | null, stored: SourcedValue | null): SourcedValue | null {
  if (!live || !stored) return live ?? stored;
  return live.asOf >= stored.asOf ? live : stored;
}

export function resolveEmbi(quote: EmbiQuote, live: EmLiveData | null): SourcedValue | null {
  const fromApi = quote.embigSeries ? live?.embig[quote.embigSeries] : undefined;
  const stored =
    quote.embiBps !== null && quote.embiSource && quote.embiAsOf
      ? { value: quote.embiBps, asOf: quote.embiAsOf, source: quote.embiSource, live: false }
      : null;
  return pickLatest(fromApi ? { ...fromApi, source: "BCRP (EMBIG)", live: true } : null, stored);
}

/** Nodo a 5 años de la curva UST, como dato con procedencia. */
export function resolveUst5y(ust: UstCurve): SourcedValue {
  return {
    value: interpolateUstYield(ust.points, 5),
    asOf: ust.asOfDate,
    source: "U.S. Treasury (curva par)",
    live: ust.source === "US_TREASURY_OFFICIAL",
  };
}

/** TIR del país: eurobono puntual o, sin cotización propia, Treasury a 5 años + EMBIG. */
function resolvePeerYield(
  peer: EmComparablePeer,
  embi: SourcedValue | null,
  ust: SourcedValue
): Pick<EmPeerRow, "tir" | "derivedFrom" | "modifiedDuration"> {
  if (peer.yieldMethod === "EUROBOND") {
    const { couponPct, maturityDate, modifiedDuration } = peer.instrument;
    return {
      tir: {
        value: semiannualToTeaPct(peer.yieldUsdPct),
        asOf: peer.yieldsAsOf,
        source: peer.yieldsSource,
        live: false,
      },
      derivedFrom: null,
      modifiedDuration:
        modifiedDuration ??
        bulletModifiedDuration(peer.yieldUsdPct, couponPct, maturityDate, peer.yieldsAsOf),
    };
  }
  if (!embi) return { tir: null, derivedFrom: null, modifiedDuration: null };
  const semiannual = ust.value + embi.value / 100;
  return {
    tir: {
      value: semiannualToTeaPct(semiannual),
      // El corte es el del componente más viejo.
      asOf: ust.asOf < embi.asOf ? ust.asOf : embi.asOf,
      source: `${ust.source} + ${embi.source}`,
      live: ust.live && embi.live,
    },
    derivedFrom: { ust, embi },
    modifiedDuration: parBondModifiedDuration(semiannual, 5),
  };
}

/** Una fila por país, con la TIR argentina interpolada en la duration de ese comparable. */
export function computeEmPeerRows(
  peers: EmComparablePeer[],
  ust: SourcedValue,
  live: EmLiveData | null,
  argCurve: CurveFitResult | null | undefined
): EmPeerRow[] {
  return peers.map((peer) => {
    const embi = resolveEmbi(peer, live);
    const resolved = resolvePeerYield(peer, embi, ust);
    const argYieldPct =
      resolved.modifiedDuration === null ? null : interpolateWithinCurve(argCurve, resolved.modifiedDuration);
    return {
      peer,
      composite: computeCompositeRating(peer.ratings),
      embi,
      ...resolved,
      argYieldPct,
      argSpreadBps: resolved.tir ? spreadBps(argYieldPct, resolved.tir.value) : null,
    };
  });
}

/** Resumen de los buckets con al menos un país con TIR; las medianas llevan siempre sus países. */
export function computeEmBucketSummaries(
  rows: EmPeerRow[],
  argCurve: CurveFitResult | null | undefined
): EmBucketSummary[] {
  return EM_BUCKET_ORDER.flatMap((bucket) => {
    const inBucket = rows.flatMap((r) =>
      r.composite.bucket === bucket && r.tir && r.modifiedDuration !== null
        ? [{ ...r, tir: r.tir, modifiedDuration: r.modifiedDuration }]
        : []
    );
    const withEmbi = rows.flatMap((r) =>
      r.composite.bucket === bucket && r.embi ? [{ country: r.peer.country, bps: r.embi.value }] : []
    );
    const medianModifiedDuration = median(inBucket.map((r) => r.modifiedDuration));
    const medianYieldPct = median(inBucket.map((r) => r.tir.value));
    if (medianModifiedDuration === null || medianYieldPct === null) return [];
    const argYieldPct = interpolateWithinCurve(argCurve, medianModifiedDuration);
    const cuts = inBucket.map((r) => r.tir.asOf).sort();
    return [
      {
        bucket,
        countries: inBucket.map((r) => r.peer.country),
        count: inBucket.length,
        medianModifiedDuration,
        medianYieldPct,
        medianSpreadBps: median(withEmbi.map((r) => r.bps)),
        embiCountries: withEmbi.map((r) => r.country),
        argYieldPct,
        argVsMedianBps: spreadBps(argYieldPct, medianYieldPct),
        derivedCountries: inBucket.filter((r) => r.derivedFrom).map((r) => r.peer.country),
        sources: [...new Set(inBucket.map((r) => r.tir.source))],
        oldestAsOf: cuts[0],
        newestAsOf: cuts[cuts.length - 1],
        ratingsAsOf: inBucket.map((r) => r.peer.ratingsAsOf).sort()[0],
      },
    ];
  });
}
