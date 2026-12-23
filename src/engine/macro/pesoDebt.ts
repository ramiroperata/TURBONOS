import { computeAuctionAnalytics } from "@/engine/auctionEngine";
import { diffCalendarDays } from "@/engine/dcfEngine";
import { groupPayments, type DuePayment, type PaymentGroup } from "@/engine/macro/payments";
import { shiftMonth } from "@/engine/macro/months";
import { addDaysISO } from "@/engine/curveEngine";
import { teaToUnit } from "@/engine/yieldDisplay";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import type { BondCatalogItem, BondType, BondValuation, TreasuryAuction, TreasuryAuctionInstrument } from "@/types/turbonos";

/**
 * Deuda del Tesoro en pesos: cuánto vence cada mes, por tipo de bono, y cómo salieron las últimas
 * licitaciones. Los dólar linked van acá porque se pagan en pesos.
 */
export type PesoKind = "fija" | "cer" | "tamar" | "dual" | "linked";
export const PESO_KINDS: readonly PesoKind[] = ["fija", "cer", "tamar", "dual", "linked"];

const KIND_OF: Partial<Record<BondType, PesoKind>> = {
  FIXED: "fija",
  CER: "cer",
  TAMAR: "tamar",
  DUAL_CER_TAMAR: "dual",
  DUAL_TAMAR_DL: "dual",
  DOLLAR_LINKED: "linked",
};
export const kindOf = (type: BondType): PesoKind | null => KIND_OF[type] ?? null;

/** Una suma de pagos, en millones de pesos. */
export interface PesoSum {
  amountM: number;
  /** Alguno depende de un CER, una TAMAR o un dólar que todavía no se publicó. */
  estimated: boolean;
}

export interface PesoMonth extends PesoSum {
  /** YYYY-MM */
  month: string;
  byKind: Record<PesoKind, number>;
  /** Títulos que hacen su último pago ese mes, de mayor a menor. */
  maturing: DuePayment[];
}

/** Un renglón de la lista: un título que vence, o los cupones y cuotas que se pagan un mismo día. */
export interface PesoDueRow extends PesoSum {
  date: string;
  payments: DuePayment[];
  matures: boolean;
  /** Todo lo que se paga desde hoy hasta ese día. */
  runningM: number;
}

export interface PesoMaturities {
  months: PesoMonth[];
  rows: PesoDueRow[];
  /** Lo que se paga el próximo día en que vence un título entero. null si no vence nada. */
  next: PaymentGroup | null;
  /** Hasta el día de la elección. null si ya pasó. */
  untilElection: PesoSum | null;
  twelveMonths: PesoSum & { until: string };
  /** Bonos que el tenedor puede devolver antes: lo que sumaría si lo hacen todos. */
  puts: Array<{ ticker: string; date: string; amountM: number }>;
  /** Títulos sin dato de circulación: no están en las sumas. */
  missing: string[];
}

const sumOf = (payments: readonly DuePayment[]): PesoSum => ({
  amountM: payments.reduce((sum, p) => sum + (p.amountM ?? 0), 0),
  estimated: payments.some((p) => p.amountM !== null && p.estimated),
});
const largestFirst = (payments: readonly DuePayment[]) => payments.toSorted((a, b) => (b.amountM ?? 0) - (a.amountM ?? 0));

export function buildPesoMaturities(input: {
  /** Pagos de hoy en adelante, de `listPayments`. Los que son en dólares no cuentan. */
  payments: readonly DuePayment[];
  catalog: readonly BondCatalogItem[];
  /** Valor nominal en circulación, en millones. */
  vnoM: Readonly<Record<string, number | undefined>>;
  todayISO: string;
  /** Último mes, YYYY-MM. */
  untilMonth: string;
  electionISO: string;
}): PesoMaturities {
  const { catalog, vnoM, todayISO, untilMonth, electionISO } = input;
  const due = input.payments.filter((p) => p.currency === "ARS" && p.date >= todayISO && p.date.slice(0, 7) <= untilMonth);
  const yearEnd = addDaysISO(todayISO, 365);
  const until = (dateISO: string) => sumOf(due.filter((p) => p.date <= dateISO));

  const months: PesoMonth[] = [];
  for (let month = todayISO.slice(0, 7); month <= untilMonth; month = shiftMonth(month, 1)) {
    const own = due.filter((p) => p.date.startsWith(month));
    // De lo que queda del mes en curso, solo si hay algo para pagar.
    if (months.length === 0 && own.length === 0) continue;
    const byKind: Record<PesoKind, number> = { fija: 0, cer: 0, tamar: 0, dual: 0, linked: 0 };
    for (const p of own) byKind[kindOf(p.family)!] += p.amountM ?? 0;
    months.push({ month, ...sumOf(own), byKind, maturing: largestFirst(own.filter((p) => p.matures)) });
  }

  const byDay = groupPayments(due);
  let runningM = 0;
  const rows = byDay.flatMap(({ date, payments }): PesoDueRow[] => {
    const paying = payments.filter((p) => !p.matures);
    const lists = [...payments.filter((p) => p.matures).map((p) => [p]), ...(paying.length > 0 ? [paying] : [])];
    return lists.map((list) => {
      const sum = sumOf(list);
      runningM += sum.amountM;
      return { date, payments: list, matures: list[0].matures, ...sum, runningM };
    });
  });

  const puts = catalog.flatMap(({ ticker, embeddedPut, currency }) => {
    const stock = vnoM[ticker];
    const date = embeddedPut && adjustFollowingBusinessDay(embeddedPut.date);
    return date && stock && currency !== "USD" && date >= todayISO ? [{ ticker, date, amountM: (stock * embeddedPut.strikePrice) / 100 }] : [];
  });
  return {
    months,
    rows,
    next: byDay.find((group) => group.payments.some((p) => p.matures)) ?? null,
    untilElection: electionISO > todayISO ? until(electionISO) : null,
    twelveMonths: { ...until(yearEnd), until: yearEnd },
    puts,
    missing: [...new Set(due.filter((p) => p.amountM === null).map((p) => p.ticker))],
  };
}

