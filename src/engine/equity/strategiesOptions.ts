/**
 * Motor cuantitativo de Opciones BYMA:
 * - Parser de tickers de opciones argentinas (incluyendo truncado a 10 caracteres en bases de 5 dígitos).
 * - Resolución exacta de vencimiento BYMA (3er viernes del mes o rueda hábil argentina anterior).
 * - Valuación Black-Scholes, griegas (Delta, Gamma, Theta diario, Vega 1%) y solver híbrido de Volatilidad Implícita (IV).
 * - Estrategias de mesa:
 *   1) Lanzamiento Cubierto (Covered Call) ejecutable neto de comisión, TNA/TEA, spread vs Caución y colchón de caída.
 *   2) Skew de Volatilidad Implícita (IV) vs Volatilidad Realizada en ARS (HV20 / HV60 → Volatility Risk Premium).
 *   3) Paridad Put-Call (Conversión sintética: Long Acción + Long Put + Short Call → tasa implícita en pesos vs Caución).
 *
 * Módulo puro: sin React, Next, red ni variables de entorno.
 */
import { dayNumToIso, isArgTradingDay, isoToDayNum } from "@/lib/calendarAR";
import type { LevelPoint } from "./riskProfile";

export type OptionKind = "call" | "put";

/** Prefijos BYMA de 3 letras → ticker de la acción subyacente en BYMA. */
export const BYMA_OPTION_UNDERLYINGS: Readonly<Record<string, string>> = {
  GFG: "GGAL",
  YPF: "YPFD",
  COM: "COME",
  PAM: "PAMP",
  MET: "METR",
  TRA: "TRAN",
  EDN: "EDN",
  BYM: "BYMA",
  BMA: "BMA",
  TGN: "TGNO4",
  CEC: "CECO2",
  ALU: "ALUA",
  BBA: "BBAR",
  BHI: "BHIP",
  CEP: "CEPU",
  SUP: "SUPV",
  TEC: "TECO2",
  LOM: "LOMA",
  TGS: "TGSU2",
  TXA: "TXAR",
  CRE: "CRES",
  VAL: "VALO",
  MIR: "MIRG",
  IRS: "IRSA",
  CVH: "CVH",
  ECO: "ECOG",
};

/** Mes de vencimiento (1..12) para sufijos de 2 letras y truncados a 1 letra (bases de 5 dígitos). */
const EXPIRY_MONTH: Readonly<Record<string, number>> = {
  EN: 1,
  FE: 2,
  F: 2,
  MA: 3,
  AB: 4,
  A: 4,
  MY: 5,
  JU: 6,
  J: 6,
  JL: 7,
  AG: 8,
  G: 8,
  SE: 9,
  OC: 10,
  O: 10,
  NO: 11,
  DI: 12,
  D: 12,
};

const MONTH_CODE_2: Readonly<Record<number, string>> = {
  1: "EN",
  2: "FE",
  3: "MA",
  4: "AB",
  5: "MY",
  6: "JU",
  7: "JL",
  8: "AG",
  9: "SE",
  10: "OC",
  11: "NO",
  12: "DI",
};

const OPTION_SYMBOL_RE = /^([A-Z]{3})([CV])([0-9]+(?:\.[0-9]*)?)([A-Z]{1,2})$/;

export interface ParsedOptionContract {
  symbol: string;
  prefix: string;
  underlying: string;
  kind: OptionKind;
  strike: number;
  month: number;
  expiryCode: string;
  expiryISO: string;
  daysToExpiry: number;
}

export interface OptionQuoteRow {
  symbol: string;
  bid: number | null;
  ask: number | null;
  bidSize: number | null;
  askSize: number | null;
  last: number | null;
  volume: number | null;
  operations: number | null;
  pctChange: number | null;
}

export interface UnderlyingSpot {
  symbol: string;
  last: number | null;
  bid: number | null;
  ask: number | null;
}

/**
 * Tercer viernes del mes `month1To12` en `year`; si ese viernes no es rueda hábil argentina,
 * retrocede a la rueda hábil inmediatamente anterior (regla de ejercicio BYMA).
 */
