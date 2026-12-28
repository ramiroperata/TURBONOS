import { describe, expect, it } from "vitest";
import { buildFuturesCurve } from "@/engine/futures/curve";
import catalogFile from "@/data/bonds_catalog.json";
import outstanding from "@/data/outstanding_usd.json";
import remJson from "@/data/rem_defaults.json";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { buildInflationPath, createBandProjector } from "@/engine/macro/bandProjection";
import { readBaseFactors } from "@/engine/macro/baseFactors";
import { buildDebtCoverage } from "@/engine/macro/debtCoverage";
import { buildDollarization } from "@/engine/macro/dollarization";
import { convertToUsd } from "@/engine/macro/liquidity";
import { buildNominalSurprise } from "@/engine/macro/nominalSurprise";
import { pctChangeSince } from "@/engine/macro/points";
import { readRealFx } from "@/engine/macro/realFx";
import { buildAccumulation, listRetention } from "@/engine/macro/retention";
import { annualVolatilityPct, buildRiskCarry } from "@/engine/macro/riskCarry";
import { splitCountryRisk } from "@/engine/macro/riskSplit";
import { buildSectorDiffusion, listSectors, SECTORS } from "@/engine/macro/sectorDiffusion";
import { buildTermsOfTrade, listCommodities, readTermsOfTrade } from "@/engine/macro/termsOfTrade";
import { buildWideLiquidity, readWideLiquidity } from "@/engine/macro/wideLiquidity";
import { computeMaturitiesAnalytics } from "@/engine/maturityEngine";
import { computeCarryTradeTable } from "@/engine/strategyEngine";
import { STATIC_UST_CURVE } from "@/lib/ustCurve";
import type { MacroPoint } from "@/types/macro";
import type { BondCatalogItem, MarketQuote, RemDefaults, RofexFutureQuote, ScenarioAssumptions, UstCurve } from "@/types/turbonos";
import { loadMacroSeries } from "./helpers/macroFixture";

/** Los valores esperados se calcularon aparte, en Python, con los mismos archivos del 22/12/2026. */
const series = loadMacroSeries();
const CATALOG = (catalogFile as { bonds: BondCatalogItem[] }).bonds;
const REM = remJson as RemDefaults;

describe("tipo de cambio real", () => {
  it("nivel, variación en un año y lugar en diez años", () => {
    const reading = readRealFx(series)!;
    expect(reading.last).toEqual(["2026-12-22", 81.7]);
    expect(reading.yearPct).toBeCloseTo(-13.1, 1);
    expect(reading.percentile).toBe(5.7);
    expect([reading.months.length, reading.months[0][0].slice(0, 7), reading.months.at(-1)![0].slice(0, 7)]).toEqual([120, "2017-01", "2026-12"]);
    const partners = Object.fromEntries(reading.partners.map((p) => [p.label, [p.value, Number(p.yearPct!.toFixed(1))]]));
    expect(partners).toMatchObject({ Brasil: [78.81, -11.6], "Estados Unidos": [94.19, -11.3], "Zona euro": [88.36, -19] });
  });

  it("sin historia hasta hace un año no inventa la variación", () => {
    expect(pctChangeSince([["2026-12-01", 80], ["2026-12-22", 81.7]], "2025-12-22")).toBeNull();
  });
});

describe("cobertura de la dolarización privada", () => {
  const months = buildDollarization(series);
  const at = (date: string) => months.find((m) => m.date === date)!;

  it("octubre de 2026 en 6 y 12 meses", () => {
    const october = at("2026-10-31");
    expect(october.purchases).toBeCloseTo(3070.33, 2);
    expect(october.coverage6).toBeCloseTo(0.95, 2);
    expect(october.coverage12).toBeCloseTo(0.86, 2);
    expect(october.pctOfM2).toBeCloseTo(7.2, 1);
  });

  it("sólo cuenta meses sin cepo: la primera ventana de 12 cierra en marzo de 2026", () => {
    expect(months[0].date).toBe("2025-04-30");
    expect(months.find((m) => m.coverage6 !== null)!.date).toBe("2025-09-30");
    expect(months.find((m) => m.coverage12 !== null)!.date).toBe("2026-03-31");
  });

  it("con ventas netas no hay nada que cubrir, y sin historia tampoco", () => {
    const flat = (value: number): MacroPoint[] => Array.from({ length: 6 }, (_, i) => [`2026-0${i + 1}-28`, value]);
    const selling = buildDollarization({
      ...series,
      "cambios-dolarizacion": flat(100),
      "cambios-cuenta-corriente": flat(500),
      "cambios-inversion-directa": flat(0),
      "cambios-deuda-privada": flat(0),
    });
    expect(selling.at(-1)).toMatchObject({ purchases: -100, coverage6: null, coverage12: null });
  });
});

