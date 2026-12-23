import { describe, expect, it } from "vitest";
import { formatAssumptions, parseAssumptions, parsePasted, toInitials } from "@/components/macro/assumptionsLocation";
import { compareAssumptions, type DeskAssumptions } from "@/engine/macro/deskAssumptions";
import type { ExpectationMonth } from "@/engine/macro/expectations";

const DAYS_PER_MONTH = 365 / 12;
const month = (key: string, overrides: Partial<ExpectationMonth> = {}): ExpectationMonth => ({
  month: key,
  remInflation: { pct: 1.8, estimated: false },
  bondInflation: { pct: 1.64, estimated: false },
  fixedRate: 2.1,
  dollar: 1.95,
  remDollar: null,
  ceiling: null,
  realRate: null,
  dollarRate: null,
  span: { fromISO: "2027-01-29", days: 28 },
  ...overrides,
});

describe("supuestos de la mesa contra el precio", () => {
  const FEBRUARY = "2027-02";
  const [february] = compareAssumptions([month("2027-02")], { inflation: { [FEBRUARY]: 2 }, dollar: { [FEBRUARY]: 1.5 } });

  it("resta lo que descuentan los bonos y los futuros", () => {
    expect(february.overBonds!.pct).toBeCloseTo(0.36, 8);
    expect(february.overFutures).toBeCloseTo(-0.45, 8);
    expect(february.dollarRate).toBeCloseTo((1.021 / 1.015 - 1) * 100, 8);
  });

  it("la tasa real usa la inflación de la mesa en los días de esa tasa, con el REM en los que caen en otro mes", () => {
    const months = [month("2027-01"), month("2027-02")];
    const real = (inflation: Record<string, number>) => compareAssumptions(months, { inflation, dollar: {} })[1].realRate;
    // Del 29/1 al 26/2: 2 días de enero y 26 de febrero.
    const accrued = (january: number) => Math.pow(1 + january / 100, 2 / 31) * Math.pow(1.02, 26 / 28);
    const expected = (january: number) => (1.021 / Math.pow(accrued(january), DAYS_PER_MONTH / 28) - 1) * 100;
    expect(real({ [FEBRUARY]: 2 })).toBeCloseTo(expected(1.8), 8);
    expect(real({ "2027-01": 3, [FEBRUARY]: 2 })).toBeCloseTo(expected(3), 8);
  });

  it("un mes sin cargar queda vacío, y uno sin precio no se compara", () => {
    const months = [month("2027-02"), month("2027-03", { bondInflation: null, dollar: null, fixedRate: null, span: null }), month("2027-04", { bondInflation: { pct: 2, estimated: true } })];
    const [first, second, third] = compareAssumptions(months, { inflation: { "2027-03": 0, "2027-04": 1.5 }, dollar: { "2027-03": 0 } });
    expect(Object.values(first)).toEqual(Array(6).fill(null));
    // Cero es un número cargado, no uno que falta.
    expect(second).toEqual({ inflation: 0, dollar: 0, overBonds: null, overFutures: null, realRate: null, dollarRate: null });
    expect(third.overBonds).toEqual({ pct: -0.5, estimated: true });
  });

  it("con lo mismo que el precio no hay diferencia, y paga lo mismo que con los futuros", () => {
    const [same] = compareAssumptions([month("2027-02")], { inflation: {}, dollar: { [FEBRUARY]: 1.95 } });
    expect(same.overFutures).toBe(0);
    expect(same.dollarRate).toBeCloseTo((1.021 / 1.0195 - 1) * 100, 8);
  });
});

describe("supuestos en el enlace", () => {
  const VALUE: DeskAssumptions = {
    inflation: { "2026-12": 2.1, "2027-01": 2, "2027-03": -0.35 },
    dollar: { "2027-01": 0, "2027-02": 1.55 },
    by: "AB",
    at: "2026-12-23T18:40:00.000Z",
  };
  const TEXT = "202612.210_200__-35._0_155.AB.202612231540";

  it("van y vuelven iguales, con la hora de Buenos Aires", () => {
    expect(formatAssumptions(VALUE)).toBe(TEXT);
    expect(parseAssumptions(TEXT)).toEqual(VALUE);
    // A la noche, el día es el de acá y no el de UTC.
    const late = { ...VALUE, by: "", at: "2027-01-01T01:30:00.000Z" };
    expect(formatAssumptions(late)).toMatch(/\.\.202612312230$/);
    expect(parseAssumptions(formatAssumptions(late)!)).toEqual(late);
  });

  it("con uno solo de los dos también se arma, y vacío no hay nada para pasar", () => {
    const onlyDollar = { ...VALUE, inflation: {} };
    expect(formatAssumptions(onlyDollar)).toBe("202701..0_155.AB.202612231540");
    expect(parseAssumptions(formatAssumptions(onlyDollar)!)).toEqual(onlyDollar);
    expect(formatAssumptions({ ...VALUE, inflation: {}, dollar: {} })).toBeNull();
  });

  it("lo que se arma siempre se puede leer, aunque queden meses de hace años", () => {
    const old = { ...VALUE, inflation: { "2024-01": 5, "2026-12": 2 }, dollar: { "2026-11": 1 } };
    expect(parseAssumptions(formatAssumptions(old)!)).toEqual({ ...old, inflation: { "2026-12": 2 } });
  });

  it("cortado en cualquier lugar no se lee como otros números", () => {
    for (let end = 0; end < TEXT.length; end++) expect(parseAssumptions(TEXT.slice(0, end)), TEXT.slice(0, end)).toBeNull();
  });

  it("mal copiado o fuera de rango no carga nada", () => {
    const bad = [
      `${TEXT})`,
      `${TEXT}.1`,
      TEXT.replace("202612.", "202613."),
      TEXT.replace("1540", "2561"),
      TEXT.replace("20261223", "20260231"),
      TEXT.replace("210", "2.1"),
      TEXT.replace("210", "20000"),
      TEXT.replace("210", "-9000"),
      TEXT.replace("210", "1e3"),
      TEXT.replace("AB", "<b>"),
      TEXT.replace("AB", "ABCDE"),
      "202612...AB.202612231540",
      `202612.${Array(25).fill("100").join("_")}..AB.202612231540`,
    ];
    for (const text of bad) expect(parseAssumptions(text), text).toBeNull();
  });

  it("las iniciales son hasta cuatro letras", () => {
    expect(["ab", "a.b.", "ñandú", "r2d2", ""].map(toInitials)).toEqual(["AB", "AB", "ÑAND", "RD", ""]);
    expect(parseAssumptions(TEXT.replace("AB", "ÑU"))!.by).toBe("ÑU");
  });
});

describe("pegar de una planilla", () => {
  it("toma una fila o una columna, con coma, punto o %", () => {
    expect(parsePasted("2,1%\t2.05\t\t-0,3\r\n")).toEqual([2.1, 2.05, null, -0.3]);
    expect(parsePasted("2,1\r\n2\r\n1,9\r\n")).toEqual([2.1, 2, 1.9]);
    expect(parsePasted(" 2,1 % ")).toEqual([2.1]);
  });

  it("si algo no es un número posible, no cambia nada", () => {
    for (const text of ["", "\t\t", "hola", "2,1\tn/d", "1.627,71", "1.627", "2,1\t1627", "2,1 2,2"]) expect(parsePasted(text), JSON.stringify(text)).toBeNull();
  });
});
