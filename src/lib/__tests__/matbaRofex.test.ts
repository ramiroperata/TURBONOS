import { describe, expect, it } from "vitest";
import {
  buildClosingPricesUrl,
  mergeRofexResponse,
  parseClosingPrices,
  parseDlrSymbol,
} from "@/lib/matbaRofex";
import type { RofexApiResponse } from "@/types/turbonos";

const row = (day: string, symbol: string, settlement: number, close = settlement) => ({
  dateTime: `${day}T00:00:00.000Z`,
  symbol,
  settlement: settlement.toFixed(6),
  close: close.toFixed(6),
  product: "DLR",
});

describe("buildClosingPricesUrl", () => {
  it("filtra por DLR y por los últimos días", () => {
    const q = new URL(buildClosingPricesUrl("2027-01-04")).searchParams;
    expect(q.get("product")).toBe("DLR");
    expect(q.get("from")).toBe("2026-12-25");
    expect(q.get("to")).toBe("2027-01-04");
  });
});

describe("parseDlrSymbol", () => {
  it("traduce el nombre de la API al de la app, con el último día hábil del mes", () => {
    expect(parseDlrSymbol("DLR012027")).toEqual({ symbol: "DLR/ENE27", maturityDate: "2027-01-29" });
    expect(parseDlrSymbol("DLR112027")).toEqual({ symbol: "DLR/NOV27", maturityDate: "2027-11-30" });
  });

  it("descarta opciones, otros productos y meses inválidos", () => {
    for (const s of ["DLR122026 Call 1600", "DLR122026 Put 1600", "CRN.CME/FEB20", "DLR132026", null]) {
      expect(parseDlrSymbol(s)).toBeNull();
    }
  });
});

describe("parseClosingPrices", () => {
  const data = [
    row("2026-12-18", "DLR012027", 1665.5),
    row("2026-12-18", "DLR022027", 1696.5),
    row("2026-12-21", "DLR102027", 2057, 0),
    row("2026-12-21", "DLR012027", 1664.5, 1664),
    row("2026-12-21", "DLR122026 Call 1600", 31),
  ];

  it("se queda solo con la última rueda, ordenada por vencimiento", () => {
    const curve = parseClosingPrices({ data, totalEntries: 5 }, "2026-12-22")!;
    expect(curve.date).toBe("2026-12-21");
    expect(curve.futures.map((f) => f.symbol)).toEqual(["DLR/ENE27", "DLR/OCT27"]);
    expect(curve.futures[0]).toMatchObject({ bid: null, ask: null, last: 1664, settlement: 1664.5 });
  });

  it("no depende del orden de las filas", () => {
    expect(parseClosingPrices({ data: [...data].reverse() }, "2026-12-22")).toEqual(
      parseClosingPrices({ data }, "2026-12-22")
    );
  });

  it("sin operaciones (close = 0) usa el ajuste como último", () => {
    const oct = parseClosingPrices({ data }, "2026-12-22")!.futures[1];
    expect(oct.last).toBe(2057);
  });

  it("saca el contrato ya vencido", () => {
    const rows = [row("2026-12-30", "DLR122026", 1630), row("2026-12-30", "DLR012027", 1664)];
    expect(parseClosingPrices({ data: rows }, "2026-12-30")!.futures).toHaveLength(2);
    expect(parseClosingPrices({ data: rows }, "2027-01-04")!.futures.map((f) => f.symbol)).toEqual(["DLR/ENE27"]);
  });

  it("devuelve null si la respuesta viene cortada, vacía o con otra forma", () => {
    expect(parseClosingPrices({ data, totalEntries: 700 }, "2026-12-22")).toBeNull();
    expect(parseClosingPrices({ data: [], totalEntries: 0 }, "2026-12-22")).toBeNull();
    expect(parseClosingPrices({ error: "x" }, "2026-12-22")).toBeNull();
    expect(parseClosingPrices(null, "2026-12-22")).toBeNull();
  });
});

describe("mergeRofexResponse", () => {
  const make = (source: string, spot: number, settlement: number): RofexApiResponse => ({
    source,
    updatedAt: "2026-12-22T12:00:00Z",
    spotA3500: { value: spot, date: "2026-12-21" },
    futuresDate: "2026-12-21",
    futures: [{ symbol: "DLR/ENE27", maturityDate: "2027-01-29", bid: null, ask: null, last: settlement, settlement }],
  });

  it("la curva de respaldo no pisa cierres reales, pero el A3500 sí se actualiza", () => {
    const merged = mergeRofexResponse(make("matbarofex", 1620, 1664.5), make("rofex_defaults", 1625, 1662));
    expect(merged.source).toBe("matbarofex");
    expect(merged.futures[0].settlement).toBe(1664.5);
    expect(merged.spotA3500.value).toBe(1625);
  });

  it("los cierres reales reemplazan al respaldo", () => {
    const next = make("matbarofex", 1625, 1664.5);
    expect(mergeRofexResponse(make("rofex_defaults", 1620, 1662), next)).toBe(next);
  });
});
