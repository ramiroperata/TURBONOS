import { describe, expect, it } from "vitest";
import { cedearSpeciesFx, MIN_SPECIES_OPERATIONS, type CedearSpecies, type SpeciesQuote } from "@/engine/equity/cedearSpecies";

const quote = (bid: number | null, ask: number | null, last: number | null, operations: number | null = 100): SpeciesQuote => ({ bid, ask, last, operations });

const ARS = quote(14_990, 15_010, 15_005);
const MEP = quote(9.99, 10.01, 10);
const CCL = quote(9.79, 9.81, 9.8);
const REFERENCE = { mep: 1500, ccl: 1530 };

const fx = (over: Partial<CedearSpecies> = {}, session: "OPEN" | "CLOSED" = "OPEN", reference: Record<"mep" | "ccl", number | null> = REFERENCE) =>
  cedearSpeciesFx({ ars: ARS, mep: MEP, ccl: CCL, ...over }, reference, session);

describe("dólar implícito por especie", () => {
  it("pesos sobre D es el MEP y pesos sobre C, el CCL, cada uno contra su referencia", () => {
    const { mep, ccl } = fx();
    expect(mep).toMatchObject({ status: "ok", basis: "mid", implied: 1500 });
    expect(mep.vsReferencePct).toBeCloseTo(0, 10);
    expect(ccl.implied).toBeCloseTo(15_000 / 9.8, 10);
    expect(ccl.vsReferencePct).toBeCloseTo((15_000 / 9.8 / 1530 - 1) * 100, 10);
  });

  it("sin referencia de mercado hay implícito y no hay diferencia", () => {
    expect(fx({}, "OPEN", { mep: null, ccl: 1530 }).mep).toMatchObject({ status: "ok", implied: 1500, vsReferencePct: null });
  });

  it("comprar dólares cuesta más que el implícito y venderlos paga menos", () => {
    const { mep } = fx();
    expect(mep.buyUsd).toBeCloseTo(15_010 / 9.99, 10);
    expect(mep.sellUsd).toBeCloseTo(14_990 / 10.01, 10);
    expect(mep.buyUsd!).toBeGreaterThan(mep.implied!);
    expect(mep.sellUsd!).toBeLessThan(mep.implied!);
  });
});

describe("con qué precio se compara", () => {
  it("si a una especie le falta una punta, van los últimos de las dos y no hay precio operable", () => {
    expect(fx({ mep: quote(9.99, null, 10.02) }).mep).toMatchObject({
      status: "ok",
      basis: "ultimo",
      implied: 15_005 / 10.02,
      buyUsd: null,
      sellUsd: null,
    });
  });

  it("un libro cruzado tampoco sirve de precio", () => {
    expect(fx({ mep: quote(10.2, 10, 10.02) }).mep).toMatchObject({ basis: "ultimo", implied: 15_005 / 10.02, buyUsd: null });
  });

  it("con la rueda cerrada y puntas sueltas en una sola especie, van los últimos en las dos", () => {
    const wide = { mep: quote(9, 12, 10.02) };
    expect(fx(wide, "CLOSED").mep).toMatchObject({ basis: "ultimo", implied: 15_005 / 10.02 });
    // En rueda, esas puntas son las que hay.
    expect(fx(wide, "OPEN").mep).toMatchObject({ basis: "mid", implied: 15_000 / 10.5 });
    expect(fx({}, "CLOSED").mep.basis).toBe("mid");
  });
});

describe("cuándo no hay comparación", () => {
  const EMPTY = { implied: null, basis: null, vsReferencePct: null, buyUsd: null, sellUsd: null };

  it("con pocas operaciones en cualquiera de las dos no muestra ningún número", () => {
    const few = MIN_SPECIES_OPERATIONS - 1;
    expect(fx({ mep: { ...MEP, operations: few } }).mep).toEqual({ status: "pocas-operaciones", ...EMPTY });
    expect(fx({ ars: { ...ARS, operations: few } }).mep).toEqual({ status: "pocas-operaciones", ...EMPTY });
    expect(fx({ mep: { ...MEP, operations: MIN_SPECIES_OPERATIONS } }).mep.status).toBe("ok");
  });

  it("si la fuente no informa las operaciones, no se da por operado", () => {
    expect(fx({ mep: { ...MEP, operations: null } }).mep).toEqual({ status: "pocas-operaciones", ...EMPTY });
  });

  it("lo que pasa en el cable no toca al MEP", () => {
    const { mep, ccl } = fx({ ccl: null });
    expect(ccl).toEqual({ status: "sin-especie", ...EMPTY });
    expect(mep.status).toBe("ok");
  });

  it("una especie que nunca operó no tiene precio: no se compara la única punta contra el último de la otra", () => {
    expect(fx({ mep: quote(null, null, null, 0) }).mep).toEqual({ status: "sin-precio", ...EMPTY });
    expect(fx({ mep: quote(9.99, null, null) }).mep.status).toBe("sin-precio");
  });
});