export function thirdFridayExpiryISO(year: number, month1To12: number): string {
  // Día 1 del mes en UTC
  const first = new Date(Date.UTC(year, month1To12 - 1, 1));
  const dow = first.getUTCDay(); // 0=Dom..5=Vie..6=Sab
  const firstFriday = 1 + ((5 - dow + 7) % 7);
  const thirdFriday = firstFriday + 14;
  let dayNum = isoToDayNum(
    `${year}-${String(month1To12).padStart(2, "0")}-${String(thirdFriday).padStart(2, "0")}`
  );
  while (!isArgTradingDay(dayNumToIso(dayNum))) {
    dayNum -= 1;
  }
  return dayNumToIso(dayNum);
}

/** Resuelve la próxima fecha de vencimiento (año actual o siguiente si ya venció) a partir de `todayISO`. */
export function resolveBymaExpiryISO(month1To12: number, todayISO: string): string {
  const year = Number(todayISO.slice(0, 4));
  const thisYear = thirdFridayExpiryISO(year, month1To12);
  if (thisYear >= todayISO) return thisYear;
  return thirdFridayExpiryISO(year + 1, month1To12);
}

/** Parsea un ticker de opción BYMA. null si el formato o prefijo no se reconoce. */
export function parseBymaOptionSymbol(symbol: string, todayISO: string): ParsedOptionContract | null {
  const clean = symbol.trim().toUpperCase();
  const match = OPTION_SYMBOL_RE.exec(clean);
  if (!match) return null;
  const [, prefix, kindChar, strikeRaw, suffix] = match;
  const underlying = BYMA_OPTION_UNDERLYINGS[prefix];
  const month = EXPIRY_MONTH[suffix];
  const strike = Number(strikeRaw);
  if (!underlying || !month || !Number.isFinite(strike) || !(strike > 0)) return null;

  const expiryISO = resolveBymaExpiryISO(month, todayISO);
  const daysToExpiry = Math.max(0, isoToDayNum(expiryISO) - isoToDayNum(todayISO));
  return {
    symbol: clean,
    prefix,
    underlying,
    kind: kindChar === "C" ? "call" : "put",
    strike,
    month,
    expiryCode: MONTH_CODE_2[month] ?? suffix,
    expiryISO,
    daysToExpiry,
  };
}

// ---------------------------------------------------------------------------
// Black-Scholes-Merton & Volatilidad Implícita
// ---------------------------------------------------------------------------

const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI);

export function normPdf(x: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * x * x);
}

/** Función de distribución acumulada normal estándar Φ(x) (Abramowitz & Stegun 7.1.26, error < 1.5e-7). */
export function normCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * absX);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t);
  const erf = 1 - poly * Math.exp(-absX * absX);
  return 0.5 * (1 + sign * erf);
}

export interface BsGreeks {
  price: number;
  delta: number;
  gamma: number;
  /** Pérdida diaria de valor temporal (en ARS por acción por día corrido). */
  thetaPerDay: number;
  /** Cambio en el precio de la opción por cada +1 pp de volatilidad implícita. */
  vegaPer1Pct: number;
}

/** Valuación y griegas Black-Scholes europeas (`r` en tasa continua anual, `sigma` en fracción anual, `T` en años). */
export function blackScholesGreeks(
  kind: OptionKind,
  S: number,
  K: number,
  T: number,
  r: number,
  sigma: number
): BsGreeks | null {
  if (!(S > 0 && K > 0 && T > 0 && sigma > 0 && Number.isFinite(r))) return null;
  const sqrtT = Math.sqrt(T);
  const volSqrtT = sigma * sqrtT;
  const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / volSqrtT;
  const d2 = d1 - volSqrtT;
  const discK = K * Math.exp(-r * T);
  const pdfD1 = normPdf(d1);

  if (kind === "call") {
    const nd1 = normCdf(d1);
    const nd2 = normCdf(d2);
    const price = S * nd1 - discK * nd2;
    const thetaAnnual = -(S * pdfD1 * sigma) / (2 * sqrtT) - r * discK * nd2;
    return {
      price,
      delta: nd1,
      gamma: pdfD1 / (S * volSqrtT),
      thetaPerDay: thetaAnnual / 365,
      vegaPer1Pct: (S * pdfD1 * sqrtT) / 100,
    };
  }
  const nNegD1 = normCdf(-d1);
  const nNegD2 = normCdf(-d2);
  const price = discK * nNegD2 - S * nNegD1;
  const thetaAnnual = -(S * pdfD1 * sigma) / (2 * sqrtT) + r * discK * nNegD2;
  return {
    price,
    delta: -nNegD1,
    gamma: pdfD1 / (S * volSqrtT),
    thetaPerDay: thetaAnnual / 365,
    vegaPer1Pct: (S * pdfD1 * sqrtT) / 100,
  };
}

