import { beforeAll, describe, expect, it } from "vitest";
import outstandingArs from "@/data/outstanding_ars.json";
import outstandingUsd from "@/data/outstanding_usd.json";
import { agendaIssue, amountText, auctionGap, paymentTitle } from "@/components/macro/AgendaTable";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { buildAgendaRows } from "@/engine/macro/agendaRows";
import { groupPayments, listPayments, type PaymentGroup } from "@/engine/macro/payments";
import { computeMaturitiesAnalytics } from "@/engine/maturityEngine";
import { isArgBusinessDay, isArgTradingDay } from "@/lib/calendarAR";
import { listMarketClosures } from "@/lib/marketClosures";
import type { BondValuation } from "@/types/turbonos";
import type { MacroCalendar } from "@/types/macro";
import { CATALOG, FAIR_DATE, FAIR_REM } from "./helpers/fairMarket";
import { plain } from "./helpers/macroFixture";

const vnoM: Record<string, number> = {
  ...outstandingUsd.vnoUsdM,
  ...Object.fromEntries(Object.entries(outstandingArs.stocks).map(([ticker, s]) => [ticker, s.vnoM])),
};
const valuate = (valuationDateISO: string): BondValuation[] =>
  valuateCatalog({
    catalog: CATALOG,
    rem: FAIR_REM,
    globalScenario: createGlobalFromRem(FAIR_REM),
    overridesByTicker: {},
    quotes: {},
    priceMode: "mid",
    valuationDateISO,
    marketSession: "OPEN",
  });
const groupsFrom = (valuations: BondValuation[], fromISO: string, untilISO: string, stock = vnoM) =>
  groupPayments(listPayments({ valuations, vnoM: stock, fromISO, untilISO }));
const summary = (g: PaymentGroup) => [g.date, g.payer, paymentTitle(g), plain(amountText(g.amountM, g.payer, g.estimated))];

