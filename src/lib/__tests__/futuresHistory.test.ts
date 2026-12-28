import { afterEach, describe, expect, it, vi } from "vitest";
import { isArgTradingDay } from "@/lib/calendarAR";
import { isA3TradingDay } from "@/lib/futures/a3Calendar";
import { buildContractHistories, mergeContractHistory, saveContractHistories, toContractSeries } from "@/lib/futures/futuresHistory";
import { parseClosingRows, spotOfSession } from "@/lib/matbaRofex";

const row = (day: string, symbol: string, settlement: number, extra: Record<string, unknown> = {}) => ({
  dateTime: `${day}T00:00:00.000Z`, symbol, settlement, close: settlement, high: settlement + 1, low: settlement - 1, volume: 10, openInterest: 100, ...extra,
});

afterEach(() => vi.unstubAllGlobals());

describe("ruedas de A3", () => {
  it("opera el Día del Bancario, y no el 24/12 ni los puentes aunque BYMA abra", () => {
    expect(isA3TradingDay("2026-11-06")).toBe(true);
    for (const day of ["2026-12-24", "2026-12-07", "2026-07-10", "2026-03-23"]) {
      expect(isArgTradingDay(day), day).toBe(true);
      expect(isA3TradingDay(day), day).toBe(false);
    }
    expect(isA3TradingDay("2026-12-23")).toBe(true);
    expect(isA3TradingDay("2026-12-26")).toBe(false);
  });
});

describe("cierres de A3", () => {
  it("lee volumen e interés abierto, y un día sin operaciones no es un precio de cero", () => {
    const rows = parseClosingRows({ data: [row("2026-12-23", "DLR102027", 2035, { close: 0, high: 0, low: 0, volume: 0, openInterest: 12632 }), row("2026-12-23", "DLR122026 Call 1600", 31)] })!;
    expect(rows).toEqual([
      { date: "2026-12-23", symbol: "DLR/OCT27", maturityDate: "2027-10-29", settlement: 2035, close: null, high: null, low: null, volume: 0, openInterest: 12632 },
    ]);
    expect(parseClosingRows({ data: [row("2026-12-23", "DLR012027", 1665, { openInterest: null })] })![0].openInterest).toBeNull();
    expect(parseClosingRows({ data: [], totalEntries: 3 })).toBeNull();
  });

  it("el A3500 es el de la rueda de los futuros, aunque ya haya uno más nuevo", () => {
    const spots = [{ date: "2026-12-28", value: 1631 }, { date: "2026-12-23", value: 1629.2208 }, { date: "2026-12-22", value: 1627.707 }];
    expect(spotOfSession(spots, "2026-12-23")!.value).toBe(1629.2208);
    // El Día del Bancario A3 opera y no hay A3500: vale el anterior, con su fecha.
    expect(spotOfSession(spots, "2026-12-24")!.date).toBe("2026-12-23");
    expect(spotOfSession(spots, "2026-12-01")).toBeNull();
  });
});

describe("histórico por contrato", () => {
  const rows = parseClosingRows({
    data: [row("2024-03-26", "DLR032024", 857), row("2024-03-27", "DLR032024", 857.4167, { openInterest: 0 }), row("2026-12-23", "DLR012027", 1665), row("2026-12-22", "DLR012027", 1664)],
  })!;

  it("agrupa y ordena; un contrato vencido queda con su última rueda como vencimiento", () => {
    const [mar24, jan27] = buildContractHistories(rows, "2026-12-28");
    expect(mar24).toMatchObject({ symbol: "DLR/MAR24", maturityDate: "2024-03-27" });
    expect(jan27.maturityDate).toBe("2027-01-29");
    expect(jan27.sessions.map(([d]) => d)).toEqual(["2026-12-22", "2026-12-23"]);
    expect(toContractSeries(jan27).settlements).toEqual([["2026-12-22", 1664], ["2026-12-23", 1665]]);
  });

  it("al sumar un día conserva lo guardado y toma la corrección de un ajuste", () => {
    const [, stored] = buildContractHistories(rows, "2026-12-28");
    const merged = mergeContractHistory(stored, { ...stored, sessions: [["2026-12-23", 1665.5, null, null, 5, 90], ["2026-12-28", 1667, null, null, 5, 95]] });
    expect(merged.sessions.map(([d, p]) => [d, p])).toEqual([["2026-12-22", 1664], ["2026-12-23", 1665.5], ["2026-12-28", 1667]]);
  });

  it("si no pudo leer lo guardado, no escribe", async () => {
    const commands: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      commands.push(JSON.parse(init.body)[0]);
      return { ok: false, status: 500 };
    });
    await expect(saveContractHistories({ url: "https://kv.test", token: "x" }, buildContractHistories(rows, "2026-12-28"))).rejects.toThrow("HMGET");
    expect(commands).toEqual(["HMGET"]);
  });
});