export interface AuctionRow {
  ticker: string;
  maturityDate: string;
  family: TreasuryAuctionInstrument["family"];
  awardedBillions: number;
  isNew: boolean;
  /** Tasa de corte y tasa de hoy, en % y en la misma unidad: mensual en tasa fija y TAMAR, anual en el resto. */
  cutoffPct: number;
  nowPct: number | null;
}

export interface AuctionReading {
  auction: TreasuryAuction;
  rolloverPct: number;
  /** Ofertas sobre lo adjudicado, en veces. */
  bidToCover: number;
  /** Lo que tomó menos lo que vencía, en billones: positivo si se llevó pesos del mercado. */
  netBillions: number;
  /** Plazo promedio de lo adjudicado, en meses y ponderado por monto. */
  averageMonths: number;
  /** Parte de lo adjudicado que vence después de la elección, en %. */
  afterElectionPct: number;
  /** Cómo se repartió lo adjudicado, en %. Los duales cuentan en la pata en la que se licitaron. */
  mixPct: Partial<Record<AuctionRow["family"], number>>;
  rows: AuctionRow[];
}

const DAYS_PER_MONTH = 365 / 12;
/** Con menos días hasta el vencimiento, un centavo del precio mueve puntos de tasa. */
const MIN_RATE_DAYS = 15;
const isMonthly = (family: AuctionRow["family"]) => family === "FIXED" || family === "TAMAR";

/** Las licitaciones cargadas, de la más nueva a la más vieja, con la tasa de hoy de cada título. */
export function readAuctions(input: {
  auctions: readonly TreasuryAuction[];
  valuations: readonly BondValuation[];
  margins?: Readonly<Record<string, { cerLegRealPct: number | null }>>;
  electionISO: string;
}): AuctionReading[] {
  const daysLeft = new Map(input.valuations.map((v) => [v.bond.ticker, v.daysToMaturity]));
  return input.auctions
    .toSorted((a, b) => b.date.localeCompare(a.date))
    .map((auction) => {
      const { rolloverPct, bidToCover, mixByFamily, groupedInstruments } = computeAuctionAnalytics(auction, [...input.valuations], input.margins);
      const awarded = auction.instruments.reduce((sum, i) => sum + i.awardedBillionsArs, 0);
      const weigh = (value: (i: TreasuryAuctionInstrument) => number) =>
        awarded > 0 ? auction.instruments.reduce((sum, i) => sum + i.awardedBillionsArs * value(i), 0) / awarded : 0;
      return {
        auction,
        rolloverPct,
        bidToCover,
        netBillions: auction.awardedBillionsArs - auction.maturingBillionsArs,
        averageMonths: weigh((i) => diffCalendarDays(auction.settlementDate, i.maturityDate)) / DAYS_PER_MONTH,
        afterElectionPct: weigh((i) => (i.maturityDate > input.electionISO ? 100 : 0)),
        mixPct: Object.fromEntries(mixByFamily.map((m) => [m.family, m.sharePct])),
        rows: groupedInstruments.flatMap((group) =>
          group.rows.map((r): AuctionRow => {
            const show = (tea: number) => (isMonthly(r.family) ? teaToUnit(tea, "tem") : tea);
            return {
              ticker: r.ticker,
              maturityDate: r.maturityDate,
              family: r.family,
              awardedBillions: r.awardedBillionsArs,
              isNew: r.isNew ?? false,
              cutoffPct: show(r.cutoffRatePct),
              nowPct: r.secondaryRatePct === null || (daysLeft.get(r.ticker) ?? 0) < MIN_RATE_DAYS ? null : show(r.secondaryRatePct),
            };
          })
        ),
      };
    });
}

/** Licitaciones del cronograma ya hechas cuyo resultado falta cargar. */
export function missingResults(input: { auctions: readonly TreasuryAuction[]; planned: readonly string[]; todayISO: string }): string[] {
  const last = input.auctions.reduce((max, a) => (a.date > max ? a.date : max), "");
  return input.planned.filter((date) => date > last && date < input.todayISO).sort();
}

/** Títulos del canje con el BCRA cuyo total en circulación todavía es el de antes: falta sumar lo que recibió. */
export function awaitingExchange(input: {
  exchange: { date: string; tickers: readonly string[] } | undefined;
  stocks: Readonly<Record<string, { asOf: string } | undefined>>;
  payments: readonly DuePayment[];
}): string[] {
  const { exchange, stocks, payments } = input;
  if (!exchange) return [];
  const due = new Set(payments.map((p) => p.ticker));
  return exchange.tickers.filter((ticker) => due.has(ticker) && (stocks[ticker]?.asOf ?? "") < exchange.date);
}