export function blackScholesPrice(
  kind: OptionKind,
  S: number,
  K: number,
  T: number,
  r: number,
  sigma: number
): number {
  return blackScholesGreeks(kind, S, K, T, r, sigma)?.price ?? NaN;
}

/**
 * Volatilidad implícita anualizada (en fracción, ej. 0.65 = 65%) por Newton-Raphson con resguardo de bisección.
 * Devuelve null si el precio viola cotas de no-arbitraje o no converge en [1%, 500%].
 */
export function impliedVolatility(
  kind: OptionKind,
  marketPrice: number,
  S: number,
  K: number,
  T: number,
  r: number
): number | null {
  if (!(marketPrice > 0 && S > 0 && K > 0 && T > 0 && Number.isFinite(r))) return null;
  const discK = K * Math.exp(-r * T);
  const intrinsic = kind === "call" ? Math.max(0, S - discK) : Math.max(0, discK - S);
  const upperBound = kind === "call" ? S : discK;
  if (marketPrice <= intrinsic + 1e-6 || marketPrice >= upperBound - 1e-6) return null;

  let lo = 0.01;
  let hi = 5.0;
  const pLo = blackScholesPrice(kind, S, K, T, r, lo);
  const pHi = blackScholesPrice(kind, S, K, T, r, hi);
  if (marketPrice < pLo || marketPrice > pHi) return null;

  let sigma = 0.6;
  for (let iter = 0; iter < 60; iter++) {
    const g = blackScholesGreeks(kind, S, K, T, r, sigma);
    if (!g) return null;
    const diff = g.price - marketPrice;
    if (Math.abs(diff) < 1e-5) return sigma;
    if (diff > 0) hi = sigma;
    else lo = sigma;

    const vega = g.vegaPer1Pct * 100;
    const next = vega > 1e-8 ? sigma - diff / vega : (lo + hi) / 2;
    sigma = next > lo && next < hi ? next : (lo + hi) / 2;
  }
  return (lo + hi) / 2;
}

/** Volatilidad realizada anualizada en ARS (en %) sobre las últimas `sessions` ruedas. */
export function realizedVolPct(seriesArs: readonly LevelPoint[], sessions: number): number | null {
  const vals = seriesArs
    .filter((p): p is { date: string; value: number } => p.value !== null && Number.isFinite(p.value) && p.value > 0)
    .map((p) => p.value);
  if (vals.length <= sessions) return null;
  const slice = vals.slice(-(sessions + 1));
  const rets: number[] = [];
  for (let i = 1; i < slice.length; i++) rets.push(Math.log(slice[i] / slice[i - 1]));
  const mean = rets.reduce((s, v) => s + v, 0) / rets.length;
  const variance = rets.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, rets.length - 1);
  return Math.sqrt(variance * 252) * 100;
}

// ---------------------------------------------------------------------------
// Estrategias: Lanzamiento Cubierto, Skew IV vs HV y Paridad Put-Call
// ---------------------------------------------------------------------------

export interface CoveredCallRow {
  symbol: string;
  underlying: string;
  strike: number;
  expiryCode: string;
  expiryISO: string;
  daysToExpiry: number;
  /** Precio de la prima usado (bid en rueda abierta si existe, si no último). */
  premiumUsed: number;
  premiumBasis: "bid" | "ultimo";
  bid: number | null;
  ask: number | null;
  last: number | null;
  operations: number | null;
  /** (K / S - 1) * 100: negativo = ITM, positivo = OTM. */
  moneynessPct: number;
  /** Desembolso neto por acción (compra acción + comisión − venta call + comisión). */
  netOutlay: number;
  /** Tasa directa máxima si S_T ≥ K (ejercido), en %. */
  directReturnPct: number;
  /** TNA lineal anualizada (365 / días) si ejercido, en %. */
  tnaPct: number;
  /** TEA compuesta anualizada si ejercido, en %. */
  teaPct: number;
  /** Brecha en pp contra la TNA de Caución / tasa de referencia. */
  vsRateTnaPp: number | null;
  /** Colchón de caída hasta el breakeven (`1 - netOutlay / spotBuy`), en %. */
  downsideCushionPct: number;
  /** Tasa estática si la acción termina exactamente al mismo precio de hoy, en %. */
  staticReturnPct: number;
  ivPct: number | null;
  /** Prima de riesgo de volatilidad: IV − HV20 (pp). Positivo = opción cara vs vol realizada. */
  vrpVsHv20Pp: number | null;
  delta: number | null;
  thetaPerDay: number | null;
}

