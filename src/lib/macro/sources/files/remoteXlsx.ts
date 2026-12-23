import type { Grid } from "@/lib/macro/sources/files/xls";
import { entrySpan, inflateEntry, readSheet, readZipDirectory, sheetPath, SHARED_STRINGS, WORKBOOK, WORKBOOK_RELS } from "@/lib/macro/sources/files/xlsx";
import { FILE_START_TIMEOUT_MS, fetchFromSource, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";

/**
 * Lee una hoja de un .xlsx pesado sin bajarlo entero. Un .xlsx es un .zip: el índice está al final y
 * dice dónde empieza cada parte, así que alcanza con pedir el final y después sólo las partes que
 * hacen falta. Del balance cambiario del BCRA se bajan unos 320 KB en vez de 18 MB.
 */
const TAIL_BYTES = 64 * 1024;

export interface RemoteSheet {
  grid: Grid;
  etag: string | null;
}

export async function fetchRemoteXlsxSheet(
  url: string,
  sheetName: string,
  source: string,
  breaker: SourceBreaker,
  { etag, timeoutMs }: { etag: string | null; timeoutMs: number }
): Promise<RemoteSheet | "sin cambios"> {
  const request = <T>(headers: Record<string, string>, read: (res: Response) => Promise<T>) =>
    fetchFromSource(url, source, breaker, { cache: "no-store", headers }, read, timeoutMs, FILE_START_TIMEOUT_MS);
  /** Si el servidor no manda sólo la parte pedida, el resto son 18 MB: no se leen. */
  const partOf = async (res: Response): Promise<Buffer> => {
    if (res.status !== 206) {
      await res.body?.cancel();
      throw new SourceError(`${source} no deja leer el archivo por partes`, false);
    }
    return Buffer.from(await res.arrayBuffer());
  };

  const tail = await request({ Range: `bytes=-${TAIL_BYTES}`, ...(etag ? { "If-None-Match": etag } : {}) }, async (res) => {
    if (res.status === 304) return null;
    const bytes = await partOf(res);
    const total = Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1]);
    if (!Number.isInteger(total)) throw new SourceError(`${source} no dice cuánto pesa el archivo`, false);
    return { bytes, start: total - bytes.length, etag: res.headers.get("etag") };
  });
  if (tail === null) return "sin cambios";

  const directory = readZipDirectory(tail.bytes, tail.start);
  const readEntry = async (name: string): Promise<string | null> => {
    const entry = directory.get(name);
    if (!entry) return null;
    const [from, to] = entrySpan(entry);
    // Con If-Range, si el archivo cambió entre un pedido y otro no se mezclan las dos versiones.
    const headers = { Range: `bytes=${from}-${to - 1}`, ...(tail.etag ? { "If-Range": tail.etag } : {}) };
    return inflateEntry(await request(headers, partOf), entry).toString("utf8");
  };
  const [workbook, relations, strings] = await Promise.all([WORKBOOK, WORKBOOK_RELS, SHARED_STRINGS].map(readEntry));
  const sheet = await readEntry(sheetPath(workbook, relations, sheetName));
  if (sheet === null) throw new Error(`El .xlsx no trae la hoja "${sheetName}"`);
  return { grid: readSheet(sheet, strings), etag: tail.etag };
}
