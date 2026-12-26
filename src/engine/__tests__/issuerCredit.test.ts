import { describe, expect, it } from "vitest";
import {
  buildIssuerCredit,
  ebitdaGapReason,
  isThinBalance,
  medianOf,
  missingCloses,
  pointYearBefore,
  previousYearEnd,
  type CreditIssuer,
  type IssuerFiling,
} from "@/engine/issuerCredit";

const ISSUER: CreditIssuer = { name: "Prueba", sector: "Energía", cuit: "0", fiscalYearEndMonth: 12, inflationAdjusted: false };

const filing = (closeISO: string, over: Partial<IssuerFiling> = {}): IssuerFiling => ({
  closeISO,
  basis: "CONSOLIDADO",
  filingId: closeISO,
  filedISO: closeISO,
  url: "https://example.com",
  fxClose: 1000,
  fxAverage: 1000,
  assets: 1000,
  equity: 400,
  cash: 50,
  investments: 50,
  debtShort: 100,
  debtLong: 300,
  revenue: null,
  operatingResult: null,
  ebitda: null,
  financeCosts: null,
  ...over,
});

describe("últimos 12 meses", () => {
  it("con moneda funcional dólar, cada acumulado va al tipo de cambio promedio de su período", () => {
    const credit = buildIssuerCredit(
      ISSUER,
      [
        filing("2025-09-30", { ebitda: 60, fxAverage: 600 }),
        filing("2025-12-31", { ebitda: 104, fxAverage: 800 }),
        filing("2026-09-30", { ebitda: 120, fxAverage: 1000 }),
      ],
      {}
    );
    // 0,12 + 0,13 − 0,10
    expect(credit.latest!.ebitda).toBeCloseTo(0.15, 10);
    expect(credit.latest!.debtToEbitda).toBeCloseTo(0.4 / 0.15, 10);
  });

  it("con ajuste por inflación, lleva todo a pesos del cierre antes de sumar", () => {
    const ipc = { "2025-09": 100, "2025-12": 110, "2026-09": 132 };
    const credit = buildIssuerCredit(
      { ...ISSUER, inflationAdjusted: true },
      [filing("2025-09-30", { ebitda: 100 }), filing("2025-12-31", { ebitda: 154 }), filing("2026-09-30", { ebitda: 120 })],
      ipc
    );
    // Último trimestre de 2025 en pesos de diciembre: 154 − 100 × 1,1 = 44; en pesos de septiembre: 44 × 1,2 = 52,8.
    expect(credit.latest!.ebitda).toBeCloseTo((120 + 52.8) / 1000, 10);
  });

  it("si cambió la moneda funcional, el resto del año anterior va al tipo de cambio de su cierre", () => {
    const credit = buildIssuerCredit(
      { ...ISSUER, inflationAdjusted: { untilISO: "2025-12-31" } },
      [
        filing("2025-09-30", { ebitda: 100 }),
        filing("2025-12-31", { ebitda: 154, fxClose: 880 }),
        filing("2026-09-30", { ebitda: 120, fxAverage: 960 }),
      ],
      { "2025-09": 100, "2025-12": 110 }
    );
    expect(credit.latest!.ebitda).toBeCloseTo(120 / 960 + 44 / 880, 10);
  });

  it("al cierre del ejercicio usa el año entero, también si cierra en junio", () => {
    const credit = buildIssuerCredit({ ...ISSUER, fiscalYearEndMonth: 6 }, [filing("2026-06-30", { ebitda: 200 })], {});
    expect(credit.latest!.ebitda).toBeCloseTo(0.2, 10);
    expect(previousYearEnd("2026-09-30", 6)).toBe("2026-06-30");
    expect(previousYearEnd("2026-03-31", 6)).toBe("2025-06-30");
    expect(previousYearEnd("2026-09-30", 12)).toBe("2025-12-31");
  });

  it("no lo calcula si falta un balance o si mezcla consolidado con individual", () => {
    const now = filing("2026-09-30", { ebitda: 120 });
    const year = filing("2025-12-31", { ebitda: 104 });
    expect(buildIssuerCredit(ISSUER, [year, now], {}).latest!.ebitda).toBeNull();
    const single = filing("2025-09-30", { ebitda: 60, basis: "INDIVIDUAL" });
    const mixed = buildIssuerCredit(ISSUER, [single, year, now], {});
    expect(mixed.latest!.ebitda).toBeNull();
    expect(ebitdaGapReason(mixed)).toContain("balance anterior");
  });
});

