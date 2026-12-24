import { MACRO_CATALOG, MACRO_FILES, type MacroCatalogEntry } from "@/data/macro/catalog";
import { EXCHANGE_BALANCE_SHEET, FILE_PARSERS, parseExchangeBalance, type FileSeries } from "@/lib/macro/sources/files/parsers";
import { fetchRemoteXlsxSheet } from "@/lib/macro/sources/files/remoteXlsx";
import { fetchFiscalResult, FISCAL_NAME } from "@/lib/macro/sources/fiscalResult";
import { fetchReservesTemplates } from "@/lib/macro/sources/reservesTemplates";
import { fetchTreasuryYields, TREASURY_NAME } from "@/lib/macro/sources/treasuryYields";
import { FILE_START_TIMEOUT_MS, fetchFromSource, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { MacroFileId, MacroPoint } from "@/types/macro";

/**
 * Archivos con muchas series: se bajan enteros y pesan hasta 3,7 MB. Del balance cambiario, que pesa
 * 18 MB, se baja sólo la hoja que se usa. Cada descarga trae una marca
 * que identifica esa versión; la próxima vez se manda la marca y, si el archivo no cambió, el
 * servidor contesta "sin cambios" sin volver a mandarlo.
 */
const TIMEOUT_MS = 10_000;
/** Subirla cuando cambie lo que se lee de los archivos: obliga a bajarlos de nuevo. */
const PARSER_VERSION = "1";

export const MACRO_FILE_IDS = Object.keys(MACRO_FILES) as MacroFileId[];

export const isFileSource = (source: string): source is MacroFileId => source in MACRO_FILES;

export type FileHost = "indec" | "bcra" | "treasury" | "hacienda";
export const fileHost = (id: MacroFileId): FileHost =>
  id === "us-treasury" ? "treasury" : id === "hacienda-imig" ? "hacienda" : id.startsWith("bcra") ? "bcra" : "indec";
const HOST_NAME: Record<FileHost, string> = { indec: "El INDEC", bcra: "El BCRA", treasury: TREASURY_NAME, hacienda: FISCAL_NAME };

export interface MacroFileSnapshot {
  series: FileSeries;
  /** null si el servidor no mandó con qué identificar la versión. */
  tag: string | null;
}

export type MacroFileAnswer = MacroFileSnapshot | "sin cambios";

export async function fetchMacroFile(id: MacroFileId, breaker: SourceBreaker, knownTag: string | null = null): Promise<MacroFileAnswer> {
  if (id === "bcra-planilla") return fetchReservesTemplates(breaker, knownTag);
  if (id === "us-treasury") return fetchTreasuryYields(breaker);
  if (id === "hacienda-imig") return fetchFiscalResult(breaker);
  const source = HOST_NAME[fileHost(id)];
  const etag = knownTag?.startsWith(`${PARSER_VERSION}|`) ? knownTag.slice(PARSER_VERSION.length + 1) : null;
  const tagOf = (value: string | null) => (value ? `${PARSER_VERSION}|${value}` : null);
  /** Un archivo que llegó y no se puede leer es un cambio de formato, no una caída. */
  const unreadable = (err: unknown): SourceError => {
    if (err instanceof SourceError) return err;
    console.warn(`[macro] ${MACRO_FILES[id].name}:`, String(err));
    return new SourceError(`${source} cambió el formato del archivo`, false);
  };
  if (id === "bcra-cambios") {
    try {
      const sheet = await fetchRemoteXlsxSheet(MACRO_FILES[id].url, EXCHANGE_BALANCE_SHEET, source, breaker, { etag, timeoutMs: TIMEOUT_MS });
      return sheet === "sin cambios" ? sheet : { series: parseExchangeBalance(sheet.grid), tag: tagOf(sheet.etag) };
    } catch (err) {
      throw unreadable(err);
    }
  }
  return fetchFromSource<MacroFileAnswer>(
    MACRO_FILES[id].url,
    source,
    breaker,
    { cache: "no-store", headers: etag ? { "If-None-Match": etag } : {} },
    async (res) => {
      if (res.status === 304) return "sin cambios";
      // Si el archivo no está, el INDEC contesta "todo bien" y manda una página web.
      const body = Buffer.from(await res.arrayBuffer());
      const isPage = (res.headers.get("content-type") ?? "").includes("text/html") || /^\s*<(!doctype|html)/i.test(body.toString("latin1", 0, 64));
      if (isPage) throw new SourceError(`${source} no tiene el archivo donde lo publica siempre`, false);
      try {
        return { series: FILE_PARSERS[id](body), tag: tagOf(res.headers.get("etag")) };
      } catch (err) {
        throw unreadable(err);
      }
    },
    TIMEOUT_MS,
    FILE_START_TIMEOUT_MS
  );
}

/** Los puntos de una serie, sin los ceros que son errores de carga. Lanza si el archivo no la trae. */
export function pointsFromFile(def: Pick<MacroCatalogEntry, "source" | "sourceKey" | "allowsNonPositive">, file: MacroFileSnapshot): MacroPoint[] {
  const points = (file.series.get(def.sourceKey) ?? []).filter(([, value]) => def.allowsNonPositive || value > 0);
  if (points.length === 0) throw new SourceError("El archivo no trae esta serie", false);
  return points;
}

export const seriesInFile = (id: MacroFileId): MacroCatalogEntry[] => MACRO_CATALOG.filter((def) => def.source === id);