describe("retención de las compras del BCRA", () => {
  it("en el año y en 60 ruedas, al último día con las cinco partes", () => {
    const [sessions, year, twelve] = listRetention(series);
    expect(year.bridge.closing[0]).toBe("2026-12-17");
    expect(year.bridge.parts.compras).toBeCloseTo(17002, 0);
    expect(year.bridge.change).toBeCloseTo(10482, 0);
    expect(year.pct).toBeCloseTo(62, 0);
    expect(sessions.pct).toBeCloseTo(59, 0);
    expect(twelve.label).toBe("12 meses");
    // El último punto del gráfico es la fila de 12 meses.
    const last = buildAccumulation(series).at(-1)!;
    expect(last.date).toBe("2026-12-17");
    expect(last.bought).toBeCloseTo(twelve.bridge.parts.compras, 6);
    expect(last.reserves).toBeCloseTo(twelve.bridge.change, 6);
  });
});

describe("cobertura de vencimientos en dólares", () => {
  const maturities = computeMaturitiesAnalytics({
    catalog: CATALOG,
    outstandingVnoUsdM: outstanding.vnoUsdM,
    valuationDateISO: "2026-12-22",
    lawFilter: "ALL",
  });
  const cash = convertToUsd(series["tesoro-dolares"], series["dolar-oficial"]).at(-1)!;
  const coverage = buildDebtCoverage({ schedule: maturities.scheduleRows, cash, settlementISO: "2026-12-23" });

  it("suma lo mismo que los pagos por año en 12 meses, con el BOPREAL aparte", () => {
    expect(coverage.treasury + coverage.centralBank).toBeCloseTo(maturities.next12mUsdM, 6);
    const january = coverage.months.find((m) => m.month === "2027-01")!;
    expect(january.centralBank).toBe(0);
    expect(coverage.heaviest?.month).toBe("2027-01");
    // US$ 1.631 M al 18 de diciembre.
    expect(january.coveredPct).toBeCloseTo((1630.68 / january.treasuryToDate) * 100, 1);
  });

  it("enero coincide con el perfil de vencimientos de la Secretaría de Finanzas", () => {
    // Hojas A.3.4 y A.3.5 al 30/06/2026: capital e intereses de Globales y Bonares en dólares del 9 de enero.
    const official = 2583.35 + 1757.51;
    const step = maturities.scheduleRows.filter((r) => r.contractualDate === "2027-01-09" && r.stockAmountUsdM !== null);
    expect(step).toHaveLength(11);
    expect(step.reduce((sum, r) => sum + r.stockAmountUsdM!, 0)).toBeCloseTo(official, 0);
    // Se suman los intereses mensuales de los tres Bonares del 6%: AO27, AO28 y AO29.
    expect(coverage.months.find((m) => m.month === "2027-01")!.treasury).toBeCloseTo(official + 0.005 * (2000.37 * 2 + 1226), 0);
  });

  it("el BOPREAL coincide con la planilla de reservas del BCRA", () => {
    // Entre el 30/11/2026 y el 30/11/2027, lo mismo que la planilla de noviembre.
    expect(coverage.centralBank).toBeCloseTo(series["planilla-bopreal"].at(-1)![1], 0);
    const bopreal = Object.entries(outstanding.vnoUsdM).filter(([ticker]) => ticker.startsWith("BPO"));
    expect(bopreal.reduce((sum, [, vno]) => sum + vno, 0)).toBeCloseTo(4889.69, 2);
  });

  it("sin el dato de los dólares del Tesoro muestra los pagos y no la cobertura", () => {
    const blind = buildDebtCoverage({ schedule: maturities.scheduleRows, cash: null, settlementISO: "2026-12-23" });
    expect(blind.treasury).toBe(coverage.treasury);
    expect(blind.months.every((m) => m.coveredPct === null)).toBe(true);
  });
});

