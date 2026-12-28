import { describe, expect, it } from "vitest";
import { buildFuturesCurve } from "@/engine/futures/curve";
import close from "./fixtures/close_2026-12-18.json";
import rofexFixture from "./fixtures/rofex_curve.json";
import { iterateCerPeriods } from "@/engine/cerProjection";
import { getSettlementDateTPlus1, teaToTem } from "@/engine/dcfEngine";
import { buildSameTerm, type SameTermReading } from "@/engine/macro/sameTerm";
import { computeBreakevenInflationCurve, computeImpliedDevaluationCurve } from "@/engine/strategyEngine";
import { buildExpectations } from "@/engine/macro/expectations";
import { subArgBusinessDays } from "@/lib/calendarAR";
import type { MarketQuote, RofexFutureQuote } from "@/types/turbonos";
import { buildFairMarket, FAIR_DATE, FAIR_REM, runModel } from "./helpers/fairMarket";

const curveOf = (futures: readonly RofexFutureQuote[]) => buildFuturesCurve({ futures, spot: SPOT, priceDateISO: FAIR_DATE });

type Input = Parameters<typeof buildSameTerm>[0];

const { mids, truth } = buildFairMarket({ spreadBps: 200 });
const SPOT = truth.fxA3500Current;
/** El IPC de noviembre es el último que salió antes del 22/12: el primero que falta es el de diciembre. */
const LAST_IPC = "2026-11";
const asPoints = (pick: "inflationMonthlyPct" | "devalMonthlyPct") =>
  truth.monthly.map((m) => [`${m.month}-01`, m[pick]] as [string, number]);

function read(edit: Partial<Input> = {}, prices = mids, quoteEdits: Record<string, Partial<MarketQuote>> = {}): SameTermReading {
  const model = runModel(prices, undefined, quoteEdits);
  return buildSameTerm({
    valuations: Object.values(model.byTicker),
    rem: FAIR_REM,
    scenario: model.scenario,
    valuationDateISO: FAIR_DATE,
    fixedReference: { resolver: model.curve, untilDays: model.curve.summary.maxLecapDays },
    published: [[`${LAST_IPC}-01`, FAIR_REM.ipcByMonth?.[LAST_IPC] ?? 2]],
    surveyed: { inflation: asPoints("inflationMonthlyPct"), dollar: asPoints("devalMonthlyPct") },
    remPath: truth.monthly,
    contracts: null,
    ...edit,
  });
}
const fair = read();
const rowAt = (reading: SameTermReading, date: string) => reading.rows.find((r) => r.date === date)!;

describe("mercado sin arbitrajes, con el REM como verdad", () => {
  it("la inflación, el dólar y el dólar real que empatan son los del REM", () => {
    expect(fair.rows.filter((r) => r.inflation).length).toBeGreaterThanOrEqual(4);
    expect(fair.rows.filter((r) => r.dollar).length).toBeGreaterThanOrEqual(5);
    expect(fair.rows.filter((r) => r.realDollar).length).toBeGreaterThanOrEqual(3);
    for (const r of fair.rows) {
      if (r.inflation) expect(Math.abs(r.inflation.value - r.inflation.rem!.value), `inflación ${r.date}`).toBeLessThan(0.01);
      if (r.dollar) expect(Math.abs(r.dollar.value / r.dollar.rem!.value - 1), `dólar ${r.date}`).toBeLessThan(0.0002);
      if (r.realDollar?.rem) expect(Math.abs(r.realDollar.value - r.realDollar.rem.value), `dólar real ${r.date}`).toBeLessThan(0.05);
    }
  });

  it("con el REM, los tres rinden lo mismo en pesos", () => {
    for (const r of fair.rows) {
      if (!r.fixed) continue;
      for (const other of [r.pesos.cerRem, r.pesos.linkedRem]) if (other) expect(Math.abs(other.value - r.fixed.temPct), r.date).toBeLessThan(0.01);
    }
  });

  it("Estrategias no da ninguna señal: el linked cobra el dólar de tres hábiles antes del pago", () => {
    const model = runModel(mids);
    const params = {
      valuations: Object.values(model.byTicker), catalog: [], quotes: {}, rem: FAIR_REM, globalScenario: model.scenario,
      valuationDateISO: FAIR_DATE, expectations: truth, fixedReference: { resolver: model.curve, untilDays: model.curve.summary.maxLecapDays },
    };
    const dollar = computeImpliedDevaluationCurve(params);
    expect(dollar.map((r) => r.ticker)).toEqual(expect.arrayContaining(["D15E7", "D29E7", "TZV27"]));
    for (const r of dollar) expect(Math.abs(r.gapMonthlyPct), r.ticker).toBeLessThan(0.01);
    const inflation = computeBreakevenInflationCurve(params);
    expect([...dollar, ...inflation].filter((r) => r.signal !== "NEUTRAL").map((r) => r.ticker)).toEqual([]);
  });
});

