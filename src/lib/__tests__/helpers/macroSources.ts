import { vi } from "vitest";
import { MACRO_CATALOG, MACRO_FILES, reservesTemplateUrl, type MacroSeriesId } from "@/data/macro/catalog";
import { CALENDAR_PAGES } from "@/data/macro/releases";
import { loadMacroSeries } from "@/engine/__tests__/helpers/macroFixture";
import type { WholeFileId } from "@/lib/macro/sources/files/parsers";
import type { MacroPoint } from "@/types/macro";
import { FILE_FIXTURES, parsedFileFixtures, readExchangeFile, readPage, WHOLE_FILE_IDS } from "./macroFixtures";

const files = Object.fromEntries(WHOLE_FILE_IDS.map((id) => [id, FILE_FIXTURES[id]()])) as Record<WholeFileId, Buffer>;
const exchangeFile = readExchangeFile();
const parsed = parsedFileFixtures();
const real = loadMacroSeries();
for (const def of MACRO_CATALOG) if (def.source in parsed) real[def.id] = parsed[def.source].get(def.sourceKey) ?? [];

/** Un servidor que manda sólo los bytes pedidos, como el del BCRA. */
function answerRange(body: Buffer, etag: string, headers: Record<string, string>): Response {
  if (headers["If-None-Match"] === etag) return new Response(null, { status: 304 });
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(headers.Range ?? "") ?? [];
  if (to === undefined || (headers["If-Range"] ?? etag) !== etag) return new Response(new Uint8Array(body), { headers: { etag } });
  const start = from === "" ? Math.max(0, body.length - Number(to)) : Number(from);
  const end = from === "" ? body.length : Math.min(body.length, Number(to) + 1);
  return new Response(new Uint8Array(body.subarray(start, end)), {
    status: 206,
    headers: { etag, "content-range": `bytes ${start}-${end - 1}/${body.length}` },
  });
}
const byKey = new Map(MACRO_CATALOG.map((d) => [`${d.source}:${d.sourceKey}`, d.id]));

/** El llamado a la licitación del 11 de diciembre de 2026. */
export const AUCTION_CALL_URL = "https://www.argentina.gob.ar/noticias/llamado-licitacion-de-instrumentos-del-tesoro-nacional-denominados-en-pesos-y-en-dolares-18";

/** Páginas de calendario que consulta la app un 22 de diciembre. */
const PAGES = [
  [CALENDAR_PAGES.tesoro, readPage("tesoro_noticias")],
  [AUCTION_CALL_URL, readPage("tesoro_llamado_18")],
  // El resultado de noviembre ya está en el repositorio: alcanza con el listado.
  [MACRO_FILES["hacienda-imig"].url, readPage("hacienda_noticias")],
  [CALENDAR_PAGES.hacienda, readPage("hacienda_calendario")],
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

/** El archivo de un año del Tesoro de EE.UU., con lo más nuevo arriba. Los otros plazos no importan. */
function treasuryCsv(data: Record<MacroSeriesId, MacroPoint[]>, year: string): string {
  const twos = new Map(data["treasury-2"]);
  const rows = data["treasury-10"].filter(([date]) => date.startsWith(year)).reverse();
  return [
    `Date,"6 Mo","1 Yr","2 Yr","10 Yr","30 Yr"`,
    ...rows.map(([date, ten]) => `${date.slice(5, 7)}/${date.slice(8)}/${year},4,4,${twos.get(date) ?? ""},${ten},5`),
  ].join("\n");
}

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
    /** El balance cambiario, que se lee por partes, y los bytes que se mandaron. */
    exchange: { body: exchangeFile, etag: '"cambios-1"', acceptsRanges: true, sentBytes: 0 },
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
    // La de noviembre ya está en el repositorio. Se vuelve a pedir y, si el BCRA no la tiene, vale la guardada.
    if (input === reservesTemplateUrl("2026-11")) return new Response("<html></html>", { status: 404 });
    if (input === MACRO_FILES["bcra-cambios"].url) {
      const { body, etag, acceptsRanges } = state.exchange;
      const res = answerRange(body, etag, acceptsRanges ? (init?.headers ?? {}) : {});
      state.exchange.sentBytes += res.status === 206 ? Number((await res.clone().arrayBuffer()).byteLength) : 0;
      return res;
    }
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
    if (url.hostname === "home.treasury.gov") return new Response(treasuryCsv(data, url.searchParams.get("field_tdr_date_value")!));
    if (url.hostname !== "api.bcra.gob.ar") return new Response("", { status: 404 });
    const currency = url.pathname.match(/\/Cotizaciones\/(\w+)$/)?.[1];
    if (currency) {
      const [desde, hasta] = [url.searchParams.get("fechadesde")!, url.searchParams.get("fechahasta")!];
      const rows = data[byKey.get(`bcra-cambio:${currency}`)!].filter(([date]) => date >= desde && date <= hasta).reverse();
      return Response.json({ results: rows.map(([fecha, value]) => ({ fecha, detalle: [{ codigoMoneda: currency, tipoPase: 1 / value }] })) });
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
