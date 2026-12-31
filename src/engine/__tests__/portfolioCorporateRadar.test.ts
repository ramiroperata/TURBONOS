import { describe, expect, it } from "vitest";
import {
  buildPortfolioCorporateRadar,
  decodeSec8kItems,
  parseSecFilings,
} from "@/engine/portfolio/corporateRadar";
import type { CorporateRadarResponse } from "@/types/corporateRadar";
import type { BookHolding, HoldingClass } from "@/types/portfolio";

const TODAY = "2026-12-30";

const holding = (
  holdingClass: HoldingClass,
  symbol: string,
  valueArs: number,
  weightPct: number,
  extra: Partial<BookHolding> = {}
) =>
  ({
    key: `${holdingClass}:${symbol}`,
    holdingClass,
    symbol,
    name: symbol,
    familyLabel: holdingClass,
    species: holdingClass === "bond" || holdingClass === "on" ? "ARS" : null,
    currency: "ARS",
    price: valueArs > 0 ? 100 : null,
    quantity: 10,
    valueArs,
    weightPct,
    dayChangePct: null,
    tradedArs: null,
    feedKey: null,
    maturityDate: null,
    ...extra,
  }) as BookHolding;

describe("decodeSec8kItems", () => {
  it("omite 9.01 cuando hay ítems sustantivos y traduce varios ítems en español", () => {
    expect(decodeSec8kItems(["2.02", "9.01"])).toBe("Resultados y situación financiera");
    expect(decodeSec8kItems(["1.01", "5.02", "9.01"])).toBe(
      "Acuerdo material · Cambio de directores o ejecutivos"
    );
  });

  it("muestra 9.01 cuando es el único ítem y normaliza cadenas separadas por coma", () => {
    expect(decodeSec8kItems(["9.01"])).toBe("Estados financieros y anexos");
    expect(decodeSec8kItems(["2.02, 7.01", "2.02"])).toBe(
      "Resultados y situación financiera · Divulgación Reg FD"
    );
  });

  it("usa fallback limpio o etiqueta por defecto cuando no hay ítems", () => {
    expect(decodeSec8kItems([], "8-K")).toBe("Hecho relevante (8-K)");
    expect(decodeSec8kItems([], "Current Report on Merger")).toBe("Current Report on Merger");
    expect(decodeSec8kItems(["8.99"])).toBe("Ítem 8.99");
  });
});

describe("parseSecFilings", () => {
  const sampleJson = {
    filings: {
      recent: {
        form: ["8-K", "4", "10-Q", "S-8", "6-K", "SC 13G", "8-K/A", "8-K"],
        filingDate: [
          "2026-12-20",
          "2026-12-19",
          "2026-11-15",
          "2026-11-10",
          "2026-12-10",
          "2026-12-05",
          "2026-12-22",
          "2026-01-05",
        ],
        reportDate: [
          "2026-12-18",
          "",
          "2026-09-30",
          "",
          "2026-12-09",
          "",
          "2026-12-18",
          "2026-01-02",
        ],
        accessionNumber: [
          "0001-26-000001",
          "0001-26-000002",
          "0001-26-000003",
          "0001-26-000004",
          "0001-26-000005",
          "0001-26-000006",
          "0001-26-000007",
          "0001-26-000008",
        ],
        primaryDocument: ["a8k.htm", "f4.xml", "a10q.htm", "s8.htm", "a6k.htm", "g13.htm", "a8ka.htm", "old.htm"],
        primaryDocDescription: ["8-K", "4", "10-Q", "S-8", "Press Release", "SC 13G", "8-K/A", "8-K"],
        items: [["2.02", "9.01"], [], [], [], [], [], "5.02", ["8.01"]],
      },
    },
  };

  it("filtra formularios seguidos, respeta sinceISO, ordena descendente y arma URL oficial", () => {
    const filings = parseSecFilings(sampleJson, 320193, "2026-09-01");
    expect(filings.map((f) => f.form)).toEqual(["8-K/A", "8-K", "6-K", "SC 13G", "10-Q"]);
    expect(filings[0]).toMatchObject({
      summary: "Cambio de directores o ejecutivos (enmienda)",
      items: ["5.02"],
      url: "https://www.sec.gov/Archives/edgar/data/320193/000126000007/a8ka.htm",
    });
    expect(filings[1]).toMatchObject({
      summary: "Resultados y situación financiera",
      reportDate: "2026-12-18",
    });
    expect(filings[2].summary).toBe("Comunicado de emisora extranjera (6-K) · Press Release");
    expect(filings[4].summary).toBe("Balance trimestral (10-Q)");
  });

  it("lanza error si la estructura de submissions cambió o es inválida", () => {
    expect(() => parseSecFilings({}, 320193, "2026-09-01")).toThrow(/presentaciones recientes/);
    expect(() => parseSecFilings({ filings: { recent: { form: "mal" } } }, 320193, "2026-09-01")).toThrow(
      /presentaciones recientes/
    );
  });
});

