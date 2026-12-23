import { describe, expect, it } from "vitest";
import {
  buildBondReaction,
  buildIpcEpisodes,
  countDirections,
  movesAround,
  ordinaryMoves,
  summarizeReaction,
  type ClosePoint,
  type IpcEpisode,
} from "@/engine/macro/releaseReaction";
import { savedEvents } from "@/lib/macro/releaseCalendar";
import type { ReleaseEvent } from "@/types/macro";

/** Días corridos de lunes a viernes, con un precio que se mueve ±0,5% salvo donde se indica. */
function sessions(from: string, count: number, jump: (date: string, index: number) => number = () => 0): ClosePoint[] {
  const out: ClosePoint[] = [];
  let close = 100;
  for (let day = Date.parse(`${from}T12:00:00Z`); out.length < count; day += 864e5) {
    const at = new Date(day);
    if (at.getUTCDay() === 0 || at.getUTCDay() === 6) continue;
    const date = at.toISOString().slice(0, 10);
    close *= 1 + (jump(date, out.length) || (out.length % 2 === 0 ? 0.5 : -0.5)) / 100;
    out.push({ date, close });
  }
  return out;
}
const NO_COUPONS = new Set<string>();
const event = (date: string, period = date.slice(0, 7)): ReleaseEvent => ({ release: "ipc", date, time: "16:00", period });

describe("ventanas alrededor del dato", () => {
  const closes: ClosePoint[] = [
    { date: "2026-03-11", close: 100 },
    { date: "2026-03-12", close: 101 },
    { date: "2026-03-13", close: 99.99 },
    { date: "2026-03-16", close: 105 },
  ];
  it("mide del cierre de ese día al siguiente, o desde el cierre anterior", () => {
    const bond = { closes, couponDays: NO_COUPONS };
    expect(movesAround(bond, [event("2026-03-12")], "siguiente")[0].move).toBeCloseTo(-1, 9);
    expect(movesAround(bond, [event("2026-03-12")], "dos")[0].move).toBeCloseTo(-0.01, 9);
  });

  it("sin el cierre de ese día o del siguiente, no hay movimiento", () => {
    const bond = { closes, couponDays: NO_COUPONS };
    expect(movesAround(bond, [event("2026-03-16"), event("2026-03-14"), event("2026-03-10")], "siguiente")).toEqual([]);
    expect(movesAround(bond, [event("2026-03-11")], "dos")).toEqual([]);
    const gap = [...closes.slice(0, 2), { date: "2026-04-10", close: 120 }];
    expect(movesAround({ closes: gap, couponDays: NO_COUPONS }, [event("2026-03-12")], "siguiente")).toEqual([]);
  });

  it("descarta las ruedas en las que se corta un cupón", () => {
    const bond = { closes, couponDays: new Set(["03-16"]) };
    expect(movesAround(bond, [event("2026-03-12")], "siguiente")).toEqual([]);
    // Del 11 al 12 todavía no hay corte.
    expect(ordinaryMoves(bond, [], "2026-01-01", "siguiente")).toHaveLength(1);
  });
});

describe("contra un día común", () => {
  const closes = sessions("2024-01-01", 600);
  const releases = closes.filter((_, i) => i > 0 && i % 21 === 0).map((c) => event(c.date));

  it("un dato que no mueve nada da una vez lo de siempre", () => {
    const bond = { closes, couponDays: NO_COUPONS };
    const summary = summarizeReaction(movesAround(bond, releases, "siguiente"), ordinaryMoves(bond, releases, closes[0].date, "siguiente"))!;
    expect(summary.releases).toBe(releases.length);
    expect(summary.ratio).toBeCloseTo(1, 1);
    expect(summary.stands).toBe(false);
    expect(summary.byChance[0]).toBeLessThanOrEqual(1);
    expect(summary.byChance[1]).toBeGreaterThanOrEqual(1);
  });

  it("uno que mueve el cuádruple se distingue del azar", () => {
    const after = new Set(closes.filter((_, i) => i > 1 && (i - 1) % 21 === 0).map((c) => c.date));
    const moved = sessions("2024-01-01", 600, (date) => (after.has(date) ? 2 : 0));
    const bond = { closes: moved, couponDays: NO_COUPONS };
    const summary = summarizeReaction(movesAround(bond, releases, "siguiente"), ordinaryMoves(bond, releases, closes[0].date, "siguiente"))!;
    expect(summary.ratio).toBeCloseTo(4, 1);
    expect(summary.stands).toBe(true);
  });

  it("con menos de doce datos no dice nada", () => {
    const bond = { closes, couponDays: NO_COUPONS };
    const few = releases.slice(0, 11);
    expect(summarizeReaction(movesAround(bond, few, "siguiente"), ordinaryMoves(bond, few, closes[0].date, "siguiente"))).toBeNull();
  });
});

describe("episodios del IPC", () => {
  const events = savedEvents();
  const closes = sessions("2023-01-02", 900);
  const bond = buildBondReaction("TX28", { closes, couponDays: NO_COUPONS }, events)!;
  const surprise = (date: string, difference: number) => ({ date, actual: 2 + difference, expected: 2, difference, deviations: null });

  it("usa las fechas del INDEC, y la construcción sale siempre junto con la industria", () => {
    const dates = (id: ReleaseEvent["release"]) => events.filter((e) => e.release === id).map((e) => e.date);
    expect(dates("industria")).toEqual(dates("construccion"));
    expect(bond.until).toBe(closes.at(-1)!.date);
    expect(bond.byWindow.siguiente.byRelease.ipc!.releases).toBeGreaterThan(30);
    expect(buildBondReaction("X", { closes: [], couponDays: NO_COUPONS }, events)).toBeNull();
  });

  it("junta cada sorpresa con el movimiento de su mes, del más nuevo al más viejo", () => {
    const episodes = buildIpcEpisodes([bond], [surprise("2024-01-31", 0.4), surprise("2024-02-29", -0.3), surprise("2031-01-31", 1)], "siguiente");
    expect(episodes.map((e) => e.date)).toEqual(["2024-02-29", "2024-01-31"]);
    const january = events.find((e) => e.release === "ipc" && e.period === "2024-01")!;
    expect(episodes[1].released).toBe(january.date);
    expect(episodes[1].moves.TX28).toBeCloseTo(movesAround({ closes, couponDays: NO_COUPONS }, [january], "siguiente")[0].move, 9);
  });

  it("cuenta para qué lado fue, sin los meses en línea con el REM", () => {
    const base = { ...surprise("2024-01-31", 0), released: "2024-02-14" };
    const episodes: IpcEpisode[] = [
      { ...base, difference: 0.3, moves: { A: 1 } },
      { ...base, difference: 0.2, moves: { A: -1 } },
      { ...base, difference: -0.2, moves: { A: 2 } },
      { ...base, difference: 0, moves: { A: 5 } },
      { ...base, difference: 0.5, moves: {} },
    ];
    expect(countDirections(episodes, "A")).toEqual({ above: { total: 2, rose: 1 }, below: { total: 1, rose: 1 } });
  });
});
