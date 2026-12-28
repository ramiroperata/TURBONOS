import { ratesFromRatio } from "@/engine/futures/rateConversion";
import { isoToDayNum } from "@/lib/calendarAR";
import type { FutureMatchMode, RofexCurvePoint, RofexFutureQuote, SyntheticsPriceBasis } from "@/types/turbonos";

/**
 * Curva de futuros de dólar. Es el único lugar donde se cuentan los días de un contrato y se lleva su
 * precio a otra fecha.
 *
 * El futuro y el A3500 son precios de la misma rueda, así que los días corren desde esa rueda y no
 * desde la liquidación T+1 de los bonos: es la cuenta con la que A3 publica su tasa implícita.
 */
export interface FuturesCurve {
  /** Rueda de los precios: el día 0. */
  priceDateISO: string;
  /** A3500 de esa rueda. */
  spot: number;
  points: RofexCurvePoint[];
}

export type FutureSide = "sell" | "buy";
export type FuturePriceField = "bid" | "ask" | "mid" | "settlement" | "last";

const MONTH_LABELS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

const daysBetween = (fromISO: string, toISO: string) => isoToDayNum(toISO) - isoToDayNum(fromISO);
const isPrice = (value: number | null | undefined): value is number => typeof value === "number" && value > 0;

function contractLabel({ symbol, maturityDate }: RofexFutureQuote): string {
  const month = MONTH_LABELS[Number(maturityDate.slice(5, 7)) - 1];
  return month ? `${month} ${maturityDate.slice(2, 4)}` : symbol.replace(/^DLR\//i, "");
}

/** Hay puntas de compra o de venta en algún contrato. Los cierres de A3 no las traen. */
export const hasFutureBook = (futures: readonly RofexFutureQuote[]) => futures.some((f) => isPrice(f.bid) || isPrice(f.ask));

/**
 * El precio de un contrato según para qué se usa. Ejecutable: se vende a la punta compradora y se
 * compra a la vendedora; sin esa punta es null, no el ajuste. Mid: el medio de las puntas, y si faltan,
 * el ajuste.
 */
export function futurePriceFor(
  f: RofexFutureQuote,
  side: FutureSide,
  priceBasis: SyntheticsPriceBasis
): { price: number; field: FuturePriceField } | null {
  if (priceBasis === "executable") {
    const field = side === "sell" ? "bid" : "ask";
    const price = f[field];
    return isPrice(price) ? { price, field } : null;
  }
  if (isPrice(f.bid) && isPrice(f.ask)) return { price: (f.bid + f.ask) / 2, field: "mid" };
  if (isPrice(f.settlement)) return { price: f.settlement, field: "settlement" };
  return isPrice(f.last) ? { price: f.last, field: "last" } : null;
}

/** null sin A3500: no hay contra qué medir la suba. */
export function buildFuturesCurve(input: {
  futures: ReadonlyArray<RofexFutureQuote & { isOverridden?: boolean }>;
  spot: number | null | undefined;
  priceDateISO: string;
}): FuturesCurve | null {
  const { futures, spot, priceDateISO } = input;
  if (!isPrice(spot)) return null;
  const points: RofexCurvePoint[] = [];
  let previous = { days: 0, price: spot };
  for (const f of [...futures].sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))) {
    const days = daysBetween(priceDateISO, f.maturityDate);
    const midPrice = futurePriceFor(f, "buy", "mid")?.price;
    if (days <= 0 || midPrice === undefined) continue;
    const rates = ratesFromRatio(midPrice / spot, days);
    const forward = ratesFromRatio(midPrice / previous.price, days - previous.days);
    points.push({
      symbol: f.symbol,
      maturityDate: f.maturityDate,
      bid: f.bid,
      ask: f.ask,
      last: f.last,
      settlement: f.settlement,
      label: contractLabel(f),
      days,
      midPrice,
      directDevalPct: (midPrice / spot - 1) * 100,
      impliedTnaPct: rates?.tnaPct ?? null,
      impliedTeaPct: rates?.teaPct ?? null,
      impliedTemPct: rates?.temPct ?? null,
      monthlyForwardPassPct: forward?.temPct ?? null,
      isOverridden: Boolean(f.isOverridden),
    });
    previous = { days, price: midPrice };
  }
  return { priceDateISO, spot, points };
}

