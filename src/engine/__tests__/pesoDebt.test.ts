import { beforeAll, describe, expect, it } from "vitest";
import cronograma from "@/data/macro/treasury_calendar.json";
import outstandingArs from "@/data/outstanding_ars.json";
import auctionsFile from "@/data/treasury_auctions.json";
import { ELECTION } from "@/data/macro/election";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { computeFloatingMargins } from "@/engine/floatingMarginEngine";
import { listPayments, type DuePayment } from "@/engine/macro/payments";
import { awaitingExchange, buildPesoMaturities, missingResults, PESO_KINDS, readAuctions, type PesoMaturities } from "@/engine/macro/pesoDebt";
import type { BondValuation, MarketQuote, TreasuryAuction } from "@/types/turbonos";
import { CATALOG, FAIR_DATE, FAIR_REM } from "./helpers/fairMarket";

const UNTIL = "2028-12";
const vnoM = Object.fromEntries(Object.entries(outstandingArs.stocks).map(([ticker, s]) => [ticker, s.vnoM]));
const auctions = auctionsFile.auctions as TreasuryAuction[];
const quote = (ticker: string, mid: number): MarketQuote => ({ ticker, bid: mid, ask: mid, last: mid, mid, volume: 1, pctChange: null });
const valuate = (quotes: Record<string, MarketQuote> = {}): BondValuation[] =>
  valuateCatalog({
    catalog: CATALOG,
    rem: FAIR_REM,
    globalScenario: createGlobalFromRem(FAIR_REM),
    overridesByTicker: {},
    quotes,
    priceMode: "mid",
    valuationDateISO: FAIR_DATE,
    marketSession: "OPEN",
  });
const build = (payments: readonly DuePayment[], todayISO = FAIR_DATE) =>
  buildPesoMaturities({ payments, catalog: CATALOG, vnoM, todayISO, untilMonth: UNTIL, electionISO: ELECTION.firstRound });

describe("vencimientos en pesos por mes", () => {
  let payments: DuePayment[];
  let debt: PesoMaturities;
  beforeAll(() => {
    payments = listPayments({ valuations: valuate(), vnoM, fromISO: FAIR_DATE, untilISO: "2028-12-31" });
    debt = build(payments);
  });
  const month = (key: string) => debt.months.find((m) => m.month === key)!;

  it("cada pago en pesos cae en un mes y en un tipo, una sola vez", () => {
    const total = payments.filter((p) => p.currency === "ARS").reduce((sum, p) => sum + p.amountM!, 0);
    expect(debt.months.reduce((sum, m) => sum + m.amountM, 0)).toBeCloseTo(total, 3);
    expect(debt.rows.at(-1)!.runningM).toBeCloseTo(total, 3);
    for (const m of debt.months) expect(PESO_KINDS.reduce((sum, kind) => sum + m.byKind[kind], 0), m.month).toBeCloseTo(m.amountM, 3);
    expect(debt.missing).toEqual([]);
  });

  it("enero de 2027: 27,3 billones el 15 y 15 el 29, más los cupones", () => {
    expect(debt.next).toMatchObject({ date: "2027-01-15", payer: "TESORO_ARS" });
    expect(debt.next!.amountM! / 1e6).toBeCloseTo(27.3, 1);
    expect(month("2027-01").maturing.map((p) => p.ticker)).toEqual(["T15E7", "S29E7", "D15E7", "D29E7", "X29E7"]);
    expect(month("2027-01").byKind.fija / 1e6).toBeCloseTo(20.11 + 7.83, 1);
    expect(month("2027-01").amountM / 1e6).toBeCloseTo(42.9, 0);
  });

  it("un bono CER vence por lo que da la cuenta a mano: nominal por CER final sobre CER de emisión", () => {
    const tzxd7 = month("2027-12").maturing.find((p) => p.ticker === "TZXD7")!;
    const flow = valuate().find((v) => v.bond.ticker === "TZXD7")!.projectedFlows.at(-1)!;
    expect(tzxd7.amountM).toBeCloseTo((9_092_457.49 * flow.nominalAmount) / 100, 0);
    // Con el CER del 23/12/2026 (893,27) y sin más inflación serían 30 billones: el resto es lo que falta publicar.
    expect(tzxd7.amountM! / 1e6).toBeGreaterThan((9.0925 * 893.27) / 271.0476);
    expect(tzxd7.estimated).toBe(true);
  });

  it("corta el día de la elección: el TZXS7 vence antes y el TZXO7, cinco días después", () => {
    const upTo = (date: string) => payments.filter((p) => p.currency === "ARS" && p.date <= date).reduce((sum, p) => sum + p.amountM!, 0);
    expect(debt.untilElection!.amountM).toBeCloseTo(upTo("2027-09-30"), 3);
    expect(debt.untilElection!.amountM).toBeLessThan(upTo("2027-10-29") - 4e6);
    expect(build(payments, "2027-10-24").untilElection).toBeNull();
  });

  it("los 12 meses llegan hasta el mismo día del año que viene", () => {
    expect(debt.twelveMonths.until).toBe("2027-12-22");
    expect(debt.twelveMonths.amountM).toBeGreaterThan(debt.untilElection!.amountM);
  });

  it("el TY30P se puede devolver el 31/05/2027: 1,69 billones que no están en las barras", () => {
    expect(debt.puts).toEqual([{ ticker: "TY30P", date: "2027-05-31", amountM: expect.closeTo(1_691_807.34, 1) }]);
    expect(build(payments, "2027-06-01").puts).toEqual([]);
  });

  it("del mes en curso solo cuenta lo que falta pagar, y si no falta nada no lo dibuja", () => {
    expect(debt.months[0].month).toBe("2027-01");
    expect(build(payments, "2027-01-20").months[0].amountM / 1e6).toBeCloseTo(15, 0);
    expect(build(payments, "2027-01-15").next!.date).toBe("2027-01-15");
  });

  it("un título sin monto en circulación se nombra y no se suma como cero", () => {
    const partial = build(listPayments({ valuations: valuate(), vnoM: { ...vnoM, T15E7: undefined }, fromISO: FAIR_DATE, untilISO: "2028-12-31" }));
    expect(partial.missing).toEqual(["T15E7"]);
    expect(partial.next!.missing).toEqual(["T15E7"]);
  });

  it("sin bonos no inventa nada", () => {
    expect(build([])).toMatchObject({ months: [], rows: [], next: null, twelveMonths: { amountM: 0 } });
  });

  it("avisa qué títulos tienen de menos el canje con el BCRA, hasta que se conozca el total o venzan", () => {
    const exchange = { date: "2026-11-25", tickers: ["D15E7", "D29E7", "T30J7"] };
    const { stocks } = outstandingArs;
    expect(awaitingExchange({ exchange, stocks, payments })).toEqual(exchange.tickers);
    expect(awaitingExchange({ exchange, stocks: { ...stocks, T30J7: { asOf: "2027-01-13" } }, payments })).toEqual(["D15E7", "D29E7"]);
    expect(awaitingExchange({ exchange, stocks, payments: payments.filter((p) => p.date > "2027-01-29") })).toEqual(["T30J7"]);
    expect(awaitingExchange({ exchange: undefined, stocks, payments })).toEqual([]);
  });
});

