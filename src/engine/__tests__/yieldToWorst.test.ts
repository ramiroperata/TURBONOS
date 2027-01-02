import { describe, expect, it } from "vitest";
import corporateData from "@/data/corporate_bonds_catalog.json";
import { computeCallScenarios, computeYieldToWorst, earliestCallDate } from "@/engine/yieldToWorstEngine";
import { validateCorporateEntry } from "@/lib/catalogValidation";
import type { CorporateBondItem, CorporateCallTerms } from "@/types/turbonos";

const corporates = (corporateData as { bonds: unknown[] }).bonds as CorporateBondItem[];
const SETTLE = "2026-12-22";

const terms = (steps: [string, number][], extra: Partial<CorporateCallTerms> = {}): CorporateCallTerms => ({
  steps: steps.map(([from, pricePct]) => ({ from, pricePct })),
  source: "test",
  ...extra,
});

/** 8% semestral 30/360 a dos años justos, emitida en la liquidación. */
const bond = (callTerms?: CorporateCallTerms): CorporateBondItem => ({
  ticker: "TESTO", issuer: "Emisor", sector: "Energía", law: "NY", couponTnaPct: 8, maturityDate: "2028-12-22",
  paymentsPerYear: 2, dayCount: "30/360", residualPct: 100, issueDate: SETTLE,
  cashflows: ["2027-06-22", "2027-12-22", "2028-06-22", "2028-12-22"].map((date, i) => ({
    date, interest: 4, amortization: i === 3 ? 100 : 0, residualBefore: 100, amount: i === 3 ? 104 : 4,
  })) as CorporateBondItem["cashflows"],
  ...(callTerms ? { callTerms } : {}),
});

