import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remFile from "@/data/rem_defaults.json";
import { createBondShocker, NO_SHOCK, repriceYieldDeltaPct, type ShockContext } from "@/engine/bondShocks";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import { createGlobalFromRem, diffCalendarDays, valuateBond, valuateCatalog } from "@/engine/dcfEngine";
import {
  buildBondImpact,
  buildPortfolioImpact,
  defaultInputs,
  rankBonds,
  toShock,
  typicalMoves,
  type BondImpactRow,
  type ShockInputs,
} from "@/engine/macro/bondImpact";
import { factorEffect, outsideRatesPct } from "@/engine/portfolio/dataMovers";
import type { BetaReading } from "@/engine/portfolio/risk";
import { sovereignBasketMove, type StressBetas } from "@/engine/portfolio/stress";
import type { BookHolding, HoldingClass, PortfolioBook } from "@/types/portfolio";
import type { BondCatalogItem, MarketQuote, RemDefaults } from "@/types/turbonos";
import close from "./fixtures/close_2026-12-18.json";
import { loadMacroSeries } from "./helpers/macroFixture";

/** Los cierres del 18/12/2026 que ya se contrastan con 1816, más TY30P para el bono con put. */
const catalog = (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds;
const rem = remFile as unknown as RemDefaults;
const DATE = close.date;
const NEXT_IPC = "2026-12";
type Table = Record<string, [number, number]>;
const tables = close as unknown as Record<"fixed" | "cer" | "tamar" | "dl" | "usd", Table>;
const quotes: Record<string, MarketQuote> = {};
const add = (ticker: string, p: number) => {
  quotes[ticker] = { ticker, bid: p, ask: p, last: p, mid: p, volume: 1e8, pctChange: 0 } as MarketQuote;
};
for (const k of ["fixed", "cer", "tamar", "dl"] as const) for (const [tk, [p]] of Object.entries(tables[k])) add(tk, p);
for (const [tk, [p]] of Object.entries(tables.usd)) {
  const mep = catalog.find((b) => b.ticker === tk)?.tickerMEP;
  if (mep) add(mep, p);
}
add("TY30P", 118);

const scenario = { ...createGlobalFromRem(rem), discountCurveMode: "market_curve" as const };
const curve = buildDiscountTermStructure({ catalog, quotes, rem, scenario, valuationDateISO: DATE, usdPriceBasis: "mep" });
const valuations = valuateCatalog({
  catalog, rem, globalScenario: scenario, overridesByTicker: {}, quotes, priceMode: "mid",
  valuationDateISO: DATE, usdPriceBasis: "mep", discountCurve: curve,
});
const byTicker = Object.fromEntries(valuations.map((v) => [v.bond.ticker, v]));
const ctx: ShockContext = { rem, globalScenario: scenario, valuationDateISO: DATE };

const INPUTS: ShockInputs = { ipcPp: 0.2, ipcMonths: 1, fxPct: 1.5, arsRateBps: 125, countryRiskBps: 75 };
const impactOf = (inputs: ShockInputs, currency: "ARS" | "USD" = "ARS") =>
  buildBondImpact({ valuations, shock: toShock(inputs, NEXT_IPC), ctx, currency });
const rowsOf = (inputs: ShockInputs, currency: "ARS" | "USD" = "ARS"): Record<string, BondImpactRow> =>
  Object.fromEntries(impactOf(inputs, currency).flatMap((f) => f.rows).map((r) => [r.ticker, r]));
const rows = rowsOf(INPUTS);

describe("inflación", () => {
  it("el IPC de diciembre entra completo en el CER desde TZXM7, y en X29E7 no entra", () => {
    const december = rem.monthly.find((m) => m.month === NEXT_IPC)!.inflationMonthlyPct;
    const full = ((1 + (december + 0.2) / 100) / (1 + december / 100) - 1) * 100;
    expect(full).toBeCloseTo(0.196, 3);
    for (const tk of ["TZXM7", "TZX27", "TZXD8", "TX31"]) expect(rows[tk].byFactor.ipc, tk).toBeCloseTo(full, 6);
    expect(rows.X29E7.byFactor.ipc).toBe(0);
    expect(rows.X29E7.lastIpcMonth).toBeNull();
    // TZXM7 paga el 31/3 y toma el CER de diez días hábiles antes: el último IPC que le entra es el de enero.
    expect(rows.TZXM7.lastIpcMonth).toBe("2027-01");
  });

  it("si se repite, solo suma en los bonos que llegan a tomar esos meses", () => {
    const long = rowsOf({ ...INPUTS, ipcMonths: 6 });
    // TZXM7 toma diciembre y casi todo enero; TZXD8 llega a tomar los seis.
    expect(long.TZXM7.byFactor.ipc / rows.TZXM7.byFactor.ipc).toBeGreaterThan(1.8);
    expect(long.TZXM7.byFactor.ipc / rows.TZXM7.byFactor.ipc).toBeLessThan(2.01);
    expect(long.TZXD8.byFactor.ipc / rows.TZXD8.byFactor.ipc).toBeCloseTo(6, 1);
  });

  it("da lo mismo que volver a valuar el bono con la inflación nueva y la curva quieta", () => {
    const shocked = {
      ...scenario,
      monthly: scenario.monthly.map((m) => (m.month === NEXT_IPC ? { ...m, inflationMonthlyPct: m.inflationMonthlyPct + 0.2 } : m)),
    };
    const pv = (ticker: string, globalScenario: typeof scenario) =>
      valuateBond({
        bond: byTicker[ticker].bond, rem, globalScenario, quote: null, priceMode: "mid",
        valuationDateISO: DATE, discountCurve: curve,
      }).presentValue;
    for (const tk of ["TZXM7", "TZXO7", "TZXD8", "TX28", "DICP", "PARP", "TXMJ8", "TXMD9"]) {
      expect(rows[tk].byFactor.ipc, tk).toBeCloseTo((pv(tk, shocked) / pv(tk, scenario) - 1) * 100, 2);
    }
  });

  it("no mueve a la tasa fija, a los TAMAR ni a los bonos en dólares", () => {
    for (const tk of ["T30J7", "TMG28", "TZV27", "GD35", "BPOA7"]) expect(rows[tk].byFactor.ipc, tk).toBe(0);
  });
});

describe("tasas", () => {
  it("+50 pb en GD35 coincide con descontar de nuevo cada pago", () => {
    const v = byTicker.GD35;
    const y = v.impliedTEA! / 100;
    const pv = (rate: number) =>
      v.projectedFlows.reduce((sum, f) => sum + f.nominalAmount / (1 + rate) ** (diffCalendarDays(v.settlementDate, f.paymentDate!) / 365), 0);
    expect(pv(y) / v.marketPrice!).toBeCloseTo(1, 5);
    const move = rowsOf({ ...INPUTS, countryRiskBps: 50 }).GD35.byFactor.riesgo;
    expect(move).toBeCloseTo((pv(y + 0.005) / pv(y) - 1) * 100, 4);
    // 20.000 nominales: la planilla de control del plan daba una pérdida de unos US$ 340.
    expect((move / 100) * 200 * v.marketPrice!).toBeLessThan(-300);
    expect((move / 100) * 200 * v.marketPrice!).toBeGreaterThan(-380);
  });

  it("la suba de la tasa en pesos descuenta más cada pago fijo, CER y dólar linked", () => {
    for (const tk of ["T30J7", "TZXD7", "TZV28"]) {
      const v = byTicker[tk];
      const y = v.impliedTEA! / 100;
      const [flow] = v.projectedFlows;
      expect(v.projectedFlows, tk).toHaveLength(1);
      const expected = (((1 + y) / (1 + y + 0.0125)) ** (flow.daysFromSettlement / 365) - 1) * 100;
      expect(rows[tk].byFactor.tasa, tk).toBeCloseTo(expected, 4);
    }
  });

  it("un TAMAR casi no se mueve: el pago sube con la tasa", () => {
    for (const tk of ["TMF27", "M30A7", "TMG27", "TMG28"]) {
      const { tasa } = rows[tk].byFactor;
      expect(Math.abs(tasa), tk).toBeLessThan((byTicker[tk].modifiedDuration ?? 0) * 1.25 * 0.35);
    }
  });

  it("el bono con put cae menos de lo que diría su plazo a vencimiento", () => {
    const v = byTicker.TY30P;
    expect(rows.TY30P.byFactor.tasa).toBeLessThan(0);
    expect(rows.TY30P.byFactor.tasa).toBeGreaterThan(-(v.modifiedDuration ?? 0) * 1.25);
    // La duration que se muestra es la del put, así que explica la caída que tiene al lado.
    expect(rows.TY30P.putDate).toMatch(/^2027-05/);
    expect(rows.TY30P.byFactor.tasa / (-(rows.TY30P.modifiedDuration ?? 0) * 1.25)).toBeCloseTo(1, 1);
  });

  it("es la misma cuenta que el estrés de Cartera", () => {
    const move = createBondShocker({ ...NO_SHOCK, arsRateBps: 500 }, ctx);
    for (const tk of ["T30J7", "S31G7", "TY30P"]) expect(move(byTicker[tk])).toBe(repriceYieldDeltaPct(byTicker[tk], 500));
    const risk = createBondShocker({ ...NO_SHOCK, countryRiskBps: 300 }, ctx);
    expect(risk(byTicker.GD41)).toBe(repriceYieldDeltaPct(byTicker.GD41, 300));
  });
});

describe("dólar", () => {
  it("en pesos suben los atados al dólar; en dólares caen los demás", () => {
    const usd = rowsOf(INPUTS, "USD");
    for (const tk of ["TZV27", "GD30", "BPOA7"]) {
      expect(rows[tk].byFactor.dolar, tk).toBeCloseTo(1.5, 6);
      expect(usd[tk].byFactor.dolar, tk).toBeCloseTo(0, 6);
    }
    for (const tk of ["T30J7", "TZXD7", "TMG28"]) {
      expect(rows[tk].byFactor.dolar, tk).toBeCloseTo(0, 6);
      expect(usd[tk].byFactor.dolar, tk).toBeCloseTo((1 / 1.015 - 1) * 100, 6);
    }
    // El dual acompaña solo en parte: vale el máximo entre el dólar y la TAMAR.
    expect(rows.TMVE8.byFactor.dolar).toBeGreaterThan(0);
    expect(rows.TMVE8.byFactor.dolar).toBeLessThan(1.5);
  });
});

describe("todo junto", () => {
  it("se compone, no se suma", () => {
    const { byFactor, total } = rows.GD35;
    expect(total).toBeCloseTo(((1 + byFactor.dolar / 100) * (1 + byFactor.riesgo / 100) - 1) * 100, 6);
    const cer = rows.TZXD8;
    expect(cer.total).toBeCloseTo(((1 + cer.byFactor.ipc / 100) * (1 + cer.byFactor.tasa / 100) - 1) * 100, 6);
  });

  it("sin movimientos, nadie gana ni pierde", () => {
    const still = rowsOf({ ipcPp: 0, ipcMonths: 1, fxPct: 0, arsRateBps: 0, countryRiskBps: 0 });
    expect(Object.values(still).every((r) => Math.abs(r.total) < 1e-9)).toBe(true);
    expect(rankBonds(impactOf({ ipcPp: 0, ipcMonths: 1, fxPct: 0, arsRateBps: 0, countryRiskBps: 0 }), 5)).toEqual({ winners: [], losers: [] });
  });

  it("agrupa todos los bonos con precio, por vencimiento", () => {
    const families = impactOf(INPUTS);
    expect(families.map((f) => f.id)).toEqual(["fija", "cer", "tamar", "dual-cer", "dual-dl", "dl", "globales", "bonares", "bopreal"]);
    expect(families.flatMap((f) => f.rows)).toHaveLength(valuations.filter((v) => v.marketPrice !== null).length);
    for (const f of families) {
      const dates = f.rows.map((r) => r.putDate ?? r.maturityDate);
      expect(dates, f.id).toEqual([...dates].sort());
      expect(f.total).toBeCloseTo(f.rows.reduce((s, r) => s + r.total, 0) / f.rows.length, 9);
    }
    const { winners, losers } = rankBonds(families, 5);
    expect(winners[0].total).toBe(Math.max(...families.flatMap((f) => f.rows.map((r) => r.total))));
    expect(losers[0].total).toBe(Math.min(...families.flatMap((f) => f.rows.map((r) => r.total))));
  });
});

describe("movimiento típico", () => {
  it("sale del último año de cada serie", () => {
    const typical = typicalMoves(loadMacroSeries());
    expect(typical.ipc).toBeCloseTo(0.23, 2);
    expect(typical.dolar).toBeCloseTo(1.45, 1);
    expect(typical.tasa).toBeGreaterThan(90);
    expect(typical.tasa).toBeLessThan(140);
    expect(typical.riesgo).toBeGreaterThan(45);
    expect(typical.riesgo).toBeLessThan(90);
    const inputs = defaultInputs(typical);
    expect(inputs).toMatchObject({ ipcPp: 0.2, ipcMonths: 1, fxPct: 1.5 });
    expect(inputs.arsRateBps % 25).toBe(0);
  });

  it("sin la serie abre con un número redondo y lo dice con null", () => {
    const empty = Object.fromEntries(Object.keys(loadMacroSeries()).map((id) => [id, []])) as unknown as ReturnType<typeof loadMacroSeries>;
    const typical = typicalMoves(empty);
    expect(typical).toEqual({ ipc: null, dolar: null, tasa: null, riesgo: null });
    expect(defaultInputs(typical)).toEqual({ ipcPp: 0.2, ipcMonths: 1, fxPct: 1, arsRateBps: 100, countryRiskBps: 50 });
  });
});

describe("cartera", () => {
  const MEP = 1500;
  const NO_BETAS: StressBetas = { basketVsDollar: null, stockVsSovereigns: {}, stockVsBasket: {}, cedearVsSpx: {} };
  const holding = (holdingClass: HoldingClass, symbol: string, valueArs: number, extra: Partial<BookHolding> = {}) =>
    ({ key: `${holdingClass}:${symbol}`, holdingClass, symbol, name: symbol, currency: "ARS", quantity: 1, valueArs, ...extra }) as BookHolding;
  const measure = (holdings: BookHolding[], extra: Partial<Parameters<typeof buildPortfolioImpact>[0]> = {}, mep: number | null = MEP) =>
    buildPortfolioImpact({
      book: { holdings, fx: { mep, ccl: mep, official: mep }, ownedArs: holdings.reduce((s, h) => s + h.valueArs, 0) } as PortfolioBook,
      valuations,
      betas: NO_BETAS,
      shock: toShock(INPUTS, NEXT_IPC),
      ctx,
      currency: "ARS",
      ...extra,
    });
  const reading = (beta: number) => ({ beta }) as BetaReading;

  it("pasa los porcentajes a plata y junta las especies de un mismo bono", () => {
    const result = measure([
      holding("bond", "T30J7", 1_000_000),
      holding("bond", "GD35", 2_000_000, { key: "bond:GD35:ars" }),
      holding("bond", "GD35", 1_000_000, { key: "bond:GD35:mep" }),
    ])!;
    expect(result.value).toBe(4_000_000);
    expect(result.holdings.map((h) => h.symbol)).toEqual(["GD35", "T30J7"]);
    expect(result.holdings[0].total).toBeCloseTo(3_000_000 * (rows.GD35.total / 100), 4);
    expect(result.total).toBeCloseTo(result.holdings.reduce((s, h) => s + h.total, 0), 6);
    expect(result.byFactor.tasa).toBeCloseTo(1_000_000 * (rows.T30J7.byFactor.tasa / 100), 4);
  });

  it("en dólares da lo mismo que la tabla de bonos", () => {
    const inUsd = rowsOf(INPUTS, "USD");
    const result = measure([holding("bond", "T30J7", 1_500_000)], { currency: "USD" })!;
    expect(result.value).toBeCloseTo(1000, 9);
    expect(result.total).toBeCloseTo(1000 * (inUsd.T30J7.total / 100), 6);
    expect(result.byFactor.dolar).toBeCloseTo(1000 * (inUsd.T30J7.byFactor.dolar / 100), 6);
  });

  it("mide también acciones, CEDEARs, fondos y efectivo", () => {
    const betas = { ...NO_BETAS, basketVsDollar: reading(0.5), stockVsSovereigns: { "stock:GGAL": reading(2) } };
    const result = measure(
      [
        holding("stock", "GGAL", 1000),
        holding("cedear", "AAPL", 1000),
        holding("fci", "Fondo", 1000),
        holding("cash", "Pesos", 1000),
        holding("cash", "Dólares", 1000, { currency: "USD" }),
      ],
      { betas }
    )!;
    const by = Object.fromEntries(result.holdings.map((h) => [h.symbol, h]));
    const sovereigns = sovereignBasketMove(valuations, INPUTS.countryRiskBps)!;
    expect(sovereigns).toBeLessThan(0);
    expect(by.GGAL.byFactor.dolar).toBeCloseTo(1000 * 0.5 * 0.015, 9);
    expect(by.GGAL.byFactor.riesgo).toBeCloseTo(1000 * 2 * sovereigns, 9);
    expect(by.GGAL.total).toBeCloseTo(1000 * ((1 + 0.5 * 0.015) * (1 + 2 * sovereigns) - 1), 9);
    expect(by.GGAL.byFactor.ipc).toBe(0);
    expect(by.GGAL.byFactor.tasa).toBe(0);
    for (const symbol of ["AAPL", "Dólares"]) expect(by[symbol].total, symbol).toBeCloseTo(15, 9);
    for (const symbol of ["Fondo", "Pesos"]) expect(by[symbol].total, symbol).toBe(0);
    expect(result.value).toBe(5000);
  });

  it("avisa cuando supone una beta de 1", () => {
    expect(measure([holding("stock", "GGAL", 1000)])!.holdings[0].assumedBeta).toBe(true);
    const betas = { ...NO_BETAS, basketVsDollar: reading(1), stockVsSovereigns: { "stock:GGAL": reading(1) } };
    expect(measure([holding("stock", "GGAL", 1000)], { betas })!.holdings[0].assumedBeta).toBe(false);
  });

  it("separa lo que no se puede medir y no inventa una cartera vacía", () => {
    expect(measure([])).toBeNull();
    const result = measure([holding("bond", "T30J7", 1000), holding("bond", "NOEXISTE", 500), holding("stock", "GGAL", 0)])!;
    expect(result.unmeasured).toEqual(["GGAL", "NOEXISTE"]);
    expect(result.value).toBe(1000);
    // Con los precios caídos quedan todas sin medir: la pantalla lo dice, no muestra un resultado de cero.
    const down = measure([holding("bond", "T30J7", 0), holding("stock", "GGAL", 0)])!;
    expect(down.holdings).toEqual([]);
    expect(down.unmeasured).toEqual(["T30J7", "GGAL"]);
  });

  it("deja la caja en negativo afuera y dice cuánto es", () => {
    const list = [holding("bond", "T30J7", 1000), holding("cash", "Pesos", -1500)];
    expect(measure(list)).toMatchObject({ value: 1000, negativeCash: -1500 });
    expect(measure(list, { currency: "USD" })).toMatchObject({ negativeCash: -1 });
  });

  it("sin MEP no mide en dólares, y en pesos sí", () => {
    const list = [holding("bond", "T30J7", 1000)];
    expect(measure(list, { currency: "USD" }, null)).toMatchObject({ holdings: [], missingMep: true });
    expect(measure(list, {}, null)).toMatchObject({ value: 1000, missingMep: false });
  });

  it("dice cuánto hace un solo dato y qué tenencias lo explican", () => {
    const impact = measure([holding("bond", "T30J7", 1_000_000), holding("bond", "TX31", 500_000), holding("bond", "TZXD8", 1_500_000), holding("stock", "GGAL", 1_000_000)])!;
    const ipc = factorEffect(impact, "ipc")!;
    expect(ipc.drivers).toEqual(["TZXD8", "TX31"]);
    expect(ipc.value).toBeCloseTo((1_500_000 * rows.TZXD8.byFactor.ipc + 500_000 * rows.TX31.byFactor.ipc) / 100, 4);
    expect(ipc.pct).toBeCloseTo((ipc.value / 4_000_000) * 100, 9);
    // El riesgo país solo toca a la acción: los bonos en pesos quedan quietos.
    expect(factorEffect(impact, "riesgo")!.drivers).toEqual(["GGAL"]);
    expect(outsideRatesPct(impact)).toBeCloseTo(25, 9);
  });

  it("si un dato no toca nada da cero sin nombrar a nadie, y sin precios no da un cero", () => {
    expect(factorEffect(measure([holding("bond", "T30J7", 1000)]), "ipc")).toEqual({ value: 0, pct: 0, drivers: [] });
    expect(factorEffect(measure([holding("bond", "T30J7", 0)]), "ipc")).toBeNull();
    expect(factorEffect(null, "ipc")).toBeNull();
  });
});
