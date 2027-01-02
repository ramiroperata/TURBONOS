import { describe, expect, it } from "vitest";
import {
  allocationBars,
  concentration,
  crossTable,
  holdingTags,
  maturityBucket,
  NO_MATURITY,
  tagHoldings,
  UNCLASSIFIED,
  type AllocationReference,
} from "@/engine/portfolio/allocation";
import { availability, exitRows, exitSummary } from "@/engine/portfolio/liquidity";
import assetInfoData from "@/data/portfolio/asset_info.json";
import bondsData from "@/data/bonds_catalog.json";
import corporateData from "@/data/corporate_bonds_catalog.json";
import { assetInfo, corporateInfo, provincialInfo } from "@/lib/portfolio/assetInfo";
import { groupOf } from "@/lib/portfolio/ownership";
import type { BookHolding, HoldingClass } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";

const MEP = 1000;

function holding(holdingClass: HoldingClass, symbol: string, valueArs: number, extra: Partial<BookHolding> = {}): BookHolding {
  return {
    key: `${holdingClass}:${symbol}`,
    holdingClass,
    symbol,
    name: symbol,
    familyLabel: { bond: "Soberanos", on: "ONs", stock: "Acciones", cedear: "CEDEARs", fci: "Fondos", cash: "Efectivo", other: "Otros" }[holdingClass],
    species: null,
    currency: "ARS",
    quantity: 1,
    priceUnit: 1,
    price: valueArs,
    priceSource: "live",
    priceDate: null,
    dayChangePct: null,
    dayPnlArs: null,
    dayPnlUsd: null,
    valueArs,
    valueUsd: valueArs / MEP,
    weightPct: 0,
    avgCost: null,
    costArs: null,
    costUsd: null,
    pnlArs: null,
    pnlArsPct: null,
    pnlUsd: null,
    pnlUsdPct: null,
    firstBuyDate: null,
    modifiedDuration: null,
    dv01Usd: null,
    maturityDate: null,
    yieldPct: null,
    yieldLabel: null,
    tradedArs: null,
    feedKey: null,
    fromTrades: false,
    positionId: null,
    ...extra,
  };
}

const REF: AllocationReference = {
  todayISO: "2026-12-24",
  bonds: new Map((bondsData.bonds as unknown as BondCatalogItem[]).map((b) => [b.ticker, b])),
  assets: assetInfo,
  corporates: corporateInfo,
  provincials: provincialInfo,
  moneyMarketFunds: new Set(["Ahorro"]),
};

const HOLDINGS = [
  holding("bond", "AL30", 200, { maturityDate: "2030-07-09" }),
  holding("bond", "GD35", 100, { maturityDate: "2035-07-09" }),
  holding("bond", "S29E7", 100, { familyLabel: "Tasa fija", maturityDate: "2027-01-29" }),
  holding("bond", "TX28", 50, { familyLabel: "CER", maturityDate: "2028-11-09" }),
  holding("bond", "BPOC7", 50, { familyLabel: "BOPREAL", maturityDate: "2027-10-31" }),
  holding("on", "YMCXO", 100, { maturityDate: "2031-09-11" }),
  holding("stock", "YPFD", 100),
  holding("cedear", "AAPL", 100),
  holding("cedear", "SPY", 100),
  holding("fci", "Ahorro", 40),
  holding("cash", "ARS", 40),
  holding("cash", "USD", 20, { currency: "USD" }),
];
const ROWS = tagHoldings(HOLDINGS, REF);
const weights = (cut: Parameters<typeof allocationBars>[1]) =>
  Object.fromEntries(allocationBars(ROWS, cut).map((b) => [b.label, Number(b.weightPct.toFixed(4))]));