export interface SkewPoint {
  strike: number;
  moneynessPct: number;
  callSymbol: string | null;
  callIvPct: number | null;
  callDelta: number | null;
  callOps: number | null;
  putSymbol: string | null;
  putIvPct: number | null;
  putDelta: number | null;
  putOps: number | null;
}

export interface PutCallParityRow {
  underlying: string;
  strike: number;
  expiryCode: string;
  expiryISO: string;
  daysToExpiry: number;
  callSymbol: string;
  putSymbol: string;
  callBid: number | null;
  callAsk: number | null;
  putBid: number | null;
  putAsk: number | null;
  /** Desembolso neto de Conversión (`Long S + Long P + Short C`, a puntas + comisiones). */
  conversionOutlay: number | null;
  /** TNA implícita de la Conversión (`(K / outlay - 1) * 365 / días`), en %. */
  conversionTnaPct: number | null;
  /** Spread en pp de la Conversión frente a la tasa de referencia (Caución). */
  conversionVsRatePp: number | null;
  /** Ingreso neto de Reversión (`Short S + Short P + Long C`, a puntas - comisiones). */
  reversalProceeds: number | null;
  /** Costo de financiamiento TNA implícito de la Reversión, en %. */
  reversalTnaPct: number | null;
  minOps: number;
}

export interface OptionsDashboard {
  underlying: string;
  spot: UnderlyingSpot;
  expiryCode: string | null;
  expiryISO: string | null;
  daysToExpiry: number | null;
  availableExpiries: Array<{ code: string; expiryISO: string; daysToExpiry: number; count: number }>;
  hv20Pct: number | null;
  hv60Pct: number | null;
  riskFreeTnaPct: number;
  coveredCalls: CoveredCallRow[];
  skew: SkewPoint[];
  parity: PutCallParityRow[];
}

const pos = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v) && v > 0;

function midOrLast(q: OptionQuoteRow): number | null {
  if (pos(q.bid) && pos(q.ask) && q.ask >= q.bid) return (q.bid + q.ask) / 2;
  if (pos(q.last)) return q.last;
  return pos(q.bid) ? q.bid : pos(q.ask) ? q.ask : null;
}

