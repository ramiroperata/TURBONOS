import { vi } from "vitest";
import { MACRO_CATALOG, type MacroSeriesId } from "@/data/macro/catalog";
import { loadMacroSeries } from "@/engine/__tests__/helpers/macroFixture";
import type { MacroPoint } from "@/types/macro";

const real = loadMacroSeries();
const byKey = new Map(MACRO_CATALOG.map((d) => [`${d.source}:${d.sourceKey}`, d.id]));

/** Fuentes simuladas con las series reales. `override` reemplaza la respuesta de una dirección. */
export function createMacroSources() {
  const data = structuredClone(real) as Record<MacroSeriesId, MacroPoint[]>;
  // Fuera del tablero: alcanza con que el listado informe un último dato.
  for (const def of MACRO_CATALOG) if (!def.onBoard) data[def.id] = [["2026-12-18", 100]];
  const state = {
    data,
    down: false,
    calls: [] as string[],
    override: (() => undefined) as (url: URL) => Response | Promise<Response> | undefined,
  };
  const fetchMock = vi.fn(async (input: string) => {
    const url = new URL(input);
    state.calls.push(url.pathname + url.search);
    if (state.down) throw new TypeError("fetch failed");
    const custom = state.override(url);
    if (custom) return custom;
    if (url.hostname === "api.argentinadatos.com") {
      const rows = data["riesgo-pais"].map(([fecha, valor]) => ({ fecha, valor }));
      return Response.json(url.pathname.endsWith("/ultimo") ? rows.at(-1) : rows);
    }
    const id = url.pathname.match(/monetarias\/(\d+)$/)?.[1];
    if (!id) {
      const offset = Number(url.searchParams.get("offset"));
      const results = MACRO_CATALOG.filter((d) => d.source === "bcra").flatMap((d) => {
        const last = data[d.id].filter(([date]) => date <= "2026-12-22").at(-1);
        return last ? [{ idVariable: Number(d.sourceKey), ultFechaInformada: last[0], ultValorInformado: last[1] }] : [];
      });
      const page = results.filter((r) => (r.idVariable < 1000 ? 0 : 1000) === offset);
      return Response.json({ metadata: { resultset: { count: 2000 } }, results: page });
    }
    const [desde, hasta] = [url.searchParams.get("desde")!, url.searchParams.get("hasta")!];
    const detalle = data[byKey.get(`bcra:${id}`)!]
      .filter(([date]) => date >= desde && date <= hasta)
      .map(([fecha, valor]) => ({ fecha, valor }))
      .reverse(); // la API responde del más nuevo al más viejo
    return Response.json({ metadata: { resultset: { count: detalle.length } }, results: [{ idVariable: Number(id), detalle }] });
  });
  vi.stubGlobal("fetch", fetchMock);
  return state;
}
