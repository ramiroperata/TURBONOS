import { describe, expect, it } from "vitest";
import { stockListing } from "@/lib/equity/catalog";
import { BANK_INDICATORS, bankIndicatorsOf, mergeBankMonths, parseBankIndicators, toBankMonth, type BankMonth } from "@/lib/equity/bankIndicators";

/** Banco Galicia, tal como lo devolvió el BCRA el 26/12/2026, con los indicadores que se usan. */
const row = (in_titulo: string, ...v: number[]) => ({ in_titulo, in_c1: v[0], in_c2: v[1], in_c3: v[2], in_c4: v[3], in_c5: v[4] });
const GALICIA = {
  success: true,
  en_nombre: "BANCO DE GALICIA Y BUENOS AIRES S.A",
  columnas: { col1: "Dic-2024", col2: "Dic-2025", col3: "Ago-2026", col4: "Set-2026", col5: "Oct-2026" },
  secciones: {
    activos: [
      row("A11 - Cartera Irregular Sector Privado (%)", 1.85, 7.1, 8.91, 8.01, 7.67),
      row("A14 - Previsiones sobre Cartera Irregular Total (%)", 168.17, 93.8, 90.03, 92.32, 93.61),
      row("A16 - Cartera Irregular Consumo Sector Privado (%)", 3.49, 14.65, 17.33, 16.08, 14.95),
      row("A17 - Cartera Irregular Comercial Sector Privado (%)", 0.64, 2.22, 4.07, 3.56, 3.81),
    ],
    rentabilidad: [
      row("R1 - Rendimiento Anual del Patrimonio ( ROE) (%)", 34.79, -1.77, 3.51, 4.48, 2.2),
      row("RG1 - Retorno sobre Activos ( ROA) (%)", 7.54, -0.32, 0.63, 0.81, 0.4),
    ],
  },
};
const month = (iso: string, irregularPct: number): BankMonth => ({ ...toBankMonth(iso, () => null), irregularPct });

describe("indicadores de bancos del BCRA", () => {
  it("lee cada columna en su mes y coincide con lo guardado", () => {
    const { months } = parseBankIndicators(GALICIA);
    expect(months.map((m) => m.month)).toEqual(["2024-12", "2025-12", "2026-08", "2026-09", "2026-10"]);
    expect(months.at(-1)).toEqual({
      month: "2026-10", irregularPct: 7.67, irregularConsumerPct: 14.95, irregularCommercialPct: 3.81, coveragePct: 93.61, roePct: 2.2, roaPct: 0.4,
    });
    expect(BANK_INDICATORS.banks.GGAL.months).toEqual(expect.arrayContaining(months.slice(1)));
  });

  it("si cambia el formato, lanza en vez de guardar un dato corrido", () => {
    expect(() => parseBankIndicators({ success: false })).toThrow("no devolvió");
    expect(() => parseBankIndicators({ ...GALICIA, secciones: { activos: GALICIA.secciones.activos } })).toThrow("R1, RG1");
    expect(() => parseBankIndicators({ ...GALICIA, columnas: { ...GALICIA.columnas, col5: "3T-2026" } })).toThrow("3T-2026");
  });

  it("99999 es sin dato, y sin cartera irregular no hay cobertura", () => {
    expect(toBankMonth("2026-10", () => 99999).roePct).toBeNull();
    expect(toBankMonth("2024-12", (code) => (code === "A11" ? 0 : 982476.65))).toMatchObject({ irregularPct: 0, coveragePct: null });
  });

  it("un mes revisado reemplaza al guardado y uno anterior a la historia no se agrega", () => {
    const merged = mergeBankMonths([month("2026-08", 5), month("2026-09", 6)], [month("2025-12", 1), month("2026-09", 6.5), month("2026-10", 7)]);
    expect(merged.map((m) => [m.month, m.irregularPct])).toEqual([["2026-08", 5], ["2026-09", 6.5], ["2026-10", 7]]);
  });

  it("compara con el sistema solo en el mismo mes", () => {
    const galicia = bankIndicatorsOf("GGAL")!;
    expect(galicia.system).toMatchObject({ month: galicia.latest.month, irregularPct: 7.04, roePct: 4.25 });
    expect(galicia.yearBefore?.month).toBe("2025-10");
    expect(bankIndicatorsOf("GGAL", { ...BANK_INDICATORS, system: BANK_INDICATORS.system.slice(0, -1) })?.system).toBeNull();
    expect(bankIndicatorsOf("YPFD")).toBeNull();
  });

  it("cada banco es un papel del catálogo, y todos traen los mismos meses", () => {
    for (const [ticker, { months }] of Object.entries(BANK_INDICATORS.banks)) {
      expect(stockListing(ticker)?.model, ticker).toBe("banco");
      expect(months.map((m) => m.month), ticker).toEqual(BANK_INDICATORS.banks.GGAL.months.map((m) => m.month));
      expect(months.every((m) => m.irregularPct !== null && m.irregularPct >= 0 && m.irregularPct < 100), ticker).toBe(true);
    }
  });
});
