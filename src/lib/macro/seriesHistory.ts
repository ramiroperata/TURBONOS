import type { MacroCatalogEntry } from "@/data/macro/catalog";
import { fetchIndexPoints } from "@/lib/macro/sources/argentinaDatos";
import { fetchBcraPoints } from "@/lib/macro/sources/bcra";
import { SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { MacroPoint } from "@/types/macro";

/**
 * Historia completa, directo de la fuente. Es un pedido del usuario: va sin caché, para que el
 * archivo nunca termine en la fecha de la descarga anterior.
 */
export async function fetchSeriesHistory(def: MacroCatalogEntry): Promise<MacroPoint[]> {
  const breaker = new SourceBreaker();
  if (def.source === "argentinadatos") return fetchIndexPoints(def.sourceKey, breaker);
  return fetchBcraPoints(
    Number(def.sourceKey),
    { desde: "1900-01-01", hasta: "2100-12-31", allowsNonPositive: def.allowsNonPositive, revalidateSec: 0 },
    breaker
  );
}
