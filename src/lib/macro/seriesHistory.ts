import type { MacroCatalogEntry } from "@/data/macro/catalog";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { fetchIndexPoints } from "@/lib/macro/sources/argentinaDatos";
import { fetchBcraPoints } from "@/lib/macro/sources/bcra";
import { fetchCurrencyPoints } from "@/lib/macro/sources/bcraExchange";
import { fetchMacroFile, isFileSource, pointsFromFile } from "@/lib/macro/sources/macroFiles";
import { fetchTreasuryYields, TREASURY_FIRST_YEAR } from "@/lib/macro/sources/treasuryYields";
import { SourceBreaker, SourceError } from "@/lib/macro/sources/sourceFetch";
import type { MacroPoint } from "@/types/macro";

/** Desde cuándo tiene cotizaciones el BCRA. Con una fecha anterior contesta con un error 400. */
const CURRENCY_FIRST_DATE = "1992-01-02";

/**
 * Historia completa, directo de la fuente. Es un pedido del usuario: va sin caché, para que el
 * archivo nunca termine en la fecha de la descarga anterior.
 */
export async function fetchSeriesHistory(def: MacroCatalogEntry): Promise<MacroPoint[]> {
  const breaker = new SourceBreaker();
  if (def.source === "argentinadatos") return fetchIndexPoints(def.sourceKey, breaker);
  if (def.source === "bcra-cambio") {
    return fetchCurrencyPoints(def.sourceKey, { desde: CURRENCY_FIRST_DATE, hasta: getTodayBuenosAiresISO(), revalidateSec: 0 }, breaker);
  }
  if (!isFileSource(def.source)) return fetchFromBcra(def.sourceKey, def, breaker);

  const [file, backup] = await Promise.allSettled([
    def.source === "us-treasury" ? fetchTreasuryYields(breaker, TREASURY_FIRST_YEAR) : fetchMacroFile(def.source, breaker),
    def.backup ? fetchFromBcra(def.backup.sourceKey, def, breaker) : Promise.resolve([]),
  ]);
  const older = backup.status === "fulfilled" ? backup.value : [];
  if (file.status === "rejected") {
    if (older.length === 0) throw file.reason;
    return older;
  }
  if (file.value === "sin cambios") throw new SourceError("El archivo no llegó completo", false);
  // Donde las dos fuentes tienen el dato, manda el archivo.
  return [...new Map([...older, ...pointsFromFile(def, file.value)])].sort(([a], [b]) => a.localeCompare(b));
}

const fetchFromBcra = (id: string, def: MacroCatalogEntry, breaker: SourceBreaker) =>
  fetchBcraPoints(
    Number(id),
    { desde: "1900-01-01", hasta: "2100-12-31", allowsNonPositive: def.allowsNonPositive, revalidateSec: 0 },
    breaker
  );
