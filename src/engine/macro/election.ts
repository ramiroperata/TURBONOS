import { ELECTION } from "@/data/macro/election";
import { addDaysISO } from "@/engine/curveEngine";
import { computeImpliedTEA, teaToTem } from "@/engine/dcfEngine";
import { computeRofexCurveMetrics } from "@/engine/syntheticsEngine";
import { hasTwoSidedBook } from "@/lib/quoteMid";
import type { BondCatalogItem, BondType, BondValuation, MarketQuote, RofexFutureQuote } from "@/types/turbonos";

/**
 * Qué paga cada mercado antes, durante y después de la elección.
 *
 * Una tasa a 2028 mezcla los meses de antes del voto con los de después. Acá se separan: con el
 * último instrumento que vence antes de la primera vuelta y el primero que vence después del
 * balotaje se despeja lo que se paga por ese tramo solo (la forward), y lo mismo para el siguiente.
 */

/** El tramo de después tiene que durar esto como mínimo: más corto, un centavo del precio mueve puntos de tasa. */
const MIN_AFTER_DAYS = 90;
/** Con menos días entre dos contratos, llevar el ritmo a un mes no dice nada. Es el corte de la tabla de expectativas. */
const MIN_CONTRACT_DAYS = 10;
/** Con menos de esto operado en una rueda completa, en dólares, el precio es una referencia y no un mercado. */
export const THIN_USD = 100_000;

type Flow = { daysFromSettlement: number; nominalAmount: number };

/** Un bono o un futuro, con lo que paga y lo que cuesta. */
export interface ElectionNode {
  label: string;
  /** Vencimiento. */
  date: string;
  days: number;
  flows: readonly Flow[];
  price: number;
  /** Puntas en la misma unidad que el precio. null sin las dos. */
  book: { bid: number; ask: number } | null;
  /** Monto operado en la rueda, en la moneda en que cotiza. null si no se informa. */
  traded: number | null;
  /** Se operó tan poco en la rueda que el precio es una referencia. */
  thin: boolean;
}

export interface Stretch {
  /** Desde qué vencimiento. null: desde hoy. */
  from: Pick<ElectionNode, "label" | "date" | "thin"> | null;
  to: Pick<ElectionNode, "label" | "date" | "thin">;
  /** Cuánto dura: los tramos de dos mercados pueden ser muy distintos. */
  days: number;
  ratePct: number;
  /** La menor y la mayor según de qué lado de las puntas se opere. null si falta alguna. */
  range: { min: number; max: number } | null;
}

export type ElectionMarketId = "futuros" | "lecaps" | "cer" | "linked" | "mep" | "cable";

export interface ElectionMarket {
  id: ElectionMarketId;
  /** Tasa a cada vencimiento; en los futuros, la suba desde el contrato anterior. */
  points: ReadonlyArray<{ label: string; date: string; ratePct: number; thin: boolean; traded: number | null }>;
  /** Hasta el último vencimiento anterior al voto. */
  before: Stretch | null;
  /** Desde ahí hasta el primero posterior al balotaje. */
  crossing: Stretch | null;
  /** Desde ahí hasta el siguiente. */
  after: Stretch | null;
}

export interface ElectionReading {
  /** Desde cuándo se cuentan los días. */
  settlementISO: string;
  markets: ElectionMarket[];
}

/**
 * Tasa efectiva anual de cada tramo entre un vencimiento y el siguiente, en %. Los flujos que caen en
 * un tramo anterior se descuentan con la tasa de ese tramo: sin cupones, da la forward de siempre.
 */
export function forwardRates(nodes: ReadonlyArray<Pick<ElectionNode, "days" | "flows" | "price">>): Array<number | null> {
  const known: Array<{ from: number; to: number; rate: number }> = [];
  const discountAt = (day: number) =>
    known.reduce((df, s) => (day > s.from ? df * Math.pow(1 + s.rate / 100, -(Math.min(day, s.to) - s.from) / 365) : df), 1);
  let start = 0;
  let broken = false;
  return nodes.map(({ days, flows, price }) => {
    if (broken) return null;
    const paidBefore = flows.reduce((pv, f) => (f.daysFromSettlement <= start ? pv + f.nominalAmount * discountAt(f.daysFromSettlement) : pv), 0);
    const left = flows.filter((f) => f.daysFromSettlement > start).map((f) => ({ ...f, daysFromSettlement: f.daysFromSettlement - start }));
    const rate = days > start ? computeImpliedTEA(left, (price - paidBefore) / discountAt(start)) : null;
    // Sin la tasa de un tramo no se puede despejar ninguno de los que siguen.
    if (rate === null) broken = true;
    else known.push({ from: start, to: days, rate });
    start = days;
    return rate;
  });
}