export interface CurvePrice {
  price: number;
  /** De qué precio salió. null si es el A3500. */
  field: FuturePriceField | null;
  /** Los contratos que lo forman: uno si vence ese día, dos si se interpola. El primer tramo sale del A3500. */
  from: RofexCurvePoint | null;
  to: RofexCurvePoint | null;
}

/**
 * El dólar que descuentan los futuros para una fecha, con un ritmo parejo entre un contrato y el
 * siguiente (interpolación lineal del logaritmo). El primer tramo sale del A3500. Después del último
 * contrato no hay dato: es null.
 */
export function futureAt(
  curve: FuturesCurve,
  dateISO: string,
  side: FutureSide = "buy",
  priceBasis: SyntheticsPriceBasis = "mid"
): CurvePrice | null {
  const day = daysBetween(curve.priceDateISO, dateISO);
  if (day <= 0) return { price: curve.spot, field: null, from: null, to: null };
  const i = curve.points.findIndex((p) => p.days >= day);
  if (i < 0) return null;
  const to = curve.points[i];
  const high = futurePriceFor(to, side, priceBasis);
  if (!high) return null;
  if (to.days === day) return { ...high, from: to, to };
  const from = curve.points[i - 1] ?? null;
  const low = from ? futurePriceFor(from, side, priceBasis) : { price: curve.spot };
  if (!low) return null;
  const start = from?.days ?? 0;
  const weight = (day - start) / (to.days - start);
  return { price: low.price * Math.pow(high.price / low.price, weight), field: high.field, from, to };
}

export interface ResolvedFutureMatch {
  symbol: string;
  label: string;
  maturityDate: string;
  /** Días entre la fecha buscada y el vencimiento del contrato de referencia. */
  mismatchDays: number;
  isInterpolated: boolean;
  price: number;
  priceField: FuturePriceField;
}

/**
 * El futuro que corresponde a una fecha: el del mismo mes (o el más cercano), o el precio interpolado a
 * ese día. null si la fecha ya pasó, si es posterior al último contrato o si falta la punta.
 */
export function resolveFuture(input: {
  curve: FuturesCurve;
  targetDateISO: string;
  matchMode: FutureMatchMode;
  side: FutureSide;
  priceBasis: SyntheticsPriceBasis;
}): ResolvedFutureMatch | null {
  const { curve, targetDateISO, matchMode, side, priceBasis } = input;
  const day = daysBetween(curve.priceDateISO, targetDateISO);
  const last = curve.points.at(-1);
  if (!last || day <= 0 || day > last.days) return null;
  const nearest =
    curve.points.find((p) => p.maturityDate.slice(0, 7) === targetDateISO.slice(0, 7)) ??
    curve.points.reduce((best, p) => (Math.abs(p.days - day) < Math.abs(best.days - day) ? p : best));
  const reference = {
    symbol: nearest.symbol,
    maturityDate: nearest.maturityDate,
    mismatchDays: nearest.days - day,
  };
  if (matchMode === "nearest" || nearest.days === day) {
    const quote = futurePriceFor(nearest, side, priceBasis);
    return quote && { ...reference, label: nearest.symbol, isInterpolated: false, price: quote.price, priceField: quote.field };
  }
  const at = futureAt(curve, targetDateISO, side, priceBasis);
  if (!at?.to || !at.field) return null;
  const short = (p: RofexCurvePoint | null) => (p ? p.symbol.replace(/^DLR\//, "") : "A3500");
  return { ...reference, label: `Interp. ${short(at.from)}–${short(at.to)}`, isInterpolated: true, price: at.price, priceField: at.field };
}