describe("empates", () => {
  // Precios corridos: ya no hay equilibrio, pero en el empate los dos bonos tienen que pagar lo mismo.
  const moved = { ...mids, TZX27: mids.TZX27 * 0.99, TZV27: mids.TZV27 * 1.015, D31M7: mids.D31M7 * 0.99 };

  it("si se cumple la inflación que empata, el CER rinde lo que la tasa fija", () => {
    const { value, rem } = rowAt(read({}, moved), "2027-06-30").inflation!;
    // El CER barato empata con menos inflación.
    expect(value).toBeLessThan(rem!.value - 0.1);
    const flat = read(
      { surveyed: { inflation: [], dollar: [] }, remPath: truth.monthly.map((m) => ({ ...m, inflationMonthlyPct: value })) },
      moved
    );
    const row = rowAt(flat, "2027-06-30");
    expect(row.pesos.cerRem!.value).toBeCloseTo(row.fixed!.temPct, 4);
    expect(row.inflation!.rem!.value).toBeCloseTo(value, 4);
  });

  it("si el futuro está en el dólar que empata, el linked rinde lo que la tasa fija", () => {
    const { value } = rowAt(read({}, moved), "2027-06-30").dollar!;
    // Un contrato que vence el día en que el bono fija su dólar.
    const contract = { ...(rofexFixture.futures[0] as unknown as RofexFutureQuote), maturityDate: subArgBusinessDays("2027-06-30", 3), bid: value, ask: value, last: value, settlement: value };
    const row = rowAt(read({ contracts: curveOf([contract]) }, moved), "2027-06-30");
    expect(row.dollar!.future).toBeCloseTo(value, 6);
    expect(row.pesos.linkedFuture).toBeCloseTo(row.fixed!.temPct, 3);
  });

  it("la tasa fija es la de la Lecap que vence ese día, no la de la curva que pasa cerca", () => {
    const model = runModel({ ...mids, T30J7: mids.T30J7 * 0.995 });
    const { fixed, inflation, dollar } = rowAt(read({}, { ...mids, T30J7: mids.T30J7 * 0.995 }), "2027-06-30");
    expect(fixed).toMatchObject({ ticker: "T30J7", temPct: model.byTicker.T30J7.impliedTEM });
    const days = model.byTicker.T30J7.daysToMaturity;
    expect(Math.abs(fixed!.temPct - teaToTem(model.curve.getArsDiscountFactor(days, "2027-06-30").spotTeaPct))).toBeGreaterThan(0.01);
    // Medio punto más barata: el dólar que empata sube ese medio punto.
    expect(dollar!.value / rowAt(fair, "2027-06-30").dollar!.value).toBeCloseTo(1 / 0.995, 3);
    expect(inflation!.value).toBeGreaterThan(rowAt(fair, "2027-06-30").inflation!.value);
  });

  it("las puntas abren un rango alrededor del empate, y sin una de las dos no hay rango", () => {
    for (const r of fair.rows) {
      for (const tie of [r.inflation, r.dollar, r.realDollar]) {
        if (!tie) continue;
        expect(tie.range, r.date).not.toBeNull();
        expect(tie.range!.min, r.date).toBeLessThan(tie.value);
        expect(tie.range!.max, r.date).toBeGreaterThan(tie.value);
      }
    }
    // El mismo corrimiento de precio en los dos bonos: 5 pb de cada lado.
    const { value, range } = rowAt(fair, "2027-06-30").dollar!;
    expect(range!.max / value).toBeCloseTo(1.0005 / 0.9995, 5);
    const noAsk = read({}, mids, { TZV27: { ask: null } });
    expect(rowAt(noAsk, "2027-06-30").dollar?.range ?? null).toBeNull();
  });
});

