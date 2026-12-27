import { MAX_BYTES, readCsv } from "@/lib/portfolio/csvTable";
import type { NamedTable } from "@/lib/portfolio/xlsxTable";
import type { ImportAdapterId } from "@/types/portfolioV2";

/** El archivo que se elige para importar: qué es, sus hojas y su huella. Se lee en el navegador y no se sube. */

export interface ImportFile {
  name: string;
  /** SHA-256 del contenido: reconoce el mismo archivo aunque cambie de nombre. */
  hash: string;
  sheets: NamedTable[];
}

const isZip = (bytes: Uint8Array): boolean => bytes[0] === 0x50 && bytes[1] === 0x4b;

async function hashOf(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function openImportFile(name: string, bytes: Uint8Array): Promise<{ ok: true; file: ImportFile } | { ok: false; problem: string }> {
  if (isZip(bytes)) {
    if (bytes.length > MAX_BYTES) return { ok: false, problem: "El archivo pesa más de 5 MB: no parece una cartera." };
    // El lector de planillas se baja recién cuando hace falta.
    const { readXlsx } = await import("@/lib/portfolio/xlsxTable");
    const { sheets, problem } = await readXlsx(bytes);
    return problem ? { ok: false, problem } : { ok: true, file: { name, hash: await hashOf(bytes), sheets } };
  }
  const table = readCsv(bytes);
  return table.problem ? { ok: false, problem: table.problem } : { ok: true, file: { name, hash: await hashOf(bytes), sheets: [{ name, table }] } };
}

export type ImportSource = "cocos" | "iol" | "balanz" | "bmb" | "ppi" | "other";

/**
 * De qué broker viene el archivo. Ninguno está validado: hace falta un extracto real y anonimizado de cada uno.
 * Mientras tanto todos pasan por el mismo lector, que busca las columnas por sinónimos y deja corregirlas.
 */
export const IMPORT_SOURCES: ReadonlyArray<{ value: ImportSource; label: string; adapterId: ImportAdapterId; isValidated: boolean }> = [
  { value: "cocos", label: "Cocos", adapterId: "cocos_csv", isValidated: false },
  { value: "iol", label: "IOL", adapterId: "iol_xlsx", isValidated: false },
  { value: "balanz", label: "Balanz", adapterId: "balanz_xlsx", isValidated: false },
  { value: "bmb", label: "BMB", adapterId: "bmb_csv", isValidated: false },
  { value: "ppi", label: "PPI", adapterId: "generic_table", isValidated: false },
  { value: "other", label: "Otro", adapterId: "generic_table", isValidated: false },
];
