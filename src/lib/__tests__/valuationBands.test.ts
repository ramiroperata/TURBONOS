import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import equityHistory from "@/data/equity/equity_history.json";
import { balanceChanges, MAX_CHANGES } from "@/engine/equity/balanceChanges";
import { buildCapitalStructure, buildUsCapitalStructure } from "@/engine/equity/capitalStructure";
import { nextEvents, nextUsBalance } from "@/engine/equity/nextEvents";
import { priceWithoutDividends } from "@/engine/equity/totalReturn";
import {
  bandOf,
  cepoRanges,
  coversWindow,
  MIN_SESSIONS,
  multipleHistory,
  percentileText,
  publishedIpcMonth,
  reportKnownAt,
  windowsOf,
  windowStart,
  type MultiplePoint,
  type ValuationReport,
} from "@/engine/equity/valuationBands";
import { pickTab, PROFILE_TABS, tabsFor } from "@/components/equity/profileTabs";
import { stockListing } from "@/lib/equity/catalog";
import { hasValuationHistory, usCompanyOf } from "@/lib/equity/companies";
import { COMPANY_PAPERS, companyDataOf } from "@/lib/equity/companyData";
import { valuationHistoryOf } from "@/lib/equity/valuationHistory";
import type { DividendNotice } from "@/types/equityData";

const report = (over: Partial<ValuationReport>): ValuationReport => ({
  closeISO: "2025-09-30",
  filedISO: "2025-11-10",
  sharesM: 100,
  netIncomeOwners: 100,
  equityOwners: 1000,
  minorityInterest: 0,
  netDebt: 200,
  ebitda: 300,
  ...over,
});
const point = (date: string, pe: number | null): MultiplePoint => ({ date, closeISO: null, pe, evEbitda: null, pb: null });
/** Días corridos desde una fecha: alcanza para armar ruedas de mentira. */
const days = (from: string, count: number) => Array.from({ length: count }, (_, i) => new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10));

const COVERED = COMPANY_PAPERS.filter(({ list, symbol }) => hasValuationHistory(list, symbol));

describe("F-13: cada rueda usa solo los balances ya presentados", () => {
  const reports = [report({}), report({ closeISO: "2025-12-31", filedISO: "2026-03-10", netIncomeOwners: 200 })];

  it("el balance del 31/12 presentado el 10/03 vale desde el 10/03, no antes", () => {
    const [before, after] = multipleHistory({ model: "no_financiera", base: "USD", reports, ipc: {}, dates: ["2026-03-09", "2026-03-10"], prices: [10, 10] });
    expect(before).toMatchObject({ closeISO: "2025-09-30", pe: 10 });
    expect(after).toMatchObject({ closeISO: "2025-12-31", pe: 5 });
  });

  it("antes del primer balance no hay múltiplo", () => {
    expect(reportKnownAt(reports, "2025-11-09")).toBeNull();
    expect(multipleHistory({ model: "no_financiera", base: "USD", reports, ipc: {}, dates: ["2025-11-09"], prices: [10] })).toEqual([{ date: "2025-11-09", closeISO: null, pe: null, pb: null, evEbitda: null }]);
  });

  it("en ninguna empresa hay un balance presentado antes de su cierre ni fuera de orden", () => {
    for (const paper of COVERED) {
      const { reports: own } = valuationHistoryOf(paper)!;
      expect(own.length, paper.symbol).toBeGreaterThan(0);
      own.forEach((r, i) => {
        expect(r.filedISO > r.closeISO, `${paper.symbol} ${r.closeISO}`).toBe(true);
        if (i > 0) expect(r.closeISO > own[i - 1].closeISO, `${paper.symbol} ${r.closeISO}`).toBe(true);
      });
    }
  });
});

