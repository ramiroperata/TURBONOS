import { describe, expect, it } from "vitest";
import {
  cedearProgram,
  cedearRatioAt,
  cedearRatioChanges,
  sameRatio,
  validateCedearRatios,
  type CedearProgram,
  type CedearRatiosFile,
  type CedearRatioTerm,
} from "@/lib/equity/cedearRatios";

const SOURCE = { name: "Lista de prueba", url: "https://example.com/lista.pdf" };

const term = (from: string | null, cedears: number, shares = 1, over: Partial<CedearRatioTerm> = {}): CedearRatioTerm => ({
  from,
  cedears,
  shares,
  source: SOURCE,
  checkedISO: "2026-12-20",
  ...over,
});

const program = (ratios: CedearRatioTerm[], over: Partial<CedearProgram> = {}): CedearProgram => ({
  name: "Prueba",
  underlying: "XAAA",
  market: "NYSE",
  issuer: "comafi",
  kind: "accion",
  ratios,
  ...over,
});

const file = (programs: Record<string, CedearProgram>): CedearRatiosFile => ({
  _metadata: {
    description: "Archivo de prueba",
    sources: [{ issuer: "comafi", url: SOURCE.url, listISO: "2026-12-18", checkedISO: "2026-12-20" }],
  },
  programs,
});

describe("ratio en una fecha", () => {
  it("20 a 1 da 20, y un CEDEAR por tres acciones da un tercio", () => {
    const data = file({ AAA: program([term("2024-01-02", 20)]), BBB: program([term("2024-01-02", 1, 3)]) });
    expect(cedearRatioAt(data, "AAA", "2026-12-24")).toEqual({
      ratio: 20,
      cedears: 20,
      shares: 1,
      from: "2024-01-02",
      source: SOURCE,
      isVerified: true,
    });
    expect(cedearRatioAt(data, "BBB", "2026-12-24")!.ratio).toBeCloseTo(1 / 3, 12);
  });

  it("un cambio rige desde su primera rueda, no desde el día anterior", () => {
    const data = file({ AAA: program([term("2020-01-02", 20), term("2026-05-29", 60)]) });
    expect(cedearRatioAt(data, "AAA", "2026-05-28")!.ratio).toBe(20);
    expect(cedearRatioAt(data, "AAA", "2026-05-29")!.ratio).toBe(60);
  });

  it("un cambio anunciado todavía no rige hoy", () => {
    const data = file({ AAA: program([term("2020-01-02", 20), term("2027-01-15", 60)]) });
    expect(cedearRatioAt(data, "AAA", "2026-12-24")!.ratio).toBe(20);
  });

  it("sin fecha desde, vale desde que se leyó la lista y hacia atrás no está comprobado", () => {
    const data = file({ AAA: program([term(null, 20)]) });
    expect(cedearRatioAt(data, "AAA", "2026-12-20")!.isVerified).toBe(true);
    expect(cedearRatioAt(data, "AAA", "2027-03-01")!.isVerified).toBe(true);
    expect(cedearRatioAt(data, "AAA", "2026-12-19")).toMatchObject({ ratio: 20, from: null, isVerified: false });
  });

  it("con el primer tramo sin fecha, lo posterior al cambio sí está comprobado", () => {
    const data = file({ AAA: program([term(null, 20), term("2026-05-29", 60)]) });
    expect(cedearRatioAt(data, "AAA", "2025-01-02")).toMatchObject({ ratio: 20, isVerified: false });
    expect(cedearRatioAt(data, "AAA", "2026-06-01")).toMatchObject({ ratio: 60, isVerified: true });
  });

  it("antes del primer ratio conocido, o sin programa, no hay ratio", () => {
    const data = file({ AAA: program([term("2024-01-02", 20)]) });
    expect(cedearRatioAt(data, "AAA", "2023-12-29")).toBeNull();
    expect(cedearRatioAt(data, "BBB", "2026-12-24")).toBeNull();
    expect(cedearProgram(data, "BBB")).toBeNull();
  });
});