describe("contra las tasas que publicó 1816 el 18/12/2026", () => {
  const DATE = close.date;
  const settle = getSettlementDateTPlus1(DATE);
  const table = close as unknown as Record<"fixed" | "cer" | "dl", Record<string, [number, number]>>;
  /** Solo lo que usa la cuenta: la tasa publicada, sin pasar por nuestra valuación. */
  const byTicker = runModel(mids).byTicker;
  const published = (ticker: string, rate: Partial<Input["valuations"][number]>) => ({ ...byTicker[ticker], daysToMaturity: days(byTicker[ticker].bond.maturityDate), ...rate });
  const days = (iso: string) => Math.round((Date.parse(iso) - Date.parse(settle)) / 864e5);
  const teaOf = (temPct: number) => (Math.pow(1 + temPct / 100, 12) - 1) * 100;
  const tem = Object.fromEntries(Object.entries(table.fixed).map(([tk, [, t]]) => [tk, t]));
  const temAt: Record<string, number> = { [byTicker.T30J7.bond.maturityDate]: tem.T30J7, [byTicker.T31Y7.bond.maturityDate]: tem.T31Y7 };
  const reading = buildSameTerm({
    valuations: [
      ...["T30J7", "T31Y7"].map((tk) => published(tk, { impliedTEA: teaOf(tem[tk]) })),
      ...["TZX27", "TZXY7"].map((tk) => published(tk, { realTIR: table.cer[tk][1] })),
      published("TZV27", { usdOfficialTIR: table.dl.TZV27[1] }),
    ],
    rem: FAIR_REM,
    scenario: truth,
    valuationDateISO: DATE,
    fixedReference: {
      untilDays: 400,
      resolver: { getArsDiscountFactor: (d, iso) => ({ discountFactor: Math.pow(1 + teaOf(temAt[iso]) / 100, -d / 365), spotTeaPct: teaOf(temAt[iso]) }) },
    },
    published: [[`${LAST_IPC}-01`, 2]],
    surveyed: { inflation: asPoints("inflationMonthlyPct"), dollar: asPoints("devalMonthlyPct") },
    remPath: truth.monthly,
    contracts: null,
  });

  it("dólar: el de hoy por el cociente de las dos tasas", () => {
    const d = days("2027-06-30");
    const byHand = SPOT * Math.pow((1 + teaOf(tem.T30J7) / 100) / (1 + table.dl.TZV27[1] / 100), d / 365);
    expect(rowAt(reading, "2027-06-30").dollar!.value).toBeCloseTo(byHand, 0);
  });

  it("inflación: lo que falta subir el CER, repartido en los meses sin publicar", () => {
    for (const [date, fixed, cer] of [["2027-06-30", "T30J7", "TZX27"], ["2027-05-31", "T31Y7", "TZXY7"]] as const) {
      const d = days(date);
      const total = Math.pow((1 + teaOf(tem[fixed]) / 100) / (1 + table.cer[cer][1] / 100), d / 365);
      const periods = iterateCerPeriods(subArgBusinessDays(settle, 10), subArgBusinessDays(date, 10));
      const known = periods.filter((p) => p.ipcMonth <= LAST_IPC);
      const pending = periods.filter((p) => p.ipcMonth > LAST_IPC);
      // El CER publicado llega al 15/01: el dato de octubre y el de noviembre.
      const cerKnown = FAIR_REM.cerByDate!["2027-01-15"] / FAIR_REM.cerByDate![subArgBusinessDays(settle, 10)];
      expect(known.at(-1)!.ipcMonth).toBe(LAST_IPC);
      const months = pending.reduce((s, p) => s + p.days / p.periodDays, 0);
      const byHand = (Math.pow(total / cerKnown, 1 / months) - 1) * 100;
      expect(rowAt(reading, date).inflation!.value, cer).toBeCloseTo(byHand, 1);
    }
  });

  it("dólar contra inflación: el cociente de las dos tasas, sin plazo", () => {
    const byHand = ((1 + table.cer.TZX27[1] / 100) / (1 + table.dl.TZV27[1] / 100) - 1) * 100;
    expect(rowAt(reading, "2027-06-30").realDollar!.value).toBeCloseTo(byHand, 6);
  });
});