describe("las acciones de cada balance de EE.UU., en acciones de hoy", () => {
  const sharesAt = (symbol: string, closeISO: string) => valuationHistoryOf({ list: "cedears", symbol })!.reports.find((r) => r.closeISO === closeISO)!.sharesM!;

  it("usa el split cargado aunque la empresa haya emitido en el medio", () => {
    // De junio a septiembre de 2024 pasó de 17,9 a 197,3 millones: es un 10 a 1 con emisión, no un 11 a 1.
    expect(sharesAt("MSTR", "2024-06-30")).toBeCloseTo(178.61, 1);
    expect(sharesAt("PANW", "2024-10-31")).toBeCloseTo(656.2, 0);
  });

  it("no toma una emisión grande por un split", () => {
    expect(sharesAt("CRWV", "2025-03-31")).toBeCloseTo(479.977, 2);
  });

  it("no arranca antes de que la empresa se separe de otra", () => {
    const first = (symbol: string) => valuationHistoryOf({ list: "cedears", symbol })!.reports[0].closeISO;
    expect([first("GE"), first("WDC")]).toEqual(["2024-06-30", "2025-03-28"]);
  });
});

describe("F-14: el balance se lleva a la rueda solo con el IPC ya publicado", () => {
  it("el IPC de un mes se conoce a mediados del siguiente", () => {
    expect(publishedIpcMonth("2026-03-15")).toBe("2026-01");
    expect(publishedIpcMonth("2026-03-16")).toBe("2026-02");
    expect(publishedIpcMonth("2026-01-20")).toBe("2025-12");
    expect(publishedIpcMonth("2026-01-05")).toBe("2025-11");
  });

  it("una inflación posterior a la rueda no cambia el múltiplo", () => {
    const input = { model: "banco", base: "ARS", reports: [report({})], dates: ["2025-12-20"], prices: [10] } as const;
    const ipc = { "2025-09": 100, "2025-10": 110, "2025-11": 120 };
    const [then] = multipleHistory({ ...input, ipc });
    expect(then.pb).toBeCloseTo((10 * 100) / (1000 * 1.2), 10);
    expect(multipleHistory({ ...input, ipc: { ...ipc, "2025-12": 500, "2026-01": 900 } })).toEqual([then]);
  });

  it("el P/B de Galicia del 20/06/2024 se rehace a mano con el balance de marzo", () => {
    const { reports, ipc } = valuationHistoryOf({ list: "stocks", symbol: "GGAL" })!;
    const [date, price] = ["2024-06-20", 4000];
    const march = reports.find((r) => r.closeISO === "2024-03-31")!;
    expect(march.filedISO <= date).toBe(true);
    // Al 20/06 el último IPC publicado es el de mayo.
    const raw = equityHistory.ipc as Record<string, number>;
    const byHand = (price * march.sharesM!) / (march.equityOwners! * (raw["2024-05"] / raw["2024-03"]));
    const [{ pb, closeISO }] = multipleHistory({ model: "banco", base: "ARS", reports, ipc, dates: [date], prices: [price] });
    expect(closeISO).toBe("2024-03-31");
    expect(Math.abs(pb! / byHand - 1)).toBeLessThan(0.005);
  });

  it("si falta el IPC no hay múltiplo, en vez de uno sin ajustar", () => {
    expect(multipleHistory({ model: "banco", base: "ARS", reports: [report({})], ipc: { "2025-09": 100, "2025-12": 130 }, dates: ["2025-12-20"], prices: [10] })[0].pb).toBeNull();
  });
});