describe("indicadores", () => {
  it("la caja suma las inversiones corrientes y la deuda neta puede ser negativa", () => {
    const { latest } = buildIssuerCredit(ISSUER, [filing("2025-12-31", { ebitda: 200, cash: 300, investments: 200 })], {});
    expect(latest!.netDebt).toBeCloseTo(-0.1, 10);
    expect(latest!.netDebtToEbitda).toBeCloseTo(-0.5, 10);
    expect(latest!.liquidityToShortDebt).toBeCloseTo(5, 10);
    expect(latest!.shortDebtPct).toBeCloseTo(25, 10);
    expect(latest!.equityToAssetsPct).toBeCloseTo(40, 10);
  });

  it("sin dato queda null: nunca cero ni un cociente con EBITDA negativo", () => {
    const { latest } = buildIssuerCredit(ISSUER, [filing("2025-12-31", { ebitda: -50, debtShort: null, debtLong: null })], {});
    expect(latest!.debt).toBeNull();
    expect(latest!.shortDebtPct).toBeNull();
    const loss = buildIssuerCredit(ISSUER, [filing("2025-12-31", { ebitda: -50 })], {}).latest!;
    expect(loss.debtToEbitda).toBeNull();
  });

  it("en un banco no hay deuda sobre EBITDA ni caja contra vencimientos", () => {
    const credit = buildIssuerCredit({ ...ISSUER, isBank: true }, [filing("2025-12-31", { ebitda: 200 })], {});
    expect([credit.latest!.debt, credit.latest!.debtToEbitda, credit.latest!.liquidityToShortDebt]).toEqual([null, null, null]);
    expect(ebitdaGapReason(credit)).toBe("No se aplica a un banco.");
  });

  it("encuentra el mismo cierre del año anterior y los trimestres que faltan", () => {
    const credit = buildIssuerCredit(ISSUER, [filing("2025-09-30"), filing("2026-03-31"), filing("2026-09-30")], {});
    expect(pointYearBefore(credit)?.closeISO).toBe("2025-09-30");
    expect(missingCloses(credit.points)).toEqual(["2025-12-31", "2026-06-30"]);
    expect(missingCloses([])).toEqual([]);
  });

  it("la mediana ignora los que no tienen dato", () => {
    expect(medianOf([3, null, 1, 2])).toBe(2);
    expect(medianOf([4, 1])).toBe(2.5);
    expect(medianOf([null])).toBeNull();
  });
});

describe("poca caja y poco patrimonio", () => {
  const check = (over: Partial<IssuerFiling>, issuer = ISSUER) =>
    isThinBalance(issuer, buildIssuerCredit(issuer, [filing("2026-09-30", over)], {}).latest!);

  it("pide las dos cosas a la vez, y en el límite no se cumple", () => {
    expect(check({ cash: 20, investments: 20, equity: 100 })).toBe(true);
    expect(check({ cash: 20, investments: 20, equity: 400 })).toBe(false);
    expect(check({ cash: 50, investments: 50, equity: 100 })).toBe(false);
    expect(check({ cash: 25, investments: 25, equity: 100 })).toBe(false);
    expect(check({ cash: 20, investments: 20, equity: 150 })).toBe(false);
    expect(check({ cash: 20, investments: 20, equity: -100 })).toBe(true);
  });

  it("sin el dato de deuda o caja no se afirma nada, salvo que el patrimonio alcance para descartarlo", () => {
    expect(check({ debtShort: null, equity: 100 })).toBeNull();
    expect(check({ cash: null, equity: 100 })).toBeNull();
    expect(check({ debtShort: null, equity: 400 })).toBe(false);
  });

  it("no se aplica a un banco", () => {
    expect(check({ cash: 1, investments: 0, equity: 50 }, { ...ISSUER, isBank: true })).toBeNull();
  });
});

describe("endeudamiento", () => {
  it("es pasivo sobre patrimonio, y sin patrimonio positivo no se calcula", () => {
    const latest = (equity: number) => buildIssuerCredit(ISSUER, [filing("2026-09-30", { assets: 1000, equity })], {}).latest!;
    expect(latest(400).liabilitiesToEquity).toBeCloseTo(1.5, 10);
    expect(latest(0).liabilitiesToEquity).toBeNull();
    expect(latest(-50).liabilitiesToEquity).toBeNull();
  });
});