describe("factores de la base monetaria", () => {
  it("en el año: 33% de lo emitido por compras quedó en la base", () => {
    const year = readBaseFactors(series, "año")!;
    expect(year.until).toBe("2026-12-17");
    const billions = (v: number) => Number((v / 1e6).toFixed(2));
    expect(billions(year.parts.compras)).toBe(24.54);
    expect(billions(year.parts.divisasTesoro)).toBe(-10.92);
    expect(billions(year.total)).toBe(8.17);
    expect(year.keptPct).toBeCloseTo(33, 0);
    expect(Object.values(year.parts).reduce((a, b) => a + b, 0)).toBeCloseTo(year.total, 6);
  });

  it("el total es la variación de la base monetaria", () => {
    for (const period of ["mes", "año", "12 meses"] as const) {
      const { from, until, total } = readBaseFactors(series, period)!;
      const base = new Map(series["base-monetaria"]);
      expect(Math.abs(base.get(until)! - base.get(from)! - total), period).toBeLessThan(5);
    }
  });

  it("si falta un factor el último día, cuenta hasta el anterior", () => {
    const cut = { ...series, "base-tesoro": series["base-tesoro"].slice(0, -1) };
    expect(readBaseFactors(cut, "mes")!.until).toBe("2026-12-16");
    expect(readBaseFactors({ ...series, "base-tesoro": [] }, "mes")).toBeNull();
  });
});

describe("liquidez ampliada", () => {
  it("17 de diciembre de 2026: del día y de 5 ruedas", () => {
    const row = buildWideLiquidity(series).find((r) => r.date === "2026-12-17")!;
    expect(row.value).toBeCloseTo(15.7, 1);
    expect(row.average).toBeCloseTo(15.8, 1);
  });

  it("un día sin REPO vale cero, pero después del último publicado es un dato que falta", () => {
    const repo = series["repo-saldo"].filter(([d]) => d !== "2026-12-16" && d <= "2026-12-17");
    const rows = buildWideLiquidity({ ...series, "repo-saldo": repo });
    const accounts = new Map(series["cuentas-corrientes-bancos"]);
    const deposits = new Map(series["depositos-privados-pesos"]);
    expect(rows.find((r) => r.date === "2026-12-16")!.value).toBeCloseTo((accounts.get("2026-12-16")! / deposits.get("2026-12-16")!) * 100, 9);
    expect(rows.at(-1)!.date).toBe("2026-12-17");
    expect(readWideLiquidity([])).toBeNull();
  });
});

describe("términos de intercambio y materias primas", () => {
  it("noviembre de 2026", () => {
    const reading = readTermsOfTrade(buildTermsOfTrade(series))!;
    expect(reading.last[0]).toBe("2026-11-30");
    expect(reading.last[1]).toBeCloseTo(159.7, 1);
    expect(reading.yearPct).toBeCloseTo(14.9, 1);
    expect(reading.quarterPct).toBeCloseTo(7, 1);
  });

  it("materias primas al 21 de diciembre de 2026", () => {
    const [total] = listCommodities(series);
    expect(total.last).toEqual(["2026-12-21", 286.72]);
    expect(total.shortPct).toBeCloseTo(-13, 1);
    expect(total.yearPct).toBeCloseTo(9.2, 1);
  });
});

describe("difusión sectorial", () => {
  it("qué parte de los 16 rubros crece", () => {
    const diffusion = new Map(buildSectorDiffusion(series));
    const pct = (date: string) => Math.round(diffusion.get(date)!);
    expect(["2026-10-31", "2026-09-30", "2026-06-30", "2026-03-31"].map(pct)).toEqual([25, 31, 81, 94]);
    const sectors = listSectors(series)!;
    expect(sectors.rows).toHaveLength(SECTORS.length);
    expect(sectors.rows[0]).toMatchObject({ label: "Minas y petróleo", value: 11.53 });
  });

  it("un mes con un rubro sin publicar no se cuenta", () => {
    const partial = { ...series, "emae-pesca": series["emae-pesca"].slice(0, -1) };
    expect(buildSectorDiffusion(partial).at(-1)![0]).toBe("2026-09-30");
  });
});