/** El último que vence antes de votar y el primero que vence después del balotaje, de una lista ordenada por fecha. */
export function aroundVote<T extends { date: string }>(sorted: readonly T[]): { before: T | null; crossing: T | null } {
  return {
    // Si nada vence antes de la primera vuelta, sirve lo que vence antes del balotaje: es el caso del AO27.
    before: sorted.findLast((n) => n.date < ELECTION.firstRound) ?? sorted.findLast((n) => n.date < ELECTION.runoff) ?? null,
    crossing: sorted.find((n) => n.date > ELECTION.runoff) ?? null,
  };
}

function readMarket(id: ElectionMarketId, unsorted: readonly ElectionNode[], monthly: boolean, points?: ElectionMarket["points"]): ElectionMarket {
  const nodes = [...unsorted].sort((a, b) => a.days - b.days || a.label.localeCompare(b.label));
  const unit = (teaPct: number) => (monthly ? teaToTem(teaPct) : teaPct);
  const { before, crossing } = aroundVote(nodes);
  const afterFrom = crossing && addDaysISO(crossing.date, MIN_AFTER_DAYS);
  const after = afterFrom ? (nodes.find((n) => n.date >= afterFrom) ?? null) : null;

  const chain = [before, crossing, after].filter((n) => n !== null);
  const mid = forwardRates(chain);
  // El tramo rinde menos si se compra el largo a la punta vendedora y el corto vale la compradora.
  const atBook = (i: number, own: "bid" | "ask", previous: "bid" | "ask") =>
    forwardRates(chain.slice(0, i + 1).map((n, j) => (j < i - 1 ? n : { ...n, price: n.book![j === i ? own : previous] })))[i];
  const stretchTo = (node: ElectionNode | null): Stretch | null => {
    const i = node ? chain.indexOf(node) : -1;
    const rate = mid[i] ?? null;
    if (!node || rate === null) return null;
    const quoted = chain.slice(Math.max(0, i - 1), i + 1).every((n) => n.book !== null);
    const min = quoted ? atBook(i, "ask", "bid") : null;
    const max = quoted ? atBook(i, "bid", "ask") : null;
    return {
      from: chain[i - 1] ?? null,
      to: node,
      days: node.days - (chain[i - 1]?.days ?? 0),
      ratePct: unit(rate),
      range: min !== null && max !== null ? { min: unit(min), max: unit(max) } : null,
    };
  };
  return {
    id,
    points:
      points ??
      nodes.flatMap(({ label, date, thin, traded, flows, price }) => {
        const rate = computeImpliedTEA([...flows], price);
        return rate === null ? [] : [{ label, date, ratePct: unit(rate), thin, traded }];
      }),
    before: stretchTo(before),
    crossing: stretchTo(crossing),
    after: stretchTo(after),
  };
}

/** Monto operado en la rueda, en la moneda en que cotiza. null si no se informa. */
export const tradedOf = (quote: MarketQuote | null) => (quote?.volume && quote.last ? (quote.volume * quote.last) / 100 : quote?.volume === 0 ? 0 : null);
/** `pesosPerUsd` en 1 si ya cotiza en dólares. Un monto que no se informa no da confianza. */
export const isThin = (quote: MarketQuote | null, pesosPerUsd: number, thinUsd: number) => (tradedOf(quote) ?? 0) / pesosPerUsd <= thinUsd;
/** Un solo pago al final: su tasa es la de ese plazo y nada más. */
export const isZeroCoupon = (bond: BondCatalogItem) => bond.cashflows.length === 1;
/** Bonares que devuelven todo el capital al vencimiento: los AL y AE lo devuelven de a cuotas y no separan un plazo de otro. */
export const isBulletBonar = (bond: BondCatalogItem) =>
  bond.type === "HARD_DOLLAR" && bond.law === "ARG" && bond.cashflows.filter((f) => (f.amortization ?? 0) > 0).length === 1;

/**
 * Un bono sin cupones a partir de su tasa: paga 1 y vale lo que esa tasa descuenta. Sirve para la tasa
 * real de los CER y la de los dólar linked, que el motor ya midió con su índice.
 */
