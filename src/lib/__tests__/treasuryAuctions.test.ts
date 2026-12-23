import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import cronograma from "@/data/macro/treasury_calendar.json";
import { isArgBusinessDay } from "@/lib/calendarAR";
import { SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import {
  isAuctionCall,
  isAuctionResult,
  parseAuctionCall,
  parseInstrument,
  parseStockChanges,
  parseTreasuryNews,
} from "@/lib/macro/sources/treasuryPages";
import { loadTreasuryAuctions } from "@/lib/macro/treasuryAuctions";
import { readPage } from "./helpers/macroFixtures";
import { AUCTION_CALL_URL, createMacroSources } from "./helpers/macroSources";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const load = (today: string) => loadTreasuryAuctions(today, new SourceBreaker());

describe("cronograma del año", () => {
  it("trae 23 licitaciones en orden, que se hacen y liquidan en días hábiles", () => {
    expect(cronograma.auctions).toHaveLength(23);
    expect(cronograma.auctions.flat()).toEqual([...cronograma.auctions.flat()].sort());
    for (const [call, tender, settlement] of cronograma.auctions) {
      expect(call < tender && tender < settlement, tender).toBe(true);
      // El llamado del 9/11 no: ese feriado se declaró después de publicar el cronograma.
      expect([tender, settlement].filter((d) => !isArgBusinessDay(d)), tender).toEqual([]);
    }
    expect(cronograma.auctions.at(-1)![1] <= cronograma.until).toBe(true);
  });
});

describe("páginas de la Secretaría de Finanzas", () => {
  it("el listado trae fecha, título y enlace, y se separan llamados de resultados", () => {
    const news = parseTreasuryNews(readPage("tesoro_noticias"))!;
    expect(news).toHaveLength(16);
    expect(news.filter((n) => isAuctionCall(n.title)).map((n) => n.date)[0]).toBe("2026-12-09");
    expect(news.find((n) => isAuctionCall(n.title))!.url).toBe(AUCTION_CALL_URL);
    expect(news.find((n) => isAuctionResult(n.title))!.date).toBe("2026-12-11");
    expect(parseTreasuryNews("<html></html>")).toBeNull();
  });

  it("del llamado salen el día, la hora de cierre, la liquidación y lo que se ofrece", () => {
    const call = parseAuctionCall(readPage("tesoro_llamado_18"), AUCTION_CALL_URL)!;
    expect(call).toMatchObject({ date: "2026-12-11", closes: "15:00", settlement: "2026-12-15", url: AUCTION_CALL_URL });
    expect(call.instruments).toHaveLength(8);
    expect(call.instruments).toContainEqual({ ticker: "TZXY7", family: "CER", maturity: "2027-05-31" });
    // Los nuevos todavía no tienen nombre.
    expect(call.instruments).toContainEqual({ ticker: null, family: "FIXED", maturity: "2027-04-16" });
    expect(parseAuctionCall("<p>Otra noticia</p>", "")).toBeNull();
  });

  it("de un nombre salen el ticker, la familia y el vencimiento", () => {
    expect(parseInstrument("BONO DEL TESORO NACIONAL EN PESOS DUAL CER / TAMAR CON VENCIMIENTO 15 DE DICIEMBRE DE 2028 (TXMD8 – reapertura)")).toEqual({
      ticker: "TXMD8",
      family: "DUAL_CER_TAMAR",
      maturity: "2028-12-15",
    });
    expect(parseInstrument("Total adjudicado")).toBeNull();
  });

  it("un resultado trae el total en circulación, y avisa del renglón que no pudo leer", () => {
    const { changes, unread } = parseStockChanges(readPage("tesoro_resultado_2026-07-29"));
    expect(changes.map((c) => [c.instrument.ticker ?? c.instrument.maturity, c.vnoM])).toEqual([
      ["2026-10-16", 4612305],
      ["2028-01-31", 3467],
      ["D30S6", 1724],
      ["2027-01-15", 911],
      ["AO29", 976],
    ]);
    expect(changes.every((c) => c.kind === "total")).toBe(true);
    // El comunicado parte este nombre en dos celdas.
    expect(unread).toHaveLength(1);
    expect(unread[0]).toContain("TXMD8");
  });

  it("una conversión trae lo emitido y lo rescatado", () => {
    expect(parseStockChanges(readPage("tesoro_conversion_2026-11-17"))).toEqual({
      changes: [
        { instrument: { ticker: "D29E7", family: "DOLLAR_LINKED", maturity: "2027-01-29" }, vnoM: 2875, kind: "emitido" },
        { instrument: { ticker: "D30N6", family: "DOLLAR_LINKED", maturity: "" }, vnoM: 2854, kind: "rescatado" },
      ],
      unread: [],
    });
  });
});

describe("licitaciones de la agenda", () => {
  it("el llamado reemplaza a la fecha del cronograma, con la hora y lo que ofrece", async () => {
    createMacroSources();
    const { events, live, until } = await load("2026-12-10");
    expect(live).toBe(true);
    expect(until).toBe("2026-12-31");
    expect(events.map((e) => [e.date, e.closes, e.instruments.length])).toEqual([["2026-12-11", "15:00", 8]]);
  });

  it("sin llamado queda la fecha oficial, sin hora", async () => {
    createMacroSources();
    const { events } = await load("2026-11-20");
    expect(events.map((e) => [e.date, e.closes])).toContainEqual(["2026-11-26", null]);
  });

  it("si la página no responde o cambia, va el cronograma y se avisa", async () => {
    const sources = createMacroSources();
    sources.down = true;
    expect(await load("2026-12-10")).toMatchObject({ live: false, events: [{ date: "2026-12-11", closes: null, instruments: [] }] });
    sources.down = false;
    sources.override = (url) => (url.href === AUCTION_CALL_URL ? new Response("<p>Sin fechas</p>") : undefined);
    expect(await load("2026-12-10")).toMatchObject({ live: false, events: [{ date: "2026-12-11", closes: null }] });
  });

  it("con el sitio caído no vuelve a esperarlo en cada consulta", async () => {
    const sources = createMacroSources();
    sources.down = true;
    const breaker = new SourceBreaker(1, 600_000);
    for (let i = 0; i < 3; i++) expect((await loadTreasuryAuctions("2026-12-10", breaker)).live).toBe(false);
    expect(sources.calls).toHaveLength(1);
  });

  it("al 23 de diciembre no hay ninguna anunciada", async () => {
    createMacroSources();
    expect(await load("2026-12-23")).toEqual({ events: [], until: "2026-12-31", live: true });
  });
});