describe("F-15: bandas, percentil y tramos con brecha", () => {
  const dates = days("2024-01-01", 400);
  const points = dates.map((d, i) => point(d, i % 7 === 1 ? null : 5 + ((i * 37) % 100) / 10));

  it("los percentiles están en orden y el actual, entre 0 y 100", () => {
    const band = bandOf(points, "pe", dates[0])!;
    expect(band.p10).toBeLessThanOrEqual(band.p25);
    expect(band.p25).toBeLessThanOrEqual(band.p50);
    expect(band.p50).toBeLessThanOrEqual(band.p75);
    expect(band.p75).toBeLessThanOrEqual(band.p90);
    expect(band.validSessions).toBe(points.filter((p) => p.pe !== null).length);
    expect(band.sessions).toBe(400);
    expect(band.currentPercentile).toBeGreaterThanOrEqual(0);
    expect(band.currentPercentile).toBeLessThanOrEqual(100);
  });

  it("con menos de un año de ruedas no hay banda", () => {
    expect(bandOf(points.filter((p) => p.pe !== null).slice(0, MIN_SESSIONS - 1), "pe", dates[0])).toBeNull();
  });

  it("si la última rueda no se puede calcular, no hay percentil", () => {
    const band = bandOf([...points, point("2025-03-01", null)], "pe", dates[0])!;
    expect(band.current).toBeNull();
    expect(percentileText(band, "de los últimos 3 años")).toBeNull();
  });

  it("marca los tramos con el CCL a más de 20% del oficial y no los parte por unas ruedas sueltas", () => {
    const session = days("2024-01-01", 40);
    const ccl = session.map((_, i) => (i < 5 ? 110 : i < 20 ? (i === 10 ? 115 : 130) : 105));
    expect(cepoRanges(session, ccl, session.map(() => 100))).toEqual([{ from: session[5], to: session[19] }]);
    expect(cepoRanges(session, session.map(() => null), session.map(() => 100))).toEqual([]);
  });

  it("una ventana más larga aparece solo si la historia llega", () => {
    const short = [point("2024-06-03", 5), point("2026-12-24", 5)];
    expect(windowsOf(short, 10)).toEqual([3]);
    expect(windowsOf([point("2023-01-03", 5), ...short], 10)).toEqual([3, 5]);
    expect(windowsOf([point("2016-12-30", 5), ...short], 10)).toEqual([3, 5, 10]);
    expect(windowsOf([point("2016-12-30", 5), ...short], 5)).toEqual([3, 5]);
    expect(coversWindow({ startISO: "2022-04-13" }, windowStart("2026-12-24", 5))).toBe(false);
    expect(coversWindow({ startISO: "2021-12-27" }, windowStart("2026-12-24", 5))).toBe(true);
  });

  it("el texto dice una posición y no opina", () => {
    expect(percentileText({ currentPercentile: 62.9 }, "de los últimos 5 años")).toBe("Más alto que en el 62% de las ruedas de los últimos 5 años");
    expect(percentileText({ currentPercentile: 99.9 }, "de los últimos 5 años")).not.toContain("100%");
    // Sin comentarios: lo que se muestra.
    const shown = [
      "company/ValuationBandsCard.tsx",
      "company/EntryValuationScatterCard.tsx",
      "company/ReverseResidualIncomeCard.tsx",
      "company/CompanySummary.tsx",
      "company/BalanceChangesCard.tsx",
      "SummaryTab.tsx",
      "EquityProfile.tsx",
      "MarketCards.tsx",
    ]
      .map((file) => readFileSync(`src/components/equity/${file}`, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""))
      .join("\n");
    expect(shown).not.toMatch(/\b(car[oa]s?|barat[oa]s?|comprar ahora|precio objetivo|puntaje)\b/i);
  });
});

describe("el último punto de la historia es el número de la tarjeta", () => {
  const [today, priceArs, priceUsd, ccl] = ["2026-12-24", 5000, 250, 1760];

  it.each(COVERED.map((p) => [p.symbol, p] as const))("%s", (symbol, paper) => {
    const data = companyDataOf(paper);
    const { base, reports, ipc } = valuationHistoryOf(paper)!;
    const listing = stockListing(symbol);
    const isUs = data.us !== null;
    const model = isUs ? usCompanyOf(paper.list, symbol)!.model : listing!.model!;
    const structure = isUs
      ? buildUsCapitalStructure(data.us!, { model, priceUsd, splitFactor: 1 })!
      : buildCapitalStructure(data.fundamentals!, { model, nominalValue: listing!.nominalValue! }, { priceArs, priceISO: today, ccl })!;
    const [last] = multipleHistory({ model, base, reports, ipc, dates: [today], prices: [isUs ? priceUsd : priceArs], ...(!isUs && base === "USD" && { ccl: [ccl] }) });
    for (const key of ["pe", "pb", "evEbitda"] as const) {
      // Los 12 meses de Central Puerto suman un trimestre en pesos y tres en dólares: la tarjeta lo avisa y la historia no lo usa.
      if (symbol === "CEPU" && key !== "pb") {
        expect(last[key]).toBeNull();
        continue;
      }
      const card = structure.multiples[key].value;
      if (card === null) expect(last[key], key).toBeNull();
      else expect(Math.abs(last[key]! / card - 1), key).toBeLessThan(0.001);
    }
  });
});