describe("peor TIR con rescate anticipado", () => {
  it("sin cláusula verificada no inventa: devuelve null", () => {
    expect(computeYieldToWorst(bond(), SETTLE, 105)).toBeNull();
  });

  it("verificada sin rescate a opción: la peor TIR es la del vencimiento", () => {
    const b = bond(terms([]));
    expect(computeCallScenarios(b, SETTLE, 110)).toHaveLength(1);
    expect(computeYieldToWorst(b, SETTLE, 110)).toMatchObject({ kind: "MATURITY", date: "2028-12-22" });
  });

  it("sobre la par manda el rescate; bajo la par, el vencimiento", () => {
    const b = bond(terms([["2027-12-22", 100]]));
    const above = computeYieldToWorst(b, SETTLE, 104);
    expect(above).toMatchObject({ kind: "CALL", date: "2027-12-22", callPricePct: 100, daysToDate: 365 });
    // 4 a los 182 días y 104 a los 365, pagando 104.
    const y = (above?.teaPct ?? 0) / 100;
    expect(4 / (1 + y) ** (182 / 365) + 104 / (1 + y)).toBeCloseTo(104, 4);
    expect(above?.directReturnPct).toBeCloseTo((108 / 104 - 1) * 100, 8);
    expect(computeYieldToWorst(b, SETTLE, 96)).toMatchObject({ kind: "MATURITY", callPricePct: null });
  });

  it("una prima alta puede hacer que el rescate no sea el peor caso", () => {
    expect(computeYieldToWorst(bond(terms([["2027-12-22", 104]])), SETTLE, 104)?.kind).toBe("MATURITY");
  });

  it("si ya es rescatable, cuenta el preaviso y el corrido a esa fecha", () => {
    const [, call] = computeCallScenarios(bond(terms([["2026-01-01", 100]], { minNoticeBdays: 10 })), SETTLE, 105);
    expect(call.date > "2027-01-04" && call.date < "2027-01-15").toBe(true);
    const accruedDays = call.daysToDate; // 30/360 y calendario difieren a lo sumo en un día acá
    expect(call.directReturnPct).toBeCloseTo(((100 + (8 * accruedDays) / 360) / 105 - 1) * 100, 1);
  });

  it("el preaviso en días corridos se cuenta en el calendario, no en hábiles", () => {
    const t: [string, number][] = [["2026-01-01", 100]];
    expect(earliestCallDate(terms(t, { minNoticeDays: 30 }), SETTLE)).toBe("2027-01-21");
    expect(earliestCallDate(terms(t, { minNoticeBdays: 10 }), SETTLE)).toBe(earliestCallDate(undefined, SETTLE));
    const [, call] = computeCallScenarios(bond(terms(t, { minNoticeDays: 30 })), SETTLE, 105);
    expect(call.date).toBe("2027-01-21");
  });

  it("saltea el escalón que termina antes de que se cumpla el preaviso", () => {
    const scenarios = computeCallScenarios(bond(terms([["2026-01-01", 103], ["2026-12-28", 101]])), SETTLE, 105);
    expect(scenarios.filter((s) => s.kind === "CALL").map((s) => s.callPricePct)).toEqual([101]);
  });

  it("con amortizaciones, rescata solo el capital que queda", () => {
    const b = bond(terms([["2027-12-22", 102]]));
    const flows = (b.cashflows ?? []).map((f, i) => ({
      ...f,
      amortization: i === 1 || i === 3 ? 50 : 0,
      interest: i > 1 ? 2 : 4,
      residualBefore: i > 1 ? 50 : 100,
    }));
    const call = computeCallScenarios({ ...b, cashflows: flows }, SETTLE, 100)[1];
    // 4 + (4 + 50) + 50 al 102%.
    expect(call.directReturnPct).toBeCloseTo(9, 8);
  });

  it("ningún día de rescate posible rinde menos que el peor caso informado", () => {
    const b = bond(terms([["2027-03-22", 103], ["2027-12-22", 101], ["2028-06-22", 100]]));
    for (const price of [97, 100.5, 102, 104, 107]) {
      const worst = computeYieldToWorst(b, SETTLE, price)?.teaPct ?? Number.NaN;
      for (let d = new Date("2027-03-22T12:00:00Z"); d < new Date("2028-12-15T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 7)) {
        const from = d.toISOString().slice(0, 10);
        const pricePct = from >= "2028-06-22" ? 100 : from >= "2027-12-22" ? 101 : 103;
        const onDay = computeCallScenarios({ ...b, callTerms: terms([[from, pricePct]]) }, SETTLE, price)[1];
        // Tolerancia: pagos corridos por feriado y 30/360 contra calendario.
        expect(onDay.teaPct, `${price} ${from}`).toBeGreaterThan(worst - 0.1);
      }
    }
  });
});

describe("cláusulas del catálogo", () => {
  it("VSCR ya es rescatable a la par: a 106 el peor caso es perder", () => {
    const item = corporates.find((c) => c.ticker === "VSCRO");
    if (!item) throw new Error("falta VSCRO");
    const worst = computeYieldToWorst(item, SETTLE, 106);
    expect(worst).toMatchObject({ kind: "CALL", callPricePct: 100 });
    expect(worst?.directReturnPct).toBeLessThan(-3);
  });

  it("toda ON con rescate cita la fuente y pasa el validador", () => {
    const callable = corporates.filter((c) => c.callTerms);
    expect(callable).toHaveLength(corporates.length);
    expect(callable.filter((c) => !c.callTerms?.sourceUrl).map((c) => c.ticker)).toEqual([]);
    for (const c of callable) expect(validateCorporateEntry(c), c.ticker).toEqual([]);
  });

  it("el validador rechaza escalones desordenados, bajo la par o sin fuente", () => {
    const errors = (t: CorporateCallTerms) => validateCorporateEntry(bond(t)).join(" ");
    expect(errors(terms([["2027-12-22", 100]]))).toBe("");
    expect(errors(terms([["2027-12-22", 98]]))).toMatch(/fuera de \[100, 115\]/);
    expect(errors(terms([["2027-12-22", 100], ["2027-06-22", 101]]))).toMatch(/van en orden/);
    expect(errors(terms([["2029-12-22", 100]]))).toMatch(/fecha inválida/);
    expect(errors(terms([]))).toBe("");
    expect(errors(terms([], { makeWholeBeforeFirst: true }))).toMatch(/sin escalones/);
    expect(errors(terms([], { minNoticeBdays: 10 }))).toMatch(/sin escalones/);
    expect(errors(terms([], { minNoticeDays: 10 }))).toMatch(/sin escalones/);
    expect(errors(terms([["2027-12-22", 100]], { minNoticeBdays: 10, minNoticeDays: 10 }))).toMatch(/preaviso/);
    expect(errors({ ...terms([["2027-12-22", 100]]), source: "" })).toMatch(/no tiene fuente/);
    expect(errors(terms([["2027-12-22", 100]], { sourceUrl: "cnv" }))).toMatch(/enlace/);
  });

  it("la fecha de registro cargada lleva su documento, y si el documento se contradice no lleva plazo", () => {
    const url = "https://aif2.cnv.gov.ar/x";
    const errors = (extra: Partial<CorporateBondItem>) => validateCorporateEntry({ ...bond(), ...extra }).join(" ");
    expect(errors({ recordDateLagBdays: 1 })).toMatch(/no tiene fuente/);
    expect(errors({ recordDateLagBdays: 1, recordDateSource: { label: "suplemento", url } })).toBe("");
    expect(errors({ recordDateSource: { label: "suplemento", url } })).toMatch(/con plazo o con la contradicción/);
    expect(errors({ recordDateSource: { label: "suplemento", url, conflict: "dos plazos" } })).toBe("");
  });

  it("el lugar de pago lleva su documento, y sin lugar dice por qué", () => {
    const source = { label: "suplemento", url: "https://aif2.cnv.gov.ar/x" };
    const errors = (paymentPlace: unknown) => validateCorporateEntry({ ...bond(), paymentPlace } as CorporateBondItem).join(" ");
    expect(errors({ where: "ABROAD", ...source })).toBe("");
    expect(errors({ where: null, ...source, conflict: "no lo dice" })).toBe("");
    expect(errors({ where: null, ...source })).toMatch(/con el motivo/);
    expect(errors({ where: "AR", ...source, conflict: "dos lugares" })).toMatch(/no con los dos/);
    expect(errors({ where: "NY", ...source })).toMatch(/lugar de pago inválido/);
    expect(errors({ where: "AR", label: "", url: "cnv" })).toMatch(/fuente del lugar/);
  });
});