describe("buildPortfolioCorporateRadar", () => {
  const sampleData: CorporateRadarResponse = {
    todayISO: TODAY,
    readAt: "2026-12-30T15:00:00.000Z",
    requestedIssuers: 3,
    truncatedSymbols: [],
    uncoveredSymbols: [],
    upcoming: [
      {
        id: "bal-ypf",
        kind: "balance",
        date: "2027-03-11",
        closeISO: "2026-12-31",
        issuerName: "YPF",
        symbols: ["YPFD", "YMCIO"],
        source: "CNV",
        isLate: false,
        isEstimated: false,
        detail: "Cierre 31/12/2026 · plazo RG CNV 1115/2026",
        url: "https://www.cnv.gov.ar/SitioWeb/Empresas/Empresa/30546689979",
      },
      {
        id: "bal-late",
        kind: "balance",
        date: "2026-11-12",
        closeISO: "2026-09-30",
        issuerName: "Emisora Demorada",
        symbols: ["AAPL"],
        source: "SEC",
        isLate: true,
        isEstimated: true,
        detail: "Cierre 30/09/2026 · 10-Q estimado",
        url: "https://www.sec.gov/edgar/browse/?CIK=0000320193",
      },
    ],
    cnv: [
      {
        cuit: "30546689979",
        issuerName: "YPF",
        symbols: ["YPFD", "YMCIO"],
        sinceISO: "2025-12-01",
        readAt: "2026-12-30T15:00:00.000Z",
        isStored: false,
        url: "https://www.cnv.gov.ar",
        events: [
          {
            id: "1",
            kind: "fact",
            date: "2026-12-20",
            time: "17:05",
            title: "Emisión de obligaciones negociables",
            category: "Sobre sus títulos",
            url: "https://aif2.cnv.gov.ar/presentations/publicview/1",
          },
          {
            id: "2",
            kind: "meeting",
            date: "2026-10-15",
            time: "12:00",
            title: "Convocatoria a asamblea",
            category: null,
            url: "https://aif2.cnv.gov.ar/presentations/publicview/2",
          },
        ],
      },
    ],
    sec: [
      {
        cik: 320193,
        issuerName: "Apple",
        underlying: "AAPL",
        symbols: ["AAPL"],
        readAt: "2026-12-30T15:00:00.000Z",
        isStored: false,
        url: "https://www.sec.gov/edgar/browse/?CIK=0000320193",
        filings: [
          {
            accession: "0001-26-000010",
            form: "8-K",
            filedDate: "2026-12-10",
            reportDate: "2026-12-08",
            items: ["2.02"],
            summary: "Resultados y situación financiera",
            url: "https://www.sec.gov/Archives/edgar/data/320193/1/a.htm",
          },
        ],
      },
    ],
    insiders: {
      generatedAt: "2026-12-30T12:00:00Z",
      windowStart: "2026-06-01",
      windowEnd: "2026-12-30",
      isStored: false,
      symbolsByCode: { YPF: ["YPFD", "YMCIO"] },
      trades: [
        {
          id: "ins-1",
          ticker: "YPF",
          company: "YPF S.A.",
          personId: "123",
          person: "Director Test",
          roles: ["Director"],
          side: "COMPRA",
          tradeDate: "2026-12-18",
          filingDate: "2026-12-19",
          securityKind: "ADR",
          securityTitle: "ADR",
          shares: 100,
          price: 90_000,
          priceCurrency: "USD",
          valueUsd: null,
          isSuspect: true,
          isAmended: false,
          isPlanned: false,
          secUrl: "https://www.sec.gov/Archives/edgar/data/1/form4.xml",
        },
      ],
    },
    sources: {
      cnv: { status: "ok", failed: [] },
      sec: { status: "ok", failed: [] },
      insiders: { status: "ok", failed: [] },
    },
  };

  it("suma pesos de acción y ON del mismo emisor, ordena vencidos primero y preserva isSuspect", () => {
    const holdings = [
      holding("stock", "YPFD", 120, 12),
      holding("on", "YMCIO", 80, 8),
      holding("cedear", "AAPL", 100, 10),
    ];

    const result90 = buildPortfolioCorporateRadar({
      holdings,
      data: sampleData,
      todayISO: TODAY,
      lookbackDays: 90,
    });

    expect(result90.hasCorporateHoldings).toBe(true);
    expect(result90.upcoming[0]).toMatchObject({ id: "bal-late", isLate: true });
    expect(result90.upcoming[0].daysUntil).toBeLessThan(0);
    expect(result90.upcoming[1]).toMatchObject({
      id: "bal-ypf",
      symbols: ["YPFD", "YMCIO"],
      weightPct: 20,
    });
    expect(result90.nextUpcoming?.id).toBe("bal-ypf");
    expect(result90.counts).toMatchObject({
      upcoming: 2,
      upcomingBalances: 2,
      lateBalances: 1,
      cnv: 2,
      sec: 1,
      insiders: 1,
      insidersBuys: 1,
      insidersSells: 0,
    });
    const insider = result90.feed.find((f) => f.channel === "insiders");
    expect(insider && insider.channel === "insiders" ? insider : null).toMatchObject({
      isSuspect: true,
      valueUsd: null,
      weightPct: 20,
      symbols: ["YPFD", "YMCIO"],
    });

    const result30 = buildPortfolioCorporateRadar({
      holdings,
      data: sampleData,
      todayISO: TODAY,
      lookbackDays: 30,
    });
    expect(result30.counts.cnv).toBe(1);
    expect(result30.coveredWeightPct).toBe(30);
  });

  it("no inventa 0% cuando falta el precio de las tenencias y ignora carteras sin activos corporativos", () => {
    const unpriced = [
      holding("stock", "YPFD", 0, 0),
      holding("on", "YMCIO", 0, 0),
    ];
    const r = buildPortfolioCorporateRadar({
      holdings: unpriced,
      data: sampleData,
      todayISO: TODAY,
      lookbackDays: 90,
    });
    expect(r.upcoming.find((u) => u.id === "bal-ypf")?.weightPct).toBeNull();
    expect(r.coveredWeightPct).toBeNull();

    const sovereignOnly = buildPortfolioCorporateRadar({
      holdings: [holding("bond", "AL30", 100, 100)],
      data: sampleData,
      todayISO: TODAY,
      lookbackDays: 90,
    });
    expect(sovereignOnly.hasCorporateHoldings).toBe(false);
    expect(sovereignOnly.upcoming).toEqual([]);
    expect(sovereignOnly.feed).toEqual([]);
  });
});
