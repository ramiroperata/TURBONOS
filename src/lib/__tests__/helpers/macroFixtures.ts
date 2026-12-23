import { readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import type { WholeFileId } from "@/lib/macro/sources/files/parsers";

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

export const FILE_FIXTURES: Record<WholeFileId, () => Buffer> = {
  "indec-ipc": () => readFixture("ipc_divisiones.csv"),
  "indec-emae": () => readFixture("emae.xls.gz"),
  "indec-ica": () => readFixture("balanza.xls.gz"),
  "bcra-rem": () => readFixture("rem.xlsx"),
};
export const WHOLE_FILE_IDS = Object.keys(FILE_FIXTURES) as WholeFileId[];

/** Planillas de reservas enteras. La de enero salió de Excel y la de junio se imprimió a PDF: adentro son distintas. */
export const readTemplatePdf = (month: "2026-01" | "2026-06") => new Uint8Array(readFixture(`planilla_${month}.pdf.gz`));