describe("precio sin dividendos", () => {
  it("deshace el ajuste de cada fecha ex", () => {
    // 100, paga 5 y abre en 95; después sube a 97. El ajustado baja lo de antes en 95/100.
    const series = { dates: ["2026-01-02", "2026-01-05", "2026-01-06"], values: [95, 95, 97] };
    const prices = priceWithoutDividends(series, [{ date: "2026-01-05", amount: 5 }]);
    expect(prices[0]).toBeCloseTo(100, 8);
    expect(prices.slice(1)).toEqual([95, 97]);
  });
});

describe("qué cambió y qué viene", () => {
  it("cada empresa tiene hasta tres renglones, todos con contra qué se comparan", () => {
    for (const paper of COVERED) {
      const { fundamentals, us } = companyDataOf(paper);
      const rows = balanceChanges((fundamentals ?? us)!, stockListing(paper.symbol)?.model ?? "no_financiera");
      expect(rows.length).toBeLessThanOrEqual(MAX_CHANGES);
      for (const r of rows) expect([r.now, r.before, r.change], `${paper.symbol} ${r.key}`).not.toContain(null);
    }
  });

  it("el próximo balance de una de EE.UU. sale del mismo trimestre del año anterior", () => {
    expect(nextUsBalance({ closeISO: "2025-12-27", form: "10-Q" })).toEqual({ closeISO: "2026-12-26", dueISO: "2027-02-04", isEstimated: true });
    expect(nextUsBalance({ closeISO: "2025-12-31", form: "10-K" })).toEqual({ closeISO: "2026-12-31", dueISO: "2027-03-01", isEstimated: true });
  });

  it("ordena lo que viene, no muestra lo que pasó y avisa un balance vencido", () => {
    const notice = { exDate: "2027-01-05", exDateVerified: true, paymentDate: "2027-01-08", url: "u" } as DividendNotice;
    const past = { exDate: "2026-12-01", exDateVerified: true, paymentDate: "2026-12-05", url: "u" } as DividendNotice;
    const unsure = { exDate: "2027-01-04", exDateVerified: false, paymentDate: null, url: "u" } as DividendNotice;
    const balance = { closeISO: "2026-12-31", dueISO: "2027-03-11" };
    expect(nextEvents({ sessionISO: "2026-12-24", notices: [past, unsure, notice], balance }).map((e) => [e.kind, e.date])).toEqual([
      ["ex", "2027-01-05"],
      ["payment", "2027-01-08"],
      ["balance", "2027-03-11"],
    ]);
    expect(nextEvents({ sessionISO: "2027-03-12", notices: [], balance })[0].isLate).toBe(true);
  });
});

describe("solapas de la ficha", () => {
  const ids = (list: "stocks" | "cedears", symbol: string) => tabsFor(list, symbol).map((t) => t.id);

  it("van las seis en el mismo orden, y un ETF no tiene valuación ni resultados", () => {
    expect(ids("stocks", "GGAL")).toEqual(PROFILE_TABS.map((t) => t.id));
    expect(ids("cedears", "AAPL")).toEqual(PROFILE_TABS.map((t) => t.id));
    expect(ids("cedears", "SPY")).toEqual(["resumen", "deuda", "precio", "eventos"]);
  });

  it("manda el enlace, después la última elegida, y si el papel no la tiene, el resumen", () => {
    const [all, etf] = [tabsFor("stocks", "GGAL"), tabsFor("cedears", "SPY")];
    expect(pickTab("precio", "valuacion", all)).toBe("precio");
    expect(pickTab(null, "valuacion", all)).toBe("valuacion");
    expect(pickTab("cualquiera", null, all)).toBe("resumen");
    expect(pickTab(null, "valuacion", etf)).toBe("resumen");
  });
});
