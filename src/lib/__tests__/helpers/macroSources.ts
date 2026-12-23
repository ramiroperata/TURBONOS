import { vi } from "vitest";
import { MACRO_CATALOG, MACRO_FILES, reservesTemplateUrl, type MacroSeriesId } from "@/data/macro/catalog";
import { CALENDAR_PAGES } from "@/data/macro/releases";
import { loadMacroSeries } from "@/engine/__tests__/helpers/macroFixture";
import { FILE_PARSERS, type WholeFileId } from "@/lib/macro/sources/files/parsers";
import type { MacroPoint } from "@/types/macro";
import { FILE_FIXTURES, readPage, WHOLE_FILE_IDS } from "./macroFixtures";

const files = Object.fromEntries(WHOLE_FILE_IDS.map((id) => [id, FILE_FIXTURES[id]()])) as Record<WholeFileId, Buffer>;
const parsed = Object.fromEntries(WHOLE_FILE_IDS.map((id) => [id, FILE_PARSERS[id](files[id])]));
const real = loadMacroSeries();
for (const def of MACRO_CATALOG) if (def.source in parsed) real[def.id] = parsed[def.source].get(def.sourceKey) ?? [];
const byKey = new Map(MACRO_CATALOG.map((d) => [`${d.source}:${d.sourceKey}`, d.id]));

/** Páginas de calendario que consulta la app un 22 de diciembre. */
const PAGES = [
  [`${CALENDAR_PAGES.bcra}`, readPage("bcra_calendario")],
  [`${CALENDAR_PAGES.bcraReservas}`, readPage("bcra_planilla")],
  ...["Diciembre-2026", "Enero-2027", "Febrero-2027"].map((m) => [`/mes/${m}/ES`, readPage(`indec_${m}`)]),
];

/** El IPC también está en el BCRA, y desde antes que en el INDEC: serie 27. */
const BCRA_IPC: MacroPoint[] = [
  ["2016-11-30", 1.6],
  ["2016-12-31", 1.2],
  ...real["inflacion-mensual"],
];

/** Fuentes simuladas con las series reales. `override` reemplaza la respuesta de una dirección. */
export function createMacroSources() {
  const data = structuredClone(real) as Record<MacroSeriesId, MacroPoint[]>;
  // Fuera del tablero: alcanza con que el listado informe un último dato.
  for (const def of MACRO_CATALOG) if (!def.onBoard) data[def.id] = [["2026-12-18", 100]];
  const state = {
    data,
    /** Serie 27 del BCRA, que respalda a la inflación del INDEC. */
    bcraIpc: structuredClone(BCRA_IPC),
    /** Archivos que se bajan enteros, con la marca de su versión. */
    files: Object.fromEntries(WHOLE_FILE_IDS.map((id) => [id, { body: files[id], etag: `"${id}-1"` as string | null }])) as Record<
      WholeFileId,
      { body: Buffer; etag: string | null }
    >,
    /** Qué se contestó por cada archivo: 200 si se mandó entero y 304 si no había cambiado. */
    fileAnswers: [] as string[],
    down: false,
    calls: [] as string[],
    override: (() => undefined) as (url: URL) => Response | Promise<Response> | undefined,
  };
  const fetchMock = vi.fn(async (input: string, init?: { headers?: Record<string, string> }) => {
    const url = new URL(input);
    state.calls.push(url.pathname + url.search);
    if (state.down) throw new TypeError("fetch failed");
    const custom = state.override(url);
    if (custom) return custom;
    // La planilla de noviembre salió el 23: el 22 todavía no estaba.
    if (input === reservesTemplateUrl("2026-11")) return new Response("<html></html>", { status: 404 });
    const file = WHOLE_FILE_IDS.find((id) => MACRO_FILES[id].url === input);
    if (file) {
      const { body, etag } = state.files[file];
      const unchanged = etag !== null && init?.headers?.["If-None-Match"] === etag;
      state.fileAnswers.push(`${file} ${unchanged ? 304 : 200}`);
      return unchanged
        ? new Response(null, { status: 304 })
        : new Response(new Uint8Array(body), { headers: { "content-type": "application/octet-stream", ...(etag ? { etag } : {}) } });
    }
    const page = PAGES.find(([address]) => input.endsWith(address));
    if (page) return new Response(page[1], { headers: { "content-type": "text/html; charset=utf-8" } });
    if (url.hostname === "api.argentinadatos.com") {
      const rows = data["riesgo-pais"].map(([fecha, valor]) => ({ fecha, valor }));
      return Response.json(url.pathname.endsWith("/ultimo") ? rows.at(-1) : rows);
    }
    if (url.hostname !== "api.bcra.gob.ar") return new Response("", { status: 404 });
    if (url.pathname.endsWith("/Cotizaciones/CNY")) {
      const [desde, hasta] = [url.searchParams.get("fechadesde")!, url.searchParams.get("fechahasta")!];
      const rows = data.yuan.filter(([date]) => date >= desde && date <= hasta).reverse();
      return Response.json({ results: rows.map(([fecha, value]) => ({ fecha, detalle: [{ codigoMoneda: "CNY", tipoPase: 1 / value }] })) });
    }
    const id = url.pathname.match(/monetarias\/(\d+)$/)?.[1];
    if (!id) {
      const offset = Number(url.searchParams.get("offset"));
      const results = MACRO_CATALOG.filter((d) => d.source === "bcra").flatMap((d) => {
        const last = data[d.id].filter(([date]) => date <= "2026-12-22").at(-1);
        return last ? [{ idVariable: Number(d.sourceKey), ultFechaInformada: last[0], ultValorInformado: last[1] }] : [];
      });
      const ipc = state.bcraIpc.at(-1);
      if (ipc) results.push({ idVariable: 27, ultFechaInformada: ipc[0], ultValorInformado: ipc[1] });
      const page = results.filter((r) => (r.idVariable < 1000 ? 0 : 1000) === offset);
      return Response.json({ metadata: { resultset: { count: 2000 } }, results: page });
    }
    const [desde, hasta] = [url.searchParams.get("desde")!, url.searchParams.get("hasta")!];
    const detalle = (id === "27" ? state.bcraIpc : data[byKey.get(`bcra:${id}`)!])
      .filter(([date]) => date >= desde && date <= hasta)
      .map(([fecha, valor]) => ({ fecha, valor }))
      .reverse(); // la API responde del más nuevo al más viejo
    return Response.json({ metadata: { resultset: { count: detalle.length } }, results: [{ idVariable: Number(id), detalle }] });
  });
  vi.stubGlobal("fetch", fetchMock);
  return state;
}
