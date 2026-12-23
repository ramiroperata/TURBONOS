import { addDays, format, parseISO } from "date-fns";
import { fetchSourceJson, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { MacroPoint } from "@/types/macro";

/**
 * Cotizaciones de monedas del BCRA. Publica cuántos dólares vale cada una; acá va al revés, cuántas
 * hacen falta para un dólar, que es como se cotiza el yuan.
 */
const SOURCE = "El BCRA";
const BASE_URL = "https://api.bcra.gob.ar/estadisticascambiarias/v1.0/Cotizaciones";
/** La API no manda más filas por pedido, y no sabe pasar de página. */
const PAGE = 1000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Ascendente por fecha. */
export function parseCurrencyPoints(json: unknown): MacroPoint[] {
  const rows = (json as { results?: unknown } | null)?.results;
  if (!Array.isArray(rows)) return [];
  const byDate = new Map<string, number>();
  for (const row of rows as Array<{ fecha?: unknown; detalle?: Array<{ tipoPase?: unknown }> } | null>) {
    const date = typeof row?.fecha === "string" ? row.fecha.slice(0, 10) : "";
    const usd = row?.detalle?.[0]?.tipoPase;
    if (ISO_DATE.test(date) && typeof usd === "number" && usd > 0) byDate.set(date, Math.round(1e4 / usd) / 1e4);
  }
  return [...byDate].sort(([a], [b]) => a.localeCompare(b));
}

/** Historia de una moneda. `hasta` no puede ser posterior a hoy: el BCRA contesta con un error. */
export async function fetchCurrencyPoints(
  code: string,
  { desde, hasta, revalidateSec }: { desde: string; hasta: string; revalidateSec: number },
  breaker: SourceBreaker
): Promise<MacroPoint[]> {
  let points: MacroPoint[] = [];
  for (let until = hasta; until >= desde; ) {
    const url = `${BASE_URL}/${code}?fechadesde=${desde}&fechahasta=${until}&limit=${PAGE}`;
    const page = parseCurrencyPoints(await fetchSourceJson(url, SOURCE, breaker, { next: { revalidate: revalidateSec } }));
    points = [...page, ...points];
    if (page.length < PAGE) break;
    // Manda las más nuevas: la página que sigue termina el día anterior a la primera que llegó.
    until = format(addDays(parseISO(page[0][0]), -1), "yyyy-MM-dd");
  }
  if (points.length === 0) throw new SourceError(`${SOURCE} no trajo la cotización`, false);
  return points;
}