describe("composición de la cartera", () => {
  it("cada corte suma toda la cartera", () => {
    for (const cut of ["clase", "sector", "vencimiento", "credito", "moneda", "dolar", "emisor"] as const) {
      const bars = allocationBars(ROWS, cut);
      expect(bars.reduce((s, b) => s + b.valueArs, 0)).toBe(1000);
      expect(bars.reduce((s, b) => s + b.weightPct, 0)).toBeCloseTo(100, 9);
    }
  });

  it("riesgo de crédito por emisor y legislación", () => {
    expect(weights("credito")).toEqual({
      "Tesoro en dólares, ley argentina": 20,
      "Exterior (CEDEARs)": 20,
      "Tesoro en pesos": 15,
      "Tesoro en dólares, ley Nueva York": 10,
      "Empresas argentinas (ONs)": 10,
      "Acciones argentinas": 10,
      Efectivo: 6,
      "BCRA (BOPREAL)": 5,
      Fondos: 4,
    });
  });

  it("moneda del riesgo: los CEDEARs y el efectivo en dólares van con los bonos en dólares", () => {
    expect(weights("moneda")).toEqual({
      Dólares: 67,
      "Pesos a tasa fija": 10,
      "Acciones argentinas": 10,
      "Pesos en efectivo y mercado de dinero": 8,
      "Ajustado por inflación": 5,
    });
  });

  it("la ON y la acción de YPF caen en el mismo sector y el mismo emisor", () => {
    expect(weights("sector")).toMatchObject({ Energía: 20, Tecnología: 10, "ETF: amplio": 10, "Tesoro Nacional": 45, BCRA: 5 });
    expect(weights("emisor")).toMatchObject({ YPF: 20, "Tesoro Nacional": 45 });
  });

  it("los vencimientos van por plazo, no por tamaño", () => {
    expect(allocationBars(ROWS, "vencimiento").map((b) => [b.label, b.valueArs])).toEqual([
      ["Hasta 3 meses", 100],
      ["3 a 12 meses", 50],
      ["1 a 2 años", 50],
      ["2 a 5 años", 300],
      ["5 a 10 años", 100],
      [NO_MATURITY, 400],
    ]);
  });

  it("el límite de cada tramo entra en el tramo", () => {
    expect(maturityBucket("2027-03-24", "2026-12-24")).toBe("Hasta 3 meses");
    expect(maturityBucket("2027-03-25", "2026-12-24")).toBe("3 a 12 meses");
    expect(maturityBucket("2036-12-25", "2026-12-24")).toBe("Más de 10 años");
  });

  it("un papel desconocido queda sin clasificar y al final; uno sin precio no pesa", () => {
    const rows = tagHoldings([holding("stock", "ZZZZ", 900), holding("stock", "GGAL", 100), holding("stock", "BMA", 0, { price: null })], REF);
    expect(allocationBars(rows, "sector").map((b) => [b.label, b.weightPct])).toEqual([
      ["Bancos y finanzas", 10],
      [UNCLASSIFIED, 90],
    ]);
  });

  it("suma la ON y las acciones de un mismo grupo, y deja afuera lo que solo comparte el control", () => {
    const rows = tagHoldings(
      [holding("on", "YMCXO", 100), holding("stock", "METR", 60), holding("stock", "BMA", 120), holding("stock", "PAMP", 30), holding("stock", "TGSU2", 40)],
      { ...REF, groups: groupOf }
    );
    const bars = allocationBars(rows, "grupo");
    expect(bars.map((b) => [b.label, b.valueArs])).toEqual([
      ["Grupo YPF", 160],
      ["Banco Macro", 120],
      ["Transportadora de Gas del Sur", 40],
      ["Pampa Energía", 30],
    ]);
    const read = concentration(rows);
    expect(read.topIssuer?.label).toBe("Banco Macro");
    expect(read.topGroup).toMatchObject({ label: "Grupo YPF", valueArs: 160 });
  });

  it("un bono provincial importado como otro activo va a su provincia", () => {
    expect(holdingTags(holding("other", "BA37D", 10), REF)).toEqual({
      clase: "Provinciales",
      sector: "Provincias",
      vencimiento: "Más de 10 años",
      credito: "Provincias",
      moneda: "Dólares",
      dolar: "En dólares, sin dato de cuál",
      emisor: "Provincia de Buenos Aires",
      grupo: "Provincia de Buenos Aires",
    });
    expect(holdingTags(holding("other", "PBA28", 10), REF).moneda).toBe("Pesos a tasa variable");
  });

  it("un fondo en pesos que no es de mercado de dinero no se reparte", () => {
    expect(holdingTags(holding("fci", "Renta mixta", 10), REF).moneda).toBe("Fondos, sin dato de qué tienen");
  });

  it("concentración: cuatro posiciones iguales equivalen a cuatro, y el efectivo no cuenta", () => {
    const equal = ["AL30", "GD35", "AE38", "GD41"].map((s) => holding("bond", s, 100));
    const c = concentration(tagHoldings([...equal, holding("cash", "ARS", 600)], REF));
    expect(c.effectivePositions).toBeCloseTo(4, 9);
    expect(c.topIssuer).toEqual({ label: "Tesoro Nacional", valueArs: 400, weightPct: 40 });
    expect(c.topWeightPct).toBeCloseTo(40, 9);
  });

  it("concentración: junta las especies de un bono y deja afuera a los ETF como emisor", () => {
    const c = concentration(
      tagHoldings([holding("bond", "AL30", 30, { key: "a" }), holding("bond", "AL30", 30, { key: "b" }), holding("cedear", "SPY", 140)], REF)
    );
    expect(c.positions).toBe(2);
    expect(c.top.map((t) => [t.label, t.valueArs])).toEqual([["SPY", 140], ["AL30", 60]]);
    expect(c.topIssuer?.label).toBe("Tesoro Nacional");
    // 200² / (140² + 60²) = 40.000 / 23.200
    expect(c.effectivePositions).toBeCloseTo(1.7241, 4);
  });

  it("el cruce suma por fila y por columna", () => {
    const table = crossTable(ROWS, "sector", "moneda");
    const energy = table.rows.find((r) => r.label === "Energía")!;
    expect(energy.cells[table.columns.indexOf("Dólares")]).toBeCloseTo(10, 9);
    expect(energy.cells[table.columns.indexOf("Acciones argentinas")]).toBeCloseTo(10, 9);
    expect(energy.cells[table.columns.indexOf("Pesos a tasa fija")]).toBeNull();
    for (const r of table.rows) expect(r.cells.reduce<number>((s, c) => s + (c ?? 0), 0)).toBeCloseTo(r.totalPct, 9);
    table.columns.forEach((_, i) => expect(table.rows.reduce((s, r) => s + (r.cells[i] ?? 0), 0)).toBeCloseTo(table.columnTotals[i], 9));
  });
});