export function buildOptionsDashboard(input: {
  underlying: string;
  spot: UnderlyingSpot;
  options: readonly OptionQuoteRow[];
  todayISO: string;
  selectedExpiryCode?: string | null;
  /** Tasa libre de riesgo / Caución de referencia en ARS (TNA %). */
  riskFreeTnaPct: number;
  /** Comisión por pata en bps (ej. 50 = 0,5%). */
  feeBps: number;
  seriesArs?: readonly LevelPoint[];
}): OptionsDashboard {
  const { underlying, spot, options, todayISO, riskFreeTnaPct, feeBps, seriesArs = [] } = input;
  const f = Math.max(0, Math.min(500, feeBps)) / 10_000;
  const rCont = Math.log(1 + Math.max(0, riskFreeTnaPct) / 100);

  const hv20Pct = realizedVolPct(seriesArs, 20);
  const hv60Pct = realizedVolPct(seriesArs, 60);

  // Filtrar y parsear contratos del subyacente elegido con días > 0
  const parsed: Array<{ contract: ParsedOptionContract; quote: OptionQuoteRow }> = [];
  const expiryMap = new Map<string, { code: string; expiryISO: string; daysToExpiry: number; count: number }>();

  for (const quote of options) {
    const contract = parseBymaOptionSymbol(quote.symbol, todayISO);
    if (!contract || contract.underlying !== underlying || contract.daysToExpiry <= 0) continue;
    parsed.push({ contract, quote });
    const prev = expiryMap.get(contract.expiryCode);
    if (prev) prev.count += 1;
    else {
      expiryMap.set(contract.expiryCode, {
        code: contract.expiryCode,
        expiryISO: contract.expiryISO,
        daysToExpiry: contract.daysToExpiry,
        count: 1,
      });
    }
  }

  const availableExpiries = [...expiryMap.values()].sort((a, b) => a.daysToExpiry - b.daysToExpiry);
  const chosenExpiry =
    availableExpiries.find((e) => e.code === input.selectedExpiryCode) ?? availableExpiries[0] ?? null;

  const spotMid =
    pos(spot.bid) && pos(spot.ask) && spot.ask >= spot.bid
      ? (spot.bid + spot.ask) / 2
      : pos(spot.last)
        ? spot.last
        : null;
  const spotBuy = pos(spot.ask) ? spot.ask : spotMid;
  const spotSell = pos(spot.bid) ? spot.bid : spotMid;

  if (!chosenExpiry || !pos(spotMid) || !pos(spotBuy)) {
    return {
      underlying,
      spot,
      expiryCode: chosenExpiry?.code ?? null,
      expiryISO: chosenExpiry?.expiryISO ?? null,
      daysToExpiry: chosenExpiry?.daysToExpiry ?? null,
      availableExpiries,
      hv20Pct,
      hv60Pct,
      riskFreeTnaPct,
      coveredCalls: [],
      skew: [],
      parity: [],
    };
  }

  const T = chosenExpiry.daysToExpiry / 365;
  const inExpiry = parsed.filter((p) => p.contract.expiryCode === chosenExpiry.code);

  const callsByStrike = new Map<number, { contract: ParsedOptionContract; quote: OptionQuoteRow }>();
  const putsByStrike = new Map<number, { contract: ParsedOptionContract; quote: OptionQuoteRow }>();
  for (const entry of inExpiry) {
    if (entry.contract.kind === "call") callsByStrike.set(entry.contract.strike, entry);
    else putsByStrike.set(entry.contract.strike, entry);
  }

  // 1. Lanzamiento Cubierto (Calls)
  const coveredCalls: CoveredCallRow[] = [];
  for (const { contract, quote } of callsByStrike.values()) {
    const hasBid = pos(quote.bid);
    const premiumUsed = hasBid ? quote.bid! : pos(quote.last) ? quote.last! : null;
    if (premiumUsed === null) continue;

    const netOutlay = spotBuy * (1 + f) - premiumUsed * (1 - f);
    if (!(netOutlay > 0)) continue;

    const maxPayoff = contract.strike * (1 - f);
    const directReturnPct = (maxPayoff / netOutlay - 1) * 100;
    const tnaPct = directReturnPct * (365 / contract.daysToExpiry);
    const growth = maxPayoff / netOutlay;
    const teaPct = growth > 0 ? (growth ** (365 / contract.daysToExpiry) - 1) * 100 : -100;
    const downsideCushionPct = (1 - netOutlay / spotBuy) * 100;
    const staticPayoff = Math.min(spotMid, contract.strike);
    const staticReturnPct = (staticPayoff / netOutlay - 1) * 100;

    const ivMid = midOrLast(quote);
    const ivFrac = ivMid ? impliedVolatility("call", ivMid, spotMid, contract.strike, T, rCont) : null;
    const greeks = ivFrac ? blackScholesGreeks("call", spotMid, contract.strike, T, rCont, ivFrac) : null;
    const ivPct = ivFrac === null ? null : ivFrac * 100;

    coveredCalls.push({
      symbol: contract.symbol,
      underlying,
      strike: contract.strike,
      expiryCode: contract.expiryCode,
      expiryISO: contract.expiryISO,
      daysToExpiry: contract.daysToExpiry,
      premiumUsed,
      premiumBasis: hasBid ? "bid" : "ultimo",
      bid: quote.bid,
      ask: quote.ask,
      last: quote.last,
      operations: quote.operations,
      moneynessPct: (contract.strike / spotMid - 1) * 100,
      netOutlay,
      directReturnPct,
      tnaPct,
      teaPct,
      vsRateTnaPp: tnaPct - riskFreeTnaPct,
      downsideCushionPct,
      staticReturnPct,
      ivPct,
      vrpVsHv20Pp: ivPct !== null && hv20Pct !== null ? ivPct - hv20Pct : null,
      delta: greeks?.delta ?? null,
      thetaPerDay: greeks?.thetaPerDay ?? null,
    });
  }
  coveredCalls.sort((a, b) => a.strike - b.strike);

  // 2. Skew de Volatilidad Implícita (Calls y Puts por strike)
  const allStrikes = [...new Set([...callsByStrike.keys(), ...putsByStrike.keys()])].sort((a, b) => a - b);
  const skew: SkewPoint[] = [];
  for (const strike of allStrikes) {
    const c = callsByStrike.get(strike);
    const p = putsByStrike.get(strike);
    const cPx = c ? midOrLast(c.quote) : null;
    const pPx = p ? midOrLast(p.quote) : null;
    const cIv = cPx ? impliedVolatility("call", cPx, spotMid, strike, T, rCont) : null;
    const pIv = pPx ? impliedVolatility("put", pPx, spotMid, strike, T, rCont) : null;
    if (cIv === null && pIv === null) continue;
    const cG = cIv ? blackScholesGreeks("call", spotMid, strike, T, rCont, cIv) : null;
    const pG = pIv ? blackScholesGreeks("put", spotMid, strike, T, rCont, pIv) : null;
    skew.push({
      strike,
      moneynessPct: (strike / spotMid - 1) * 100,
      callSymbol: c?.contract.symbol ?? null,
      callIvPct: cIv === null ? null : cIv * 100,
      callDelta: cG?.delta ?? null,
      callOps: c?.quote.operations ?? null,
      putSymbol: p?.contract.symbol ?? null,
      putIvPct: pIv === null ? null : pIv * 100,
      putDelta: pG?.delta ?? null,
      putOps: p?.quote.operations ?? null,
    });
  }

  // 3. Paridad Put-Call (Conversión y Reversión en strikes con Call y Put simultáneos)
  const parity: PutCallParityRow[] = [];
  for (const strike of allStrikes) {
    const c = callsByStrike.get(strike);
    const p = putsByStrike.get(strike);
    if (!c || !p) continue;

    // Conversión: Long S (ask) + Long P (ask) + Short C (bid) → cobra K al vencimiento
    let conversionOutlay: number | null = null;
    let conversionTnaPct: number | null = null;
    let conversionVsRatePp: number | null = null;
    if (pos(c.quote.bid) && pos(p.quote.ask)) {
      const outlay = spotBuy * (1 + f) + p.quote.ask! * (1 + f) - c.quote.bid! * (1 - f);
      if (outlay > 0) {
        conversionOutlay = outlay;
        conversionTnaPct = ((strike / outlay - 1) * (365 / chosenExpiry.daysToExpiry)) * 100;
        conversionVsRatePp = conversionTnaPct - riskFreeTnaPct;
      }
    }

    // Reversión: Short S (bid) + Short P (bid) + Long C (ask) → paga K al vencimiento
    let reversalProceeds: number | null = null;
    let reversalTnaPct: number | null = null;
    if (pos(spotSell) && pos(c.quote.ask) && pos(p.quote.bid)) {
      const proceeds = spotSell * (1 - f) + p.quote.bid! * (1 - f) - c.quote.ask! * (1 + f);
      if (proceeds > 0) {
        reversalProceeds = proceeds;
        reversalTnaPct = ((strike / proceeds - 1) * (365 / chosenExpiry.daysToExpiry)) * 100;
      }
    }

    if (conversionOutlay === null && reversalProceeds === null) continue;
    parity.push({
      underlying,
      strike,
      expiryCode: chosenExpiry.code,
      expiryISO: chosenExpiry.expiryISO,
      daysToExpiry: chosenExpiry.daysToExpiry,
      callSymbol: c.contract.symbol,
      putSymbol: p.contract.symbol,
      callBid: c.quote.bid,
      callAsk: c.quote.ask,
      putBid: p.quote.bid,
      putAsk: p.quote.ask,
      conversionOutlay,
      conversionTnaPct,
      conversionVsRatePp,
      reversalProceeds,
      reversalTnaPct,
      minOps: Math.min(c.quote.operations ?? 0, p.quote.operations ?? 0),
    });
  }

  return {
    underlying,
    spot,
    expiryCode: chosenExpiry.code,
    expiryISO: chosenExpiry.expiryISO,
    daysToExpiry: chosenExpiry.daysToExpiry,
    availableExpiries,
    hv20Pct,
    hv60Pct,
    riskFreeTnaPct,
    coveredCalls,
    skew,
    parity,
  };
}