function zeroCouponNode(v: BondValuation, teaPct: number | null, pesosPerUsd: number, thinUsd: number): ElectionNode[] {
  const { marketPrice, quote, daysToMaturity: days } = v;
  if (teaPct === null || !marketPrice || days <= 0) return [];
  const price = Math.pow(1 + teaPct / 100, -days / 365);
  const scale = price / marketPrice;
  return [
    {
      label: v.bond.ticker,
      date: v.bond.maturityDate,
      days,
      flows: [{ daysFromSettlement: days, nominalAmount: 1 }],
      price,
      book: hasTwoSidedBook(quote) ? { bid: quote!.bid! * scale, ask: quote!.ask! * scale } : null,
      traded: tradedOf(quote),
      thin: isThin(quote, pesosPerUsd, thinUsd),
    },
  ];
}

/** Un bono en dólares, con el precio de su especie MEP o cable. */
function dollarNode(v: BondValuation, quote: MarketQuote | undefined, thinUsd: number): ElectionNode[] {
  // Un cable calculado con el canje no es un precio de cable.
  if (!quote?.mid || quote.isDerived || v.daysToMaturity <= 0) return [];
  return [
    {
      label: v.bond.ticker,
      date: v.bond.maturityDate,
      days: v.daysToMaturity,
      flows: v.projectedFlows,
      price: quote.mid,
      book: hasTwoSidedBook(quote) ? { bid: quote.bid!, ask: quote.ask! } : null,
      traded: tradedOf(quote),
      thin: isThin(quote, 1, thinUsd),
    },
  ];
}

export function readElection(input: {
  todayISO: string;
  valuations: readonly BondValuation[];
  quotes: Readonly<Record<string, MarketQuote>>;
  futures: readonly RofexFutureQuote[];
  /** Último A3500. null si no se conoce: sin él no hay ritmo hasta el primer contrato. */
  spot: number | null;
  settlementISO: string;
  /** Qué parte de la rueda pasó, de 0 a 1: a la mañana todavía se operó poco de todo. */
  sessionElapsed?: number;
}): ElectionReading | null {
  const { todayISO, valuations, quotes, futures, spot, settlementISO, sessionElapsed = 1 } = input;
  // Después de votar, este corte ya no separa nada.
  if (todayISO > ELECTION.runoff) return null;
  const thinUsd = THIN_USD * sessionElapsed;
  const usable = valuations.filter((v) => !v.isAnomalousQuote && !v.quoteQuality?.excludedFromCurve);
  const zeros = (type: BondType, rate: (v: BondValuation) => number | null) =>
    usable.flatMap((v) => (v.bond.type === type && isZeroCoupon(v.bond) ? zeroCouponNode(v, rate(v), spot ?? Infinity, thinUsd) : []));
  const bullets = usable.filter((v) => isBulletBonar(v.bond));
  const dollars = (species: "tickerMEP" | "tickerCCL") => bullets.flatMap((v) => dollarNode(v, quotes[v.bond[species] ?? ""], thinUsd));
  const contracts = spot ? computeRofexCurveMetrics([...futures], spot, settlementISO) : [];
  return {
    settlementISO,
    markets: [
      readMarket(
        "futuros",
        contracts.map((c) => ({
          label: c.label,
          date: c.maturityDate,
          days: c.days,
          flows: [{ daysFromSettlement: c.days, nominalAmount: 1 }],
          price: spot! / c.midPrice,
          book: c.bid && c.ask && c.bid < c.ask ? { bid: spot! / c.ask, ask: spot! / c.bid } : null,
          traded: null,
          thin: false,
        })),
        true,
        contracts.flatMap((c, i) =>
          c.monthlyForwardPassPct === null || c.days - (contracts[i - 1]?.days ?? 0) < MIN_CONTRACT_DAYS
            ? []
            : [{ label: c.label, date: c.maturityDate, ratePct: c.monthlyForwardPassPct, thin: false, traded: null }]
        )
      ),
      readMarket("lecaps", zeros("FIXED", (v) => v.impliedTEA), true),
      readMarket("cer", zeros("CER", (v) => v.realTIR), false),
      readMarket("linked", zeros("DOLLAR_LINKED", (v) => v.usdOfficialTIR), false),
      readMarket("mep", dollars("tickerMEP"), false),
      readMarket("cable", dollars("tickerCCL"), false),
    ],
  };
}