describe("cambios de ratio", () => {
  it("el primer tramo no es un cambio, tenga fecha o no", () => {
    const [first, second, third] = [term(null, 10), term("2023-03-01", 20), term("2026-05-29", 60)];
    const data = file({ AAA: program([first, second, third]), BBB: program([term("2024-01-02", 5)]) });
    expect(cedearRatioChanges(data)).toEqual([
      { symbol: "AAA", date: "2023-03-01", before: first, after: second },
      { symbol: "AAA", date: "2026-05-29", before: second, after: third },
    ]);
  });

  it("40 a 2 es el mismo ratio que 20 a 1, y 1 a 3 no es 3 a 1", () => {
    expect(sameRatio(term(null, 40, 2), term(null, 20))).toBe(true);
    expect(sameRatio(term(null, 1, 3), term(null, 3))).toBe(false);
  });
});

describe("validación", () => {
  const errorsOf = (ratios: CedearRatioTerm[], over: Partial<CedearProgram> = {}) => validateCedearRatios(file({ AAA: program(ratios, over) }));

  it("un archivo íntegro no tiene problemas", () => {
    const data = file({
      AAA: program([term(null, 20), term("2024-06-10", 2, 1, { offsetsSplit: true }), term("2026-05-29", 6)]),
      "BB.B": program([term("2024-01-02", 1, 3, { source: { name: "Aviso en papel", url: null } })], { underlying: "XBBB", kind: "etf" }),
    });
    expect(validateCedearRatios(data)).toEqual([]);
  });

  it("pide enteros positivos: 1 a 3 no se carga como 0,33", () => {
    for (const bad of [term(null, 1 / 3), term(null, 0), term(null, 20, -1)]) {
      expect(errorsOf([bad]), `${bad.cedears}:${bad.shares}`).toEqual([expect.stringContaining("enteros positivos")]);
    }
  });

  it("los tramos van en orden, con fechas que existen, y solo el primero puede no tenerla", () => {
    expect(errorsOf([term("2026-05-29", 20), term("2024-01-02", 60)])).toEqual([expect.stringContaining("no es posterior")]);
    expect(errorsOf([term("2026-05-29", 20), term("2026-05-29", 60)])).toEqual([expect.stringContaining("no es posterior")]);
    expect(errorsOf([term("2024-01-02", 20), term(null, 60)])).toEqual([expect.stringContaining("fecha desde inválida")]);
    expect(errorsOf([term("2026-02-30", 20)])).toEqual([expect.stringContaining("fecha desde inválida")]);
  });

  it("dos tramos seguidos con el mismo ratio son uno solo, aunque se escriban distinto", () => {
    expect(errorsOf([term(null, 20), term("2026-05-29", 40, 2)])).toEqual([expect.stringContaining("repite el ratio")]);
    expect(errorsOf([term(null, 20), term("2024-01-02", 60), term("2026-05-29", 20)])).toEqual([]);
  });

  it("cada ratio lleva fuente y día de verificación", () => {
    expect(errorsOf([term(null, 20, 1, { source: { name: "Lista", url: "http://example.com" } })])).toEqual([expect.stringContaining("https")]);
    expect(errorsOf([term(null, 20, 1, { source: undefined })])).toEqual([expect.stringContaining("falta la fuente")]);
    expect(errorsOf([term(null, 20, 1, { checkedISO: undefined })])).toEqual([expect.stringContaining("se verificó")]);
  });

  it("el primer tramo no puede compensar un split: no se sabe qué ratio había antes", () => {
    expect(errorsOf([term("2024-06-10", 2, 1, { offsetsSplit: true })])).toEqual([expect.stringContaining("falta el ratio de antes")]);
  });

  it("detecta una especie en dólares cargada como programa, y no confunde un papel que termina en D o C", () => {
    const one = [term(null, 20)];
    expect(validateCedearRatios(file({ AAA: program(one), AAAD: program(one) }))).toEqual([expect.stringContaining("especie en dólares de AAA")]);
    expect(validateCedearRatios(file({ "AA.A": program(one), "AA.AC": program(one) }))).toEqual([expect.stringContaining("especie en dólares de AA.A")]);
    expect(validateCedearRatios(file({ AAA: program(one), AAAD: program(one, { underlying: "XBBB" }) }))).toEqual([]);
  });

  it("detecta un símbolo mal escrito, un programa sin ratio y un emisor sin lista", () => {
    expect(validateCedearRatios(file({ "aaa ": program([term(null, 20)]) }))).toEqual([expect.stringContaining("formato")]);
    expect(errorsOf([])).toEqual([expect.stringContaining("no tiene ratio")]);
    expect(errorsOf([term(null, 20)], { issuer: "caja" })).toEqual([expect.stringContaining("no tiene su lista")]);
  });
});