describe("qué meses faltan publicar", () => {
  it("arranca en el primer IPC sin publicar y no cuenta el día suelto que agrega el rezago", () => {
    expect(rowAt(fair, "2027-06-30").inflation!.months).toEqual(["2026-12", "2027-01", "2027-02", "2027-03", "2027-04"]);
  });

  it("si el INDEC no responde, los meses salen del CER que ya se conoce", () => {
    const offline = read({ published: [] });
    expect(offline.rows.map((r) => r.inflation?.months)).toEqual(fair.rows.map((r) => r.inflation?.months));
    expect(rowAt(offline, "2027-06-30").inflation!.value).toBeCloseTo(rowAt(fair, "2027-06-30").inflation!.value, 6);
  });

  it("en enero, antes de que salga el IPC, diciembre sigue faltando y su REM sale de la encuesta", () => {
    const january = read({ remPath: truth.monthly.slice(1) });
    expect(rowAt(january, "2027-06-30").inflation!.months[0]).toBe("2026-12");
    expect(rowAt(january, "2027-06-30").inflation!.rem!.value).toBeCloseTo(rowAt(fair, "2027-06-30").inflation!.rem!.value, 6);
  });

  it("X29E7 cobra un CER ya publicado: no hay inflación que empate", () => {
    const row = rowAt(fair, "2027-01-29");
    expect(row.cer!.ticker).toBe("X29E7");
    expect(row.cerKnown).toBe(true);
    expect(row.inflation).toBeNull();
    expect(row.realDollar).toBeNull();
    expect(row.dollar).not.toBeNull();
  });
});

describe("lo que falta se dice", () => {
  it("un mes que la encuesta no releva marca el REM como estimado", () => {
    const short = read({ surveyed: { inflation: asPoints("inflationMonthlyPct").slice(0, 3), dollar: asPoints("devalMonthlyPct").slice(0, 4) } });
    expect(rowAt(short, "2027-03-31").inflation!.rem!.estimated).toBe(false);
    expect(rowAt(short, "2027-06-30").inflation!.rem!.estimated).toBe(true);
    expect(rowAt(short, "2027-06-30").dollar!.rem!.estimated).toBe(true);
    expect(rowAt(short, "2027-06-30").realDollar!.rem!.estimated).toBe(true);
  });

  it("más allá del REM no se inventa un pronóstico", () => {
    const far = rowAt(read({ remPath: truth.monthly.slice(0, 7) }), "2028-06-30");
    expect(far.realDollar).not.toBeNull();
    expect(far.realDollar!.rem).toBeNull();
    expect(far.pesos).toEqual({ cerRem: null, linkedRem: null, linkedFuture: null });
  });

  it("sin curva de Lecaps quedan solo los vencimientos con CER y linked", () => {
    const { rows } = read({ fixedReference: null });
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const r of rows) {
      expect(r.fixed).toBeNull();
      expect(r.inflation).toBeNull();
      expect(r.dollar).toBeNull();
      expect(r.cer && r.linked, r.date).toBeTruthy();
    }
  });

  it("donde no vence ninguna Lecap, la tasa fija sale de la curva y se marca", () => {
    const row = rowAt(fair, "2027-03-31");
    expect(row.fixed!.ticker).toBeNull();
    expect(row.fixed!.temPct).toBeGreaterThan(1);
    expect(rowAt(fair, "2027-06-30").fixed!.ticker).toBe("T30J7");
  });

  it("sin precios no hay renglones", () => {
    expect(buildSameTerm({ valuations: [], rem: FAIR_REM, scenario: truth, valuationDateISO: FAIR_DATE, fixedReference: null, published: [], surveyed: { inflation: [], dollar: [] }, remPath: [], contracts: null })).toEqual({ rows: [], fixed: [] });
  });

  it("un bono que casi no se operó queda marcado", () => {
    const row = rowAt(read({}, mids, { TZV27: { volume: 100 } }), "2027-06-30");
    expect(row.linked!.thin).toBe(true);
    expect(row.cer!.thin).toBe(false);
  });
});

