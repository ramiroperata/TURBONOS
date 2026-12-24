import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureCalendar, loadCalendar } from "@/lib/calendar/calendarFeed";
import type { CalendarBackend } from "@/lib/calendar/calendarStore";
import { holidaysUrl, parseOfficialHolidays, parseUsAuctions } from "@/lib/calendar/sources";
import { SourceBreaker } from "@/lib/macro/sources/sourceFetch";

/** Recorte con la forma de Tentative-Auction-Schedule.xml y del JSON de feriados. Las fechas del puente son inventadas para la prueba. */
const auction = (term: string, date: string, extra = "") => `<AuctionCalendarDate>
  <SecurityTermWeekYear>${term}</SecurityTermWeekYear><ReOpeningIndicator>Y</ReOpeningIndicator><TIPS>${extra === "TIPS" ? "Y" : "N"}</TIPS><FloatingRate>N</FloatingRate>
  <AnnouncementDate>2027-01-07</AnnouncementDate><AuctionDate>${date}</AuctionDate><SettlementDate>2027-01-15</SettlementDate></AuctionCalendarDate>`;
const xml = (...rows: string[]) => `<AuctionCalendar><EndDate>2027-05-01</EndDate>${rows.join("")}</AuctionCalendar>`;
const holiday = (startDate: string, name: string, value: string) => ({ item: { startDate, name, additionalProperty: { value } } });
const holidays = (...items: unknown[]) => ({ mainEntity: { itemListElement: items } });

describe("Lectores", () => {
  it("toma las notas a 10 y los bonos a 30 a tasa fija", () => {
    const parsed = parseUsAuctions(xml(auction("10-Year", "2027-01-12"), auction("10-Year", "2027-01-21", "TIPS"), auction("3-Year", "2027-01-11"), auction("30-Year", "2027-01-13")))!;
    expect(parsed.auctions.map((a) => `${a.term} ${a.date}`)).toEqual(["10-Year 2027-01-12", "30-Year 2027-01-13"]);
    expect(parsed.until).toBe("2027-05-01");
    expect(parseUsAuctions("<html>Error</html>")).toBeNull();
  });

  it("lee los feriados y descarta lo que no entiende", () => {
    expect(parseOfficialHolidays(holidays(holiday("2027-06-18", " Puente ", "turistico"), holiday("mal", "x", "turistico"), null))).toEqual([{ date: "2027-06-18", type: "turistico", name: "Puente" }]);
    expect(parseOfficialHolidays({ otra: "cosa" })).toBeNull();
  });
});

describe("Carga del calendario", () => {
  let stored: string | null;
  let ust: () => Response;
  let nextYear: () => Response;
  const backend: CalendarBackend = { read: async () => stored, write: async (v) => void (stored = v) };
  const now = new Date("2026-12-24T12:00:00Z");

  beforeEach(() => {
    stored = null;
    ust = () => new Response(xml(auction("10-Year", "2027-01-12")));
    nextYear = () => new Response("", { status: 404 });
    // Los cortes por fallas viven en el módulo: acá no tienen que arrastrarse entre pruebas.
    vi.spyOn(SourceBreaker.prototype, "isOpen", "get").mockReturnValue(false);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("home.treasury.gov")) return ust();
        if (url === holidaysUrl(2026)) return Response.json(holidays(holiday("2026-12-25", "Navidad", "inamovible")));
        if (url === holidaysUrl(2027)) return nextYear();
        throw new TypeError("fetch failed");
      })
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("con el INDEC, el BCRA y el Tesoro caídos usa lo guardado y lo dice", async () => {
    const { calendar } = await loadCalendar({ backend, now });
    const status = Object.fromEntries(calendar.sources.map((s) => [s.id, s.ok]));
    expect(status).toMatchObject({ indec: false, bcra: false, hacienda: false, tesoro: false, feriados: true, ust: true, byma: null });
    expect(calendar.tracking).toBe(false);
    expect(calendar.events.find((e) => e.id === "macro-ipc-2026-12")!.checkedAt).toHaveLength(10);
    expect(calendar.events.find((e) => e.id === "macro-fiscal-2026-11")).toMatchObject({ date: "2026-12-17", org: "Hacienda" });
    expect(new Set(calendar.events.map((e) => e.id)).size).toBe(calendar.events.length);
    expect(calendar.sources.find((s) => s.id === "feriados")!.note).toContain("Falta el archivo de 2027");
  });

  it("detecta que se corrió una licitación y una caída posterior no la pierde", async () => {
    await (await loadCalendar({ backend, now })).save!();
    ust = () => new Response(xml(auction("10-Year", "2027-01-13")));
    const moved = await loadCalendar({ backend, now });
    expect(moved.changes).toBe(1);
    await moved.save!();
    ust = () => new Response("", { status: 503 });
    const down = await loadCalendar({ backend, now });
    expect(down.calendar.events.find((e) => e.id === "ust-10-2027-01")).toMatchObject({ date: "2027-01-13", history: [{ kind: "FECHA", from: "2027-01-12" }] });
    expect(down.changes).toBe(0);
  });

  it("un puente nuevo aparece como día por confirmar", async () => {
    await (await loadCalendar({ backend, now })).save!();
    nextYear = () => Response.json(holidays(holiday("2027-06-18", "Puente turístico", "turistico")));
    const { calendar, changes } = await loadCalendar({ backend, now });
    expect(calendar.events.find((e) => e.id === "mercado-puente-turistico-2027-06")).toMatchObject({ confirmation: "TENTATIVO", history: [{ kind: "ALTA" }] });
    expect(changes).toBe(1);
  });

  it("si no puede leer lo anterior no detecta cambios ni escribe encima", async () => {
    const broken: CalendarBackend = { read: async () => "{no es json", write: backend.write };
    const { calendar, save } = await loadCalendar({ backend: broken, now });
    expect(save).toBeNull();
    expect(calendar.tracking).toBe(false);
    expect(calendar.events.length).toBeGreaterThan(300);
  });

  it("la captura diaria no lanza aunque no haya dónde guardar", async () => {
    vi.stubEnv("KV_REST_API_URL", "https://kv.example");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    await expect(captureCalendar()).resolves.toMatchObject({ ok: false, totalSources: 6 });
    vi.unstubAllEnvs();
  });
});