describe("últimas licitaciones", () => {
  const read = (quotes: Record<string, MarketQuote> = {}) => {
    const valuations = valuate(quotes);
    return readAuctions({ auctions, valuations, margins: computeFloatingMargins(valuations, FAIR_REM, FAIR_DATE), electionISO: ELECTION.firstRound });
  };

  it("la del 11/12 da lo que dice el comunicado", () => {
    const [last] = read();
    expect(last.auction.date).toBe("2026-12-11");
    expect(last.rolloverPct).toBeCloseTo(91.3, 1);
    expect(last.netBillions).toBeCloseTo(-1.3, 2);
    // El comunicado publica la TEM de corte: 2,36% y 2,60%.
    const cutoffs = Object.fromEntries(last.rows.map((r) => [r.ticker, r.cutoffPct]));
    expect(cutoffs.S16A7).toBeCloseTo(2.36, 2);
    expect(cutoffs.S31G7).toBeCloseTo(2.6, 2);
    // Las que no son nominales van en TEA, como en el comunicado.
    expect(cutoffs).toMatchObject({ TZXO7: 7.9, TXMD8: 8.2, D30N7: 7.99 });
  });

  it("cuánto quedó después de la elección y a qué plazo, a mano", () => {
    const [last] = read();
    const after = 2.38 + 2.6 + 1.21 + 0.31;
    expect(last.afterElectionPct).toBeCloseTo((after / 13.57) * 100, 1);
    // Del 15/12/2026 a cada vencimiento, en días.
    const days = 3.72 * 122 + 1.86 * 259 + 1.08 * 167 + 2.38 * 318 + 2.6 * 731 + 1.21 * 927 + 0.41 * 106 + 0.31 * 350;
    expect(last.averageMonths).toBeCloseTo(days / 13.57 / (365 / 12), 2);
  });

  it("los duales se comparan con su pata CER, no quedan sin tasa", () => {
    const [last] = read({ TXMD8: quote("TXMD8", 98.8) });
    const row = last.rows.find((r) => r.ticker === "TXMD8")!;
    expect(row.nowPct).not.toBeNull();
    expect(row.nowPct!).toBeGreaterThan(5);
    expect(row.nowPct!).toBeLessThan(10);
  });

  it("sin precio, o a días de vencer, no hay tasa de hoy", () => {
    expect(read()[0].rows.every((r) => r.nowPct === null)).toBe(true);
    const nowPct = (daysToMaturity: number) => {
      const valuations = valuate({ S16A7: quote("S16A7", 101) }).map((v) => (v.bond.ticker === "S16A7" ? { ...v, daysToMaturity } : v));
      return readAuctions({ auctions, valuations, electionISO: ELECTION.firstRound })[0].rows.find((r) => r.ticker === "S16A7")!.nowPct;
    };
    expect(nowPct(15)).not.toBeNull();
    expect(nowPct(14)).toBeNull();
  });

  it("avisa si una licitación del cronograma ya se hizo y falta cargarla", () => {
    const planned = cronograma.auctions.map(([, date]) => date);
    expect(missingResults({ auctions, planned, todayISO: "2026-12-23" })).toEqual([]);
    expect(missingResults({ auctions: auctions.slice(1), planned, todayISO: "2026-12-23" })).toEqual(["2026-12-11"]);
    // El mismo día todavía no hay resultado.
    expect(missingResults({ auctions: auctions.slice(1), planned, todayISO: "2026-12-11" })).toEqual([]);
  });
});