describe("índice de sorpresa nominal", () => {
  it("noviembre y marzo de 2026", () => {
    const index = new Map(buildNominalSurprise(series));
    expect(index.get("2026-11-30")).toBeCloseTo(-0.14, 1);
    expect(index.get("2026-03-31")).toBeCloseTo(1.22, 1);
  });

  it("con sorpresas siempre iguales el índice es esa sorpresa", () => {
    const months = ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"];
    const flat = (value: number) => months.map((d): MacroPoint => [d, value]);
    const index = buildNominalSurprise({
      ...series,
      "inflacion-mensual": flat(2.5), "rem-inflacion": flat(2), "rem-inflacion-desvio": flat(0.25),
      "ipc-nucleo": flat(2.5), "rem-nucleo": flat(2), "rem-nucleo-desvio": flat(0.25),
    });
    expect(index.map(([d]) => d)).toEqual(months.slice(2));
    for (const [, value] of index) expect(value).toBeCloseTo(2, 9);
  });
});

describe("riesgo país: parte global y parte propia", () => {
  /** 53 viernes y los días del medio, con un spread que se mueve y un riesgo país que lo sigue con beta 2. */
  const days = Array.from({ length: 380 }, (_, i) => new Date(Date.UTC(2025, 11, 1 + i)).toISOString().slice(0, 10));
  const spread = days.map((d, i): MacroPoint => [d, 400 + 40 * Math.sin(i / 9) + 15 * Math.sin(i / 3.1)]);
  const noise = days.map((_, i) => 6 * Math.sin(i * 1.7));

  it("recupera la pendiente y las dos partes suman el cambio", () => {
    const embi = spread.map(([d, v], i): MacroPoint => [d, 500 + 2 * (v - 400) + noise[i]]);
    const split = splitCountryRisk(embi, spread)!;
    expect(split.beta).toBeCloseTo(2, 0);
    expect(split.r2).toBeGreaterThan(0.9);
    expect(split.isStable).toBe(true);
    for (const p of split.periods) expect(p.global + p.own).toBeCloseTo(p.change, 9);
  });

  it("si no se mueven juntos, lo dice", () => {
    const embi = days.map((d, i): MacroPoint => [d, 600 + 50 * Math.sin(i * 2.3) + 30 * Math.cos(i * 0.9)]);
    expect(splitCountryRisk(embi, spread)!.isStable).toBe(false);
  });

  it("cuenta hasta el último día con los dos datos, y sin un año entero no separa", () => {
    const embi = spread.map(([d, v], i): MacroPoint => [d, 500 + 2 * (v - 400) + noise[i]]);
    expect(splitCountryRisk(embi, spread.slice(0, -2))!.asOf).toBe(days.at(-3));
    expect(splitCountryRisk(embi.slice(-200), spread)).toBeNull();
    expect(splitCountryRisk(embi, spread.filter(([d]) => d < "2026-06-01" || d > "2026-06-20"))).toBeNull();
    expect(splitCountryRisk([], spread)).toBeNull();
  });
});