describe("liquidez", () => {
  it("separa lo de hoy, lo de 24 hs, los fondos y lo que no tiene mercado", () => {
    const buckets = availability(
      [
        holding("cash", "ARS", 100),
        holding("fci", "Ahorro", 100),
        holding("fci", "Renta mixta", 50),
        holding("bond", "AL30", 700),
        holding("other", "XX", 50, { priceSource: "file" }),
      ],
      "2026-12-28",
      new Set(["Ahorro"])
    );
    expect(buckets.map((b) => [b.id, b.weightPct])).toEqual([["today", 20], ["nextDay", 70], ["fund", 5], ["none", 5]]);
  });

  it("sin la lista de fondos de mercado de dinero, no los da por disponibles", () => {
    expect(availability([holding("fci", "Ahorro", 100)], "2026-12-28").map((b) => b.id)).toEqual(["fund"]);
  });

  it("una caución está a 24 hs solo si vence hasta el próximo día hábil; un cobro pendiente, igual", () => {
    const caucion = (availableISO: string, cashKind: "caucion" | "receivable" = "caucion") => holding("cash", "Caución en pesos", 100, { cashKind, availableISO });
    const bucketOf = (h: BookHolding) => availability([h], "2026-12-28")[0].id;
    expect(bucketOf(caucion("2026-12-28"))).toBe("nextDay");
    expect(bucketOf(caucion("2027-01-21"))).toBe("dated");
    expect(bucketOf(caucion("2027-01-11", "receivable"))).toBe("dated");
  });

  it("ruedas para vender: valor sobre el 20% de lo operado, con las especies juntas", () => {
    const rows = exitRows(
      [
        holding("bond", "AL30", 60, { key: "a", tradedArs: 1000 }),
        holding("bond", "AL30", 40, { key: "b", tradedArs: 1000 }),
        holding("on", "YMCXO", 300, { tradedArs: 500 }),
        holding("stock", "POLL", 50),
        holding("cash", "ARS", 10),
      ],
      20
    );
    // AL30: 100 / (1000 × 20%) = 0,5. YMCXO: 300 / (500 × 20%) = 3. POLL: sin volumen, sin número.
    expect(rows.map((r) => [r.symbol, r.sessions])).toEqual([["POLL", null], ["YMCXO", 3], ["AL30", 0.5]]);
    const summary = exitSummary(rows);
    // En una rueda salen los 100 de AL30 y 100 de los 300 de YMCXO, sobre 400.
    expect(summary.inOneSessionPct).toBeCloseTo(50, 9);
    expect(summary.longest?.symbol).toBe("YMCXO");
    expect(summary.withoutVolume).toEqual(["POLL"]);
  });

  it("sin volumen en nada no inventa un porcentaje", () => {
    expect(exitSummary(exitRows([holding("stock", "POLL", 50)], 20)).inOneSessionPct).toBeNull();
  });

  it("prioriza mediana de 20 ruedas sobre la última rueda y cae a 1r si falta o es 0", () => {
    const rows = exitRows(
      [
        holding("stock", "GGAL", 100, { key: "g", feedKey: "stocks:GGAL", tradedArs: 500 }),
        holding("cedear", "AAPL", 200, { key: "a", feedKey: "cedears:AAPL", tradedArs: 1000 }),
        holding("bond", "AL30", 100, { key: "b", feedKey: "bonds:AL30D", tradedArs: 2000 }),
      ],
      20,
      {
        "stocks:GGAL": { medianArs: 2500, sessions: 20, traded: 19 },
        "cedears:AAPL": { medianArs: 0, sessions: 20, traded: 0 },
      }
    );
    const bySym = Object.fromEntries(rows.map((r) => [r.symbol, r]));
    expect(bySym.GGAL).toMatchObject({ tradedArs: 2500, volumeBasis: "20r", volumeSessions: 20, sessions: 0.2 });
    expect(bySym.AAPL).toMatchObject({ tradedArs: 1000, volumeBasis: "1r", volumeSessions: 1, sessions: 1 });
    expect(bySym.AL30).toMatchObject({ tradedArs: 2000, volumeBasis: "1r", volumeSessions: 1, sessions: 0.25 });
  });
});

describe("datos de acciones y CEDEARs", () => {
  const sectors = new Set(
    [...Object.values(assetInfoData.stocks), ...Object.values(assetInfoData.cedears)].flatMap((a) => ("sector" in a && a.sector ? [a.sector] : []))
  );

  it("un ETF no lleva país y una empresa sí", () => {
    for (const [symbol, a] of Object.entries<{ name: string; sector?: string; country?: string }>(assetInfoData.cedears)) {
      expect([symbol, a.country === undefined]).toEqual([symbol, a.sector?.startsWith("ETF") ?? false]);
    }
  });

  it("las ONs usan los mismos nombres de sector que las acciones", () => {
    for (const b of corporateData.bonds) expect(sectors).toContain(corporateInfo(b.ticker)?.sector);
  });

  it("no confunde un ticker con una propiedad del objeto", () => {
    expect(assetInfo("cedear", "constructor")).toBeNull();
  });
});
