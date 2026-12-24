import { ELECTION } from "@/data/macro/election";
import { valuateBond } from "@/engine/dcfEngine";
import { getPrimaryYieldForBond } from "@/engine/historyEngine";
import { aroundVote, forwardRates, isBulletBonar, isZeroCoupon } from "@/engine/macro/election";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import { describePoints, withSessionMove, yieldMeasure, type MarketRow } from "@/engine/macro/overview";
import { usdFlowsAtDate, usdYieldAtDate } from "@/engine/relativeValueEngine";
import { isArgBusinessDay, subArgBusinessDays, subArgSessions } from "@/lib/calendarAR";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import type { MacroPoint } from "@/types/macro";
import type {
  BaseCashFlow,
  BondCatalogItem,
  BondValuation,
  HistoricalPoint,
  MarketQuote,
  QuoteQuality,
  RemDefaults,
  ScenarioAssumptions,
} from "@/types/turbonos";

/**
 * Los bonos de la tabla de mercado: los dos extremos de la curva en pesos, un CER de cada lado del
 * voto, el Bonar y el Global más seguidos y lo que paga cruzar la elección. En tasa, porque el precio de una Lecap sube
 * todos los días aunque el mercado no se mueva.
 */
export type BondRowId = "fija-corta" | "fija-larga" | "cer-corto" | "cer-largo" | "al30" | "gd35" | "forward-eleccion";

/** Lleva la unidad de cada tasa, para no repetirla en los renglones. */
export const BOND_GROUP = "Bonos: fija en TEM, CER en TEA real, dólares en TIR MEP";

export interface BondRow extends Omit<MarketRow, "id" | "group"> {
  id: BondRowId;
  group: typeof BOND_GROUP;
}

/** Con menos días, un centavo del precio mueve la tasa más que el mercado. */
const MIN_SHORT_DAYS = 30;

const YIELD = yieldMeasure(2);
/** Con un decimal, como en el panel de la elección: la forward amplifica cada centavo de los dos precios. */
const FORWARD = yieldMeasure(1);

/** Una tasa: la de ahora, la del cierre anterior y las guardadas. */
interface Reading {
  now: number | null;
  /** null si el bono no operó en la rueda: ahí su variación es la de otro día. */
  before: number | null;
  closes: MacroPoint[];
}

/** Por cuánto se multiplicó el precio en la rueda. null si no operó: la variación que informan es la de otro día. */
export function sessionFactor(quote: MarketQuote | undefined): number | null {
  if (!quote?.volume || quote.pctChange == null || quote.pctChange <= -100) return null;
  return 1 + quote.pctChange / 100;
}

/**
 * El catálogo pierde cada cupón después de pagarlo, y sin él una rueda anterior se mediría mal. Los
 * Bonares de cupón mensual pagan siempre lo mismo, el último hábil del mes, como fijan sus resoluciones
 * (Res. Conj. 11, 16 y 44/2026): se vuelven a poner los que faltan desde `sinceISO`.
 */
export function withPaidCoupons(bond: BondCatalogItem, sinceISO: string): BondCatalogItem {
  if (bond.couponFrequency !== "MONTHLY" || !bond.couponTNA || bond.cashflows.length === 0) return bond;
  const interest = (bond.couponTNA * 100) / 12;
  const paid: BaseCashFlow[] = [];
  for (let first = bond.cashflows[0].date; first > sinceISO; first = paid[0].date) {
    const end = endOfMonthISO(shiftMonth(first.slice(0, 7), -1));
    paid.unshift({ date: isArgBusinessDay(end) ? end : subArgBusinessDays(end, 1), interest, amortization: 0, amount: interest });
  }
  return { ...bond, cashflows: [...paid, ...bond.cashflows] };
}

