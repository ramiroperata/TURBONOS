import { describe, expect, it } from "vitest";
import bondsData from "@/data/bonds_catalog.json";
import { buildAuctions, buildGlobal, buildReleases } from "@/engine/calendar/events";
import { ipcMonthOf, nextDatedEvents, touchingEvents } from "@/engine/portfolio/dataMovers";
import type { BookHolding, HoldingClass } from "@/types/portfolio";
import type { ReleaseEvent, TreasuryAuction } from "@/types/macro";
import type { BondCatalogItem } from "@/types/turbonos";

/** Con los eventos que arma el calendario de verdad: si cambian sus códigos, esto falla. */
const TODAY = "2027-01-02";
const catalog = bondsData.bonds as unknown as BondCatalogItem[];
const releases: ReleaseEvent[] = [
  { release: "ipc", date: "2027-02-11", time: "16:00", period: "2027-01" },
  { release: "ipc", date: "2027-01-14", time: "16:00", period: "2026-12" },
  { release: "emae", date: "2027-01-05", time: "16:00", period: "2026-11" },
];
const auctions: TreasuryAuction[] = [
  { date: "2027-01-13", settlement: "2027-01-15", closes: null, instruments: [], url: "https://example.com" },
  { date: "2027-01-27", settlement: "2027-01-29", closes: null, instruments: [], url: "https://example.com" },
];
const events = [...buildReleases(releases, TODAY), ...buildAuctions(auctions, TODAY, TODAY), ...buildGlobal({ from: TODAY, until: "2027-12-31" })];
const next = (today = TODAY, lastIpc: string | null = "2026-11", list = events) =>
  nextDatedEvents(list, today, lastIpc).map(({ kind, event }) => [kind, event.date]);

const holding = (holdingClass: HoldingClass, symbol: string, valueArs: number, weightPct: number) =>
  ({ key: symbol, holdingClass, symbol, name: symbol, quantity: 1, valueArs, weightPct }) as BookHolding;
const touch = (holdings: BookHolding[]) => touchingEvents(nextDatedEvents(events, TODAY, "2026-11"), { holdings }, catalog);

describe("próximos datos con fecha", () => {
  it("trae el próximo IPC, la próxima licitación y la próxima Fed, y nada más", () => {
    expect(next()).toEqual([
      ["licitacion", "2027-01-13"],
      ["ipc", "2027-01-14"],
      ["fed", "2027-01-27"],
    ]);
  });

  it("el día del dato sigue a la vista hasta que se publica", () => {
    expect(next("2027-01-14")).toContainEqual(["ipc", "2027-01-14"]);
    expect(next("2027-01-14", "2026-12")).toContainEqual(["ipc", "2027-02-11"]);
    expect(next("2027-01-14", null)).toContainEqual(["ipc", "2027-01-14"]);
  });

  it("no toma lo cancelado ni la reunión de la Fed sin anuncio de tasa", () => {
    const cancelled = events.map((e) => (e.date === "2027-01-13" ? { ...e, confirmation: "CANCELADO" as const } : e));
    expect(next(TODAY, "2026-11", cancelled)).toContainEqual(["licitacion", "2027-01-27"]);
    expect(next("2027-10-01")).toEqual([["fed", "2027-11-17"]]);
  });

  it("lee el mes del IPC", () => {
    expect(nextDatedEvents(events, TODAY, null).map(({ event }) => ipcMonthOf(event))).toEqual([null, "2026-12", null]);
  });
});

describe("a quién toca lo que va sin número", () => {
  it("la licitación toca a los bonos en pesos y la Fed a los que están en dólares y a las acciones", () => {
    const cer = catalog.find((b) => b.type === "CER")!.ticker;
    const list = touch([holding("bond", cer, 30, 30), holding("bond", "GD35", 50, 50), holding("stock", "GGAL", 20, 20)]);
    expect(list.map(({ kind, symbols, weightPct }) => [kind, symbols, weightPct])).toEqual([
      ["licitacion", [cer], 30],
      ["fed", ["GD35", "GGAL"], 70],
    ]);
  });

  it("si no toca nada, no va", () => {
    expect(touch([holding("bond", "GD35", 1, 100)]).map((e) => e.kind)).toEqual(["fed"]);
    expect(touch([holding("cash", "Pesos", 1, 100)])).toEqual([]);
  });
});