describe("con los supuestos de la mesa", () => {
  const NONE = { inflation: {}, dollar: {} };
  const flat = (pct: number, months = truth.monthly) => Object.fromEntries(months.map((m) => [m.month, pct]));
  const futures = rofexFixture.futures as unknown as RofexFutureQuote[];
  const JUNE = "2027-06-30";

  it("sin cargar nada da lo mismo que el REM, y va como estimado", () => {
    for (const r of fair.rows) {
      const { inflation, dollar, realDollar, pesos } = r.assume(NONE);
      if (r.pesos.cerRem) expect(pesos.cer!.value, r.date).toBeCloseTo(r.pesos.cerRem.value, 8);
      if (r.pesos.linkedRem) expect(pesos.linked!.value, r.date).toBeCloseTo(r.pesos.linkedRem.value, 8);
      if (r.dollar?.rem) expect(dollar!.value, r.date).toBeCloseTo(r.dollar.rem.value, 6);
      if (r.realDollar?.rem) expect(realDollar!.value, r.date).toBeCloseTo(r.realDollar.rem.value, 8);
      if (r.inflation) expect(inflation, r.date).toMatchObject({ value: expect.closeTo(r.inflation.rem!.value, 8), estimated: true });
    }
  });

  it("da lo mismo que cargar ese sendero en lugar del REM", () => {
    const own = Object.fromEntries(truth.monthly.map((m, i) => [m.month, 1.2 + i * 0.15]));
    const swapped = read({ surveyed: { inflation: [], dollar: [] }, remPath: truth.monthly.map((m) => ({ ...m, inflationMonthlyPct: own[m.month] })) });
    for (const r of fair.rows.filter((row) => row.pesos.cerRem)) {
      const { pesos, inflation } = r.assume({ inflation: own, dollar: {} });
      expect(pesos.cer!.value, r.date).toBeCloseTo(rowAt(swapped, r.date).pesos.cerRem!.value, 8);
      expect(pesos.cer!.estimated, r.date).toBe(false);
      if (r.inflation) expect(inflation!.value, r.date).toBeCloseTo(rowAt(swapped, r.date).inflation!.rem!.value, 8);
    }
  });

  it("con la inflación que empata el CER paga lo que la tasa fija, y ninguno de los dos gana", () => {
    const r = rowAt(fair, "2027-05-31");
    const { pesos, inflation, best } = r.assume({ inflation: flat(r.inflation!.value), dollar: {} });
    expect(r.linked).toBeNull();
    expect(inflation!.value).toBeCloseTo(r.inflation!.value, 8);
    expect(pesos.cer!.value).toBeCloseTo(r.fixed!.temPct, 6);
    expect(best).toEqual(["fixed", "cer"]);
  });

  it("gana el que paga más después de vender uno al bid y comprar el otro al ask", () => {
    const r = rowAt(fair, "2027-05-31");
    const at = (pct: number) => r.assume({ inflation: flat(pct), dollar: {} }).best;
    const { min, max } = r.inflation!.range!;
    // Adentro de las puntas no conviene cambiar; un centésimo más allá, sí.
    expect([at(min - 0.01), at(min + 0.001), at(max - 0.001), at(max + 0.01)]).toEqual([["fixed"], ["fixed", "cer"], ["fixed", "cer"], ["cer"]]);
    const noBid = read({}, mids, { [r.cer!.ticker]: { bid: null } });
    expect(noBid.rows.find((x) => x.date === r.date)?.assume({ inflation: flat(5), dollar: {} }).best ?? null).toBeNull();
  });

  it("con dólar quieto pierde el linked, y con una devaluación gana", () => {
    const r = rowAt(fair, JUNE);
    expect(r.assume({ inflation: {}, dollar: flat(0) })).toMatchObject({ dollar: { value: SPOT, estimated: false }, best: ["fixed", "cer"] });
    expect(r.assume({ inflation: {}, dollar: flat(5) }).best).toEqual(["linked"]);
    expect(r.assume({ inflation: {}, dollar: flat(5) }).realDollar!.value).toBeGreaterThan(20);
  });

  it("cargar los futuros, como los muestra la tabla de cada mes, da el dólar de los futuros", () => {
    const reading = read({ contracts: curveOf(futures) });
    const months = buildExpectations({
      fromMonth: "2026-12", months: 12, marketInflation: null, remPath: truth.monthly, futures: curveOf(futures), settlementISO: getSettlementDateTPlus1(FAIR_DATE), curve: null, inflationFor: () => null,
      series: { "dolar-oficial": [[FAIR_DATE, SPOT]], "rem-inflacion": [], "rem-dolar": [] } as unknown as Parameters<typeof buildExpectations>[0]["series"],
    });
    const dollar = Object.fromEntries(months.flatMap((m) => (m.dollar === null ? [] : [[m.month, m.dollar]])));
    for (const r of reading.rows.filter((row) => row.dollar?.future && row.date < "2027-10")) {
      // El futuro llevado al día del bono se interpola en tasa anual y el supuesto corre parejo adentro del mes.
      expect(r.assume({ inflation: {}, dollar }).dollar!.value / r.dollar!.future!, r.date).toBeCloseTo(1, 3);
    }
    // El último hábil de junio, el día en que vence el contrato, tiene que dar el contrato.
    const june = futures.find((f) => f.maturityDate.startsWith("2027-06"))!;
    expect(june.maturityDate).toBe(subArgBusinessDays("2027-07-01", 1));
  });

  it("con el mismo sendero, Estrategias señala al mismo bono", () => {
    const model = runModel(mids);
    let signals = 0;
    for (const pct of [0.5, 1.2, 3, 4]) {
      const path = { ...truth, monthly: truth.monthly.map((m) => ({ ...m, inflationMonthlyPct: pct, devalMonthlyPct: pct })) };
      const params = {
        valuations: Object.values(model.byTicker), catalog: [], quotes: {}, rem: FAIR_REM, globalScenario: model.scenario,
        valuationDateISO: FAIR_DATE, expectations: path, fixedReference: { resolver: model.curve, untilDays: model.curve.summary.maxLecapDays },
      };
      const cer = new Map(computeBreakevenInflationCurve(params).map((r) => [r.ticker, r.signal]));
      const linked = new Map(computeImpliedDevaluationCurve(params).map((r) => [r.ticker, r.signal]));
      for (const r of fair.rows.filter((row) => row.fixed)) {
        const { pesos } = r.assume({ inflation: flat(pct), dollar: flat(pct) });
        for (const [signal, own] of [[cer.get(r.cer?.ticker ?? ""), pesos.cer], [linked.get(r.linked?.ticker ?? ""), pesos.linked]] as const) {
          if (!signal || signal === "NEUTRAL" || !own) continue;
          signals += 1;
          expect(own.value > r.fixed!.temPct, `${r.date} con ${pct}%`).toBe(signal !== "FIXED");
        }
      }
    }
    expect(signals).toBeGreaterThan(20);
  });

  it("un mes que la mesa no cargó va con el REM y se marca; si ni el REM llega, no hay número", () => {
    const r = rowAt(fair, JUNE);
    const pending = r.inflation!.months;
    const some = Object.fromEntries(pending.slice(0, -1).map((m) => [m, 3]));
    expect(r.assume({ inflation: some, dollar: {} }).inflation!.estimated).toBe(true);
    expect(r.assume({ inflation: { ...some, [pending.at(-1)!]: 3 }, dollar: {} }).inflation).toMatchObject({ value: expect.closeTo(3, 1), estimated: false });
    const short = rowAt(read({ remPath: truth.monthly.slice(0, 3), surveyed: { inflation: [], dollar: [] } }), JUNE);
    expect(short.assume(NONE)).toMatchObject({ isOwn: false, inflation: null, dollar: null, realDollar: null, pesos: { cer: null, linked: null }, best: null });
    expect(short.assume({ inflation: flat(2), dollar: flat(2) }).best).not.toBeNull();
  });

  it("un CER ya publicado no cambia con la inflación de la mesa, y un mes ya publicado tampoco", () => {
    const x29e7 = rowAt(fair, "2027-01-29");
    expect(x29e7.assume({ inflation: flat(20), dollar: {} }).pesos.cer).toEqual(x29e7.assume(NONE).pesos.cer);
    expect(x29e7.assume(NONE).pesos.cer!.estimated).toBe(false);
    expect(x29e7.assume(NONE).inflation).toBeNull();
    const r = rowAt(fair, JUNE);
    expect(r.assume({ inflation: { [LAST_IPC]: 20 }, dollar: {} })).toEqual(r.assume(NONE));
    // Ni lo que viene después de que vence el bono.
    expect(r.assume({ inflation: { "2027-06": 20 }, dollar: { "2027-07": 20 } })).toEqual(r.assume(NONE));
    expect(r.assume({ inflation: { "2027-01": 2 }, dollar: {} }).isOwn).toBe(true);
  });
});