export function buildBondRows(input: {
  todayISO: string;
  /** Rueda de los precios, y si sigue abierta. */
  session: { date: string; open: boolean };
  /** A precios medios. */
  valuations: readonly BondValuation[];
  quotes: Readonly<Record<string, MarketQuote>>;
  quality: Readonly<Record<string, QuoteQuality>>;
  rem: RemDefaults;
  scenario: ScenarioAssumptions;
  /** Variación del MEP en la rueda, en %. null si todavía no hay. */
  mepPctChange: number | null;
  /** Cierres guardados de cada bono. Los de los que están en dólares son en MEP. */
  history: Readonly<Record<string, readonly HistoricalPoint[]>>;
}): BondRow[] {
  const { todayISO, session, valuations, quotes, quality, rem, scenario, mepPctChange, history } = input;
  const previousISO = subArgSessions(session.date, 1);
  const stored = (ticker: string) => (history[ticker] ?? []).filter((p) => p.isReal !== false && p.date < session.date);

  const zeros = (type: "FIXED" | "CER") => {
    const all = valuations
      .filter((v) => v.bond.type === type && isZeroCoupon(v.bond) && v.daysToMaturity > 0)
      .map((v) => ({ date: v.bond.maturityDate, v }))
      .sort((a, b) => a.date.localeCompare(b.date));
    // Uno que no cotiza no representa a la curva. Si no llegó ningún precio, van igual con el último cierre guardado.
    const quoted = all.filter(({ v }) => v.marketPrice !== null);
    return quoted.length > 0 ? quoted : all;
  };
  const ends = (list: ReturnType<typeof zeros>) => {
    const short = list.find(({ v }) => v.daysToMaturity >= MIN_SHORT_DAYS) ?? null;
    const long = list.at(-1) ?? null;
    return [short, long === short ? null : long];
  };

  /**
   * El precio de la rueda anterior: el de ahora, llevado para atrás con lo que se movió. Así los dos se
   * miden igual. Contra el último operado de ayer, unas puntas anchas al cierre parecían un salto (GD30
   * el 23/12/2026: 55 y 56, 75 pb que no existieron).
   */
  const before = (price: number | null, factor: number | null) => (price === null || factor === null ? null : price / factor);
  const mepFactor = mepPctChange === null || mepPctChange <= -100 ? null : 1 + mepPctChange / 100;
  /** En dólares, lo que se movió sale de la especie en pesos, que opera más, y del MEP. Sin ellos, de la propia. */
  const dollarFactor = (bond: BondCatalogItem) => {
    const inPesos = sessionFactor(quotes[bond.ticker]);
    return inPesos !== null && mepFactor !== null ? inPesos / mepFactor : sessionFactor(quotes[bond.tickerMEP ?? ""]);
  };

  const pesos = (v: BondValuation): Reading => {
    const { bond } = v;
    const close = before(v.marketPrice, sessionFactor(v.quote ?? undefined));
    const usable = !v.isAnomalousQuote && !v.quoteQuality?.excludedFromCurve;
    return {
      now: usable ? getPrimaryYieldForBond(v) : null,
      before:
        close === null
          ? null
          : getPrimaryYieldForBond(
              valuateBond({
                bond,
                rem,
                globalScenario: scenario,
                quote: { ticker: bond.ticker, bid: null, ask: null, last: close, mid: close },
                priceMode: "mid",
                valuationDateISO: previousISO,
              })
            ),
      closes: stored(bond.ticker).flatMap((p): MacroPoint[] => (p.yieldPct === null ? [] : [[p.date, p.yieldPct]])),
    };
  };

  const midOf = (ticker: string | undefined) => {
    const quote = quotes[ticker ?? ""];
    return !quote?.mid || quote.isDerived || quality[quote.ticker]?.excludedFromCurve ? null : quote.mid;
  };
  const point = (date: string, rate: number | null): MacroPoint[] => (rate === null ? [] : [[date, rate]]);
  // Lo guardado se vuelve a medir desde el precio: antes del 10/7/2026 está el precio y no la TIR.
  const dollars = (bond: BondCatalogItem): Reading => {
    const rate = (date: string, price: number | null) => (price === null ? null : usdYieldAtDate(bond, date, price));
    const price = midOf(bond.tickerMEP);
    return {
      now: rate(session.date, price),
      before: rate(previousISO, before(price, dollarFactor(bond))),
      closes: stored(bond.ticker).flatMap((p) => point(p.date, rate(p.date, p.price))),
    };
  };

  /** Lo que se paga solo por el tramo entre los dos vencimientos. */
  const forward = (short: BondCatalogItem, long: BondCatalogItem): Reading => {
    const past = { short: stored(short.ticker), long: new Map(stored(long.ticker).map((p) => [p.date, p.price])) };
    const legs = [short, long].map((bond) => withPaidCoupons(bond, past.short[0]?.date ?? previousISO));
    const rate = (date: string, prices: ReadonlyArray<number | null | undefined>) => {
      const nodes = legs.flatMap((bond, i) => {
        const flows = usdFlowsAtDate(bond, date);
        const price = prices[i];
        return price && flows.length > 0 ? [{ days: flows[flows.length - 1].daysFromSettlement, flows, price }] : [];
      });
      return nodes.length === legs.length ? forwardRates(nodes)[1] : null;
    };
    const prices = legs.map((b) => midOf(b.tickerMEP));
    return {
      now: rate(session.date, prices),
      before: rate(previousISO, legs.map((b, i) => before(prices[i], dollarFactor(b)))),
      closes: past.short.flatMap((p) => point(p.date, rate(p.date, [p.price, past.long.get(p.date)]))),
    };
  };

  const row = (id: BondRowId, label: string, note: string, { now, before, closes }: Reading, measure = YIELD): BondRow => {
    const points = now === null ? closes : [...closes, ...point(session.date, now)];
    const last = points.at(-1);
    return {
      id,
      label,
      group: BOND_GROUP,
      note,
      unit: "PCT",
      ...withSessionMove(describePoints(points, measure), now === null || before === null ? null : measure.change(before, now)),
      when: !last ? "Sin dato" : now !== null && session.open ? "En vivo" : formatDayMonth(last[0]),
      delayed: false,
    };
  };

  const voted = todayISO > ELECTION.runoff;
  const cer = zeros("CER");
  const vote = aroundVote(cer);
  const [fixedShort, fixedLong] = ends(zeros("FIXED"));
  const [cerShort, cerLong] = voted ? ends(cer) : [vote.before, vote.crossing];
  const bonares = aroundVote(
    valuations
      .filter((v) => isBulletBonar(v.bond))
      .map(({ bond }) => ({ date: bond.maturityDate, bond }))
      .sort((a, b) => a.date.localeCompare(b.date))
  );
  const pesoRow = (id: BondRowId, pick: { v: BondValuation } | null, note: string) => (pick ? [row(id, pick.v.bond.ticker, note, pesos(pick.v))] : []);
  const dollarRow = (id: BondRowId, ticker: string, note: string) => {
    const bond = valuations.find((v) => v.bond.ticker === ticker)?.bond;
    return bond ? [row(id, ticker, note, dollars(bond))] : [];
  };
  return [
    ...pesoRow("fija-corta", fixedShort, "Fija corta"),
    ...pesoRow("fija-larga", fixedLong, "Fija larga"),
    ...pesoRow("cer-corto", cerShort, voted ? "CER corto" : "CER antes del voto"),
    ...pesoRow("cer-largo", cerLong, voted ? "CER largo" : "CER después del voto"),
    ...dollarRow("al30", "AL30", "Bonar"),
    ...dollarRow("gd35", "GD35", "Global"),
    ...(!voted && bonares.before && bonares.crossing
      ? [
          row(
            "forward-eleccion",
            `${bonares.before.bond.ticker} a ${bonares.crossing.bond.ticker}`,
            "Forward electoral",
            forward(bonares.before.bond, bonares.crossing.bond),
            FORWARD
          ),
        ]
      : []),
  ];
}
