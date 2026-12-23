import { readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import type { MacroFileId } from "@/types/macro";

/**
 * Archivos y páginas reales, bajados el 22/12/2026. El EMAE y la balanza van enteros; el IPC, el REM
 * y los calendarios, recortados sin tocar los números ni el armado.
 */
const DIR = path.join(import.meta.dirname, "../fixtures/macro");

export const readFixture = (name: string): Buffer => {
  const file = readFileSync(path.join(DIR, name));
  return name.endsWith(".gz") ? gunzipSync(file) : file;
};
export const readPage = (name: string): string => readFixture(`${name}.html`).toString("utf8");

export const FILE_FIXTURES: Record<MacroFileId, () => Buffer> = {
  "indec-ipc": () => readFixture("ipc_divisiones.csv"),
  "indec-emae": () => readFixture("emae.xls.gz"),
  "indec-ica": () => readFixture("balanza.xls.gz"),
  "bcra-rem": () => readFixture("rem.xlsx"),
};