describe("carry ajustado por riesgo", () => {
  const DATE = "2026-12-22";
  /** Precios de punta vendedora del 22/12/2026 (Data912). */
  const ASKS: Record<string, number> = { T30A7: 143.63, T30J7: 135.86, S31G7: 102.445, TY30P: 102.08 };
  const quotes = Object.fromEntries(
    Object.entries(ASKS).map(([ticker, ask]) => [ticker, { ticker, bid: ask - 0.06, ask, last: ask - 0.03, mid: ask - 0.03, volume: 1_000_000 } as MarketQuote])
  );
  const scenario = { ...createGlobalFromRem(REM), discountCurveMode: "market_curve" } as ScenarioAssumptions;
  const discountCurve = buildDiscountTermStructure({ catalog: CATALOG, quotes, rem: REM, scenario, valuationDateISO: DATE });
  const valuations = valuateCatalog({
    catalog: CATALOG, rem: REM, globalScenario: scenario, overridesByTicker: {}, quotes, priceMode: "ask", valuationDateISO: DATE, discountCurve,
  });
  const future = (maturityDate: string, ask: number): RofexFutureQuote =>
    ({ symbol: `DLR/${maturityDate.slice(0, 7)}`, maturityDate, bid: ask - 4, ask, last: ask, settlement: ask - 2 }) as RofexFutureQuote;
  const futures = [future("2027-04-30", 1771), future("2027-05-31", 1806), future("2027-06-30", 1836)];
  const ust: UstCurve = { ...STATIC_UST_CURVE, points: [{ years: 0.5, label: "6M", yieldPct: 4.65 }], source: "US_TREASURY_OFFICIAL", asOfDate: "2026-12-21" };
  const band = createBandProjector({
    floor: series["banda-piso"],
    ceiling: series["banda-techo"],
    inflationFor: buildInflationPath({ published: series["inflacion-mensual"], market: null, rem: REM.monthly }),
  });
  const spot = series["dolar-oficial"].at(-1)![1];
  /** Rueda del 22/12: los bonos se liquidan el 23 y el dólar llega ahí subiendo como el futuro de abril. */
  const contracts = buildFuturesCurve({ futures, spot, priceDateISO: "2026-12-22" });
  const input = { valuations, catalog: CATALOG, quotes, contracts, dollar: series["dolar-oficial"], band, ust, settlementISO: "2026-12-23" };
  const reading = buildRiskCarry(input)!;
  const row = (ticker: string) => reading.rows.find((r) => r.ticker === ticker)!;

  it("volatilidad del dólar en 250 ruedas", () => {
    expect(annualVolatilityPct(series["dolar-oficial"])).toBeCloseTo(7.1, 1);
    expect(annualVolatilityPct(series["dolar-oficial"].slice(-250))).toBeNull();
  });

  it("T30J7: tasa, dólar de equilibrio, techo y carry por unidad de riesgo", () => {
    const { teaPct, breakevenFx, perRisk, ceiling } = row("T30J7");
    expect(teaPct).toBeCloseTo(30.7, 0);
    expect(breakevenFx).toBeCloseTo(1870, -1);
    expect(perRisk).toBeCloseTo(3.7, 1);
    expect(ceiling!.projected).toBe(true);
    expect(ceiling!.value).toBeGreaterThan(breakevenFx);
  });

  it("el equilibrio es el de Estrategias con el mismo dólar", () => {
    const spot = series["dolar-oficial"].at(-1)![1];
    const { rows } = computeCarryTradeTable({
      valuations, globalScenario: scenario, valuationDateISO: DATE, fxBasis: "a3500", liveFx: { a3500: spot, mep: spot, ccl: spot } as never,
    });
    const strategy = rows.find((r) => r.ticker === "T30J7")!;
    expect(row("T30J7").breakevenPct).toBeCloseTo(strategy.cushionVsSpotPct, 6);
  });

  it("la tasa cubierta descuenta el futuro del día en que vence", () => {
    // Vence el mismo día que el contrato de junio: rinde en dólares lo que gana la letra menos lo que sube el futuro.
    const settlementDollar = spot * Math.pow(1769 / spot, 1 / 129);
    const bond = CATALOG.find((b) => b.ticker === "T30J7")!;
    const payoff = bond.cashflows.at(-1)!.amount!;
    const expected = (Math.pow(payoff / ASKS.T30J7 / (1836 / settlementDollar), 365 / 189) - 1) * 100;
    expect(row("T30J7").coveredTeaPct).toBeCloseTo(expected, 6);
    // Con cupones en el medio, o sin puntas de venta, no hay tasa cubierta.
    expect(row("TY30P")).toMatchObject({ isPut: true, coveredTeaPct: null });
    expect(buildRiskCarry({ ...input, contracts: buildFuturesCurve({ futures: [], spot, priceDateISO: "2026-12-22" }) })!.rows.every((r) => r.coveredTeaPct === null)).toBe(true);
  });

  it("sin tasa del Tesoro o sin volatilidad no hay carry por riesgo, y sin dólar no hay tabla", () => {
    expect(buildRiskCarry({ ...input, ust: { ...ust, points: [] } })!.rows.every((r) => r.perRisk === null)).toBe(true);
    expect(buildRiskCarry({ ...input, dollar: [] })).toBeNull();
  });
});
