import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MACRO_CATALOG } from "@/data/macro/catalog";
import type { MacroBoardResponse } from "@/types/macro";
import { createMacroSources } from "./helpers/macroSources";

const KV_URL = "https://kv.example";
/** Lo que la ruta deja para después de responder. */
const pending: Array<() => Promise<void>> = [];

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => pending.push(task),
}));

let sources: ReturnType<typeof createMacroSources>;
let kvWrites: string[][];
let kvDown: boolean;

beforeEach(() => {
  vi.resetModules(); // el tablero vive en la instancia: cada test arranca con una nueva
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T23:40:00Z"));
  vi.stubEnv("KV_REST_API_URL", KV_URL);
  vi.stubEnv("KV_REST_API_TOKEN", "t");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  pending.length = 0;
  kvWrites = [];
  kvDown = false;
  sources = createMacroSources();
  const fetchSources = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit & { body?: string }) => {
    if (url !== KV_URL) return fetchSources(url, init);
    if (kvDown) return new Response("", { status: 500 });
    const command = JSON.parse(init!.body!) as string[];
    if (command[0] === "HSET") kvWrites.push(command);
    return Response.json({ result: [] });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("/api/macro/board", () => {
  const get = async () => {
    const { GET } = await import("@/app/api/macro/board/route");
    const res = await GET(new Request("https://x/api/macro/board"));
    return { status: res.status, cache: res.headers.get("cache-control"), board: (await res.json()) as MacroBoardResponse };
  };

  it("responde con todas las series y guarda lo nuevo después de contestar", async () => {
    const { status, cache, board } = await get();
    expect(status).toBe(200);
    expect(cache).toBe("public, s-maxage=300, stale-while-revalidate=300");
    expect(board.complete).toBe(true);
    expect(Object.keys(board.series)).toHaveLength(MACRO_CATALOG.length);

    expect(kvWrites).toEqual([]);
    expect(pending).toHaveLength(1);
    await pending[0]();
    expect(kvWrites.map((c) => c[1])).toEqual(["turbonos:macro:v1:series"]);
  });

  it("si Redis falla al guardar, sólo lo anota", async () => {
    await get();
    kvDown = true;
    await expect(pending[0]()).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith("[macro] No se pudo guardar lo nuevo:", expect.stringContaining("HTTP 500"));
  });

  it("con el BCRA caído vuelve a probar pronto y muestra lo que sí llegó", async () => {
    sources.override = (url) => (url.hostname.endsWith("bcra.gob.ar") ? new Response("", { status: 503 }) : undefined);
    const { status, cache, board } = await get();
    expect(status).toBe(200);
    expect(cache).toBe("public, s-maxage=30, stale-while-revalidate=300");
    expect(board.complete).toBe(false);
    expect(board.series["riesgo-pais"].origin).toBe("vivo");
    expect(board.series.reservas).toMatchObject({ origin: "sin datos", points: [] });
  });

  it("sin ningún dato responde 503 y no lo deja en caché", async () => {
    sources.down = true;
    const { status, cache } = await get();
    expect(status).toBe(503);
    expect(cache).toBe("no-store");
  });
});

describe("/api/macro/series/[id]", () => {
  const get = async (id: string, query = "") => {
    const { GET } = await import("@/app/api/macro/series/[id]/route");
    return GET(new Request(`https://x/api/macro/series/${id}${query}`), { params: Promise.resolve({ id }) });
  };

  it("devuelve la historia con su unidad y su fuente", async () => {
    const res = await get("compras-bcra");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ id: "compras-bcra", unit: "USD_M", frequency: "D", source: { name: "BCRA, serie 78" } });
    expect(body.points.at(-1)).toEqual(["2026-12-17", 36.05]);
  });

  it("en CSV baja un archivo con la última fecha en el nombre", async () => {
    const res = await get("reservas", "?formato=csv");
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="turbonos_reservas_2026-12-18.csv"');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // Excel lo necesita para leer los acentos
    const lines = new TextDecoder().decode(bytes).split("\r\n");
    expect([lines[0], lines.at(-1)]).toEqual(["fecha,reservas_usd_millones", "2026-12-18,51833"]);
  });

  it("dice qué pasó cuando no puede, y no lo deja en caché", async () => {
    const missing = await get("inventada");
    expect([missing.status, await missing.json()]).toEqual([404, { error: "No existe esa serie" }]);

    sources.down = true;
    const down = await get("reservas", "?formato=csv");
    expect([down.status, await down.json()]).toEqual([502, { error: "El BCRA no responde" }]);
    expect(down.headers.get("cache-control")).toBe("no-store");
  });
});