describe("pagos de la agenda", () => {
  let valuations: BondValuation[];
  beforeAll(() => {
    valuations = valuate(FAIR_DATE);
  });

  it("todos los títulos del catálogo tienen monto en circulación", () => {
    const missing = CATALOG.filter((b) => b.maturityDate >= FAIR_DATE && !(vnoM[b.ticker] > 0)).map((b) => b.ticker);
    expect(missing, "cargalos con npm run stock:update").toEqual([]);
  });

  it("junta por día y deudor lo que se paga hasta fin de enero", () => {
    expect(groupsFrom(valuations, FAIR_DATE, "2027-01-31").map(summary).filter(([, , title]) => !String(title).includes("AO2"))).toEqual([
      ["2027-01-04", "TESORO_ARS", "Pagan CUAP, DICP y DIP0", expect.stringMatching(/^\$ 0,5\d bill\.$/)],
      ["2027-01-11", "TESORO_USD", "Pagan Bonares y Globales", "US$ 4.341 M"],
      ["2027-01-15", "TESORO_ARS", "Vencen T15E7 y D15E7", expect.stringMatching(/^≈\$ 27,\d\d bill\.$/)],
      ["2027-01-29", "TESORO_ARS", "Vencen S29E7, D29E7 y X29E7", expect.stringMatching(/^≈\$ 15,\d\d bill\.$/)],
    ]);
  });

  it("T15E7 paga el 15/1 lo que da la cuenta a mano: 12,48 billones por su valor final", () => {
    const flow = valuations.find((v) => v.bond.ticker === "T15E7")!.projectedFlows.at(-1)!;
    const [payment] = listPayments({ valuations, vnoM, fromISO: "2027-01-15", untilISO: "2027-01-15" }).filter((p) => p.ticker === "T15E7");
    expect(payment).toMatchObject({ currency: "ARS", matures: true, estimated: false, contractualDate: "2027-01-15" });
    expect(payment.amountM).toBeCloseTo((12_482_247 * flow.nominalAmount) / 100, 0);
    expect(payment.amountM! / 1e6).toBeCloseTo(20.1, 1);
  });

  it("en dólares, son los mismos pagos que muestra Vencimientos", () => {
    const { scheduleRows } = computeMaturitiesAnalytics({
      catalog: CATALOG,
      valuations,
      outstandingVnoUsdM: outstandingUsd.vnoUsdM,
      valuationDateISO: FAIR_DATE,
      lawFilter: "ALL",
    });
    const expected = new Map(
      scheduleRows.filter((r) => r.stockAmountUsdM !== null && r.date <= "2027-12-31").map((r) => [`${r.ticker} ${r.date}`, r.stockAmountUsdM!])
    );
    const own = listPayments({ valuations, vnoM, fromISO: "2026-12-24", untilISO: "2027-12-31" }).filter((p) => p.currency === "USD");
    expect(own.length).toBeGreaterThan(50);
    expect(own.map((p) => `${p.ticker} ${p.date}`).sort()).toEqual([...expected.keys()].sort());
    // Vencimientos suma capital e intereses y la valuación toma el total del catálogo: difieren en el cuarto decimal.
    for (const p of own) expect(p.amountM, `${p.ticker} ${p.date}`).toBeCloseTo(expected.get(`${p.ticker} ${p.date}`)!, 1);
  });

  it("un pago está en la lista hasta el día en que se paga, y una sola vez", () => {
    for (const [day, title] of [["2027-01-11", "Pagan Bonares y Globales"], ["2027-01-15", "Vencen T15E7 y D15E7"]]) {
      // Tres ruedas antes, la anterior y el mismo día. Con precios de la rueda anterior, desde hoy.
      for (const base of ["2027-01-06", "2027-01-08", "2027-01-11", "2027-01-14", "2027-01-15"].filter((d) => d <= day)) {
        const groups = groupsFrom(valuate(base), base, day).filter((g) => g.date === day && g.payer !== "BCRA");
        expect(groups.map((g) => paymentTitle(g)), `${title} visto el ${base}`).toEqual([title]);
        expect(new Set(groups[0].payments.map((p) => p.ticker)).size).toBe(groups[0].payments.length);
      }
    }
  });

  it("lo que se paga hoy no suma en el valor del bono ni en los cobros de quien compra hoy", () => {
    const paid = valuate("2027-01-11").find((v) => v.bond.ticker === "GD30")!;
    expect(paid.paidTodayFlows?.map((f) => f.date)).toEqual(["2027-01-09"]);
    expect([...paid.projectedFlows, ...(paid.exCouponFlows ?? []), ...(paid.pendingPaymentFlows ?? [])].some((f) => f.date === "2027-01-09")).toBe(false);
  });

  it("sin el monto en circulación no inventa: dice qué falta, y la suma no lo incluye", () => {
    const groups = groupsFrom(valuations, "2027-01-15", "2027-01-29", { T15E7: vnoM.T15E7 });
    const [first, last] = groups.filter((g) => g.payer === "TESORO_ARS");
    expect(first.missing).toEqual(["D15E7"]);
    expect(first.amountM! / 1e6).toBeCloseTo(20.1, 1);
    expect(last).toMatchObject({ amountM: null });
    expect(amountText(last.amountM, last.payer, last.estimated)).toBe("Sin dato");
  });

  it("con muchos títulos nombra a los tres más grandes y cuántos quedan", () => {
    const [group] = groupsFrom(valuations, "2027-01-15", "2027-01-15");
    const many = ["A1", "A2", "A3", "A4", "A5"].map((ticker) => ({ ...group.payments[0], ticker, matures: ticker === "A5" }));
    expect(paymentTitle({ ...group, payments: many })).toBe("Vence A5; pagan A1, A2, A3 y A4");
    expect(paymentTitle({ ...group, payments: many.map((p) => ({ ...p, matures: false })) })).toBe("Pagan A1, A2, A3 y 2 más");
    expect(paymentTitle({ ...group, payments: many.slice(0, 3) }, true)).toBe("A1 y 2 más");
    expect(paymentTitle({ ...group, payments: many }, true)).toBe("Vence A5");
  });
});

describe("feriados de la agenda", () => {
  it("las fiestas de 2026: el 24 hay rueda y no se liquida, y el 31 y el 1 van juntos", () => {
    expect(listMarketClosures("2026-12-23", "2027-01-31")).toEqual([
      { from: "2026-12-24", to: "2026-12-24", names: ["Asueto bancario"], tradesUntil: "15:00" },
      { from: "2026-12-25", to: "2026-12-25", names: ["Navidad"], tradesUntil: null },
      { from: "2026-12-31", to: "2027-01-01", names: ["Asueto bancario", "Año Nuevo"], tradesUntil: null },
    ]);
  });

  it("2027 completo: están todos los días de semana sin rueda y cada uno con su nombre", () => {
    const closures = listMarketClosures("2027-01-01", "2027-12-31");
    expect(closures.map((c) => [c.from, c.to, c.names.join(", ")])).toEqual([
      ["2027-01-01", "2027-01-01", "Año Nuevo"],
      ["2027-02-08", "2027-02-09", "Carnaval"],
      ["2027-03-24", "2027-03-26", "Día de la Memoria, Jueves Santo, Viernes Santo"],
      ["2027-04-02", "2027-04-02", "Día del Veterano"],
      ["2027-05-25", "2027-05-25", "25 de Mayo"],
      ["2027-06-21", "2027-06-21", "Güemes"],
      ["2027-07-09", "2027-07-09", "Día de la Independencia"],
      ["2027-08-16", "2027-08-16", "San Martín"],
      ["2027-10-11", "2027-10-11", "Diversidad Cultural"],
      ["2027-12-08", "2027-12-08", "Inmaculada Concepción"],
      ["2027-12-24", "2027-12-24", "Asueto bancario"],
      ["2027-12-31", "2027-12-31", "Asueto bancario"],
    ]);
  });

  it("un feriado que no fija la ley queda sin nombre", () => {
    expect(listMarketClosures("2026-11-09", "2026-11-10")).toEqual([{ from: "2026-11-09", to: "2026-11-10", names: [], tradesUntil: null }]);
  });

  it("ningún día de la lista tiene rueda, salvo los que dicen hasta qué hora", () => {
    for (const { from, to, tradesUntil } of listMarketClosures("2024-01-01", "2032-12-31")) {
      expect(isArgBusinessDay(from) || isArgBusinessDay(to), from).toBe(false);
      expect(isArgTradingDay(from), from).toBe(tradesUntil !== null);
    }
  });
});

describe("orden de la agenda y avisos", () => {
  const auction = { date: "2027-01-15", closes: null, settlement: "2027-01-19", instruments: [], url: "" };

  it("va por fecha; en el día, feriado, licitación y pago. Los cupones chicos quedan fuera de la lista corta", () => {
    const rows = buildAgendaRows({
      releases: [],
      auctions: [auction],
      payments: groupsFrom(valuate(FAIR_DATE), FAIR_DATE, "2027-01-29"),
      closures: listMarketClosures(FAIR_DATE, "2027-01-29"),
      untilISO: "2027-01-29",
    });
    expect(rows.map((r) => `${r.date} ${r.kind}${r.main ? "" : " (chico)"}`)).toEqual([
      "2026-12-24 feriado",
      "2026-12-25 feriado",
      "2026-12-29 pago (chico)",
      "2026-12-31 feriado",
      "2027-01-04 pago (chico)",
      "2027-01-04 pago",
      "2027-01-11 pago",
      "2027-01-15 licitacion",
      "2027-01-15 pago",
      "2027-01-29 pago (chico)",
      "2027-01-29 pago",
    ]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });

  it("avisa qué fuente falla y hasta cuándo hay cronograma", () => {
    const calendar: MacroCalendar = {
      events: [],
      auctions: { events: [], until: "2026-12-31", live: true },
      coverage: { indec: null, bcra: null, hacienda: null },
      live: true,
      savedOn: "2026-12-22",
    };
    expect(agendaIssue(calendar)).toBeNull();
    expect(agendaIssue({ ...calendar, auctions: { ...calendar.auctions, live: false } })).toBe("Falta consultar si hay un llamado a licitación nuevo.");
    expect(agendaIssue({ ...calendar, live: false })).toContain("22/12/2026");
    expect(auctionGap(calendar, "2027-01-31")).toBe("Sin fechas oficiales de licitaciones después del 31/12/2026");
    expect(auctionGap(calendar, "2026-12-31")).toBeNull();
    expect(auctionGap({ ...calendar, auctions: { ...calendar.auctions, events: [auction] } }, "2027-01-31")).toBeNull();
  });
});
