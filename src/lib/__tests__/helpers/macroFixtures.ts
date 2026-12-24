import { readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { EXCHANGE_BALANCE_SHEET, FILE_PARSERS, parseExchangeBalance, type FileSeries, type WholeFileId } from "@/lib/macro/sources/files/parsers";
import { readXlsxSheet } from "@/lib/macro/sources/files/xlsx";

/**
 * Archivos y páginas reales, bajados el 22/12/2026. Los .xls del INDEC van enteros; lo demás,
 * recortado sin tocar los números ni el armado.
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
  "indec-aperturas": () => readFixture("ipc_aperturas.csv.gz"),
  "indec-emae-sectores": () => readFixture("emae_sectores.xls.gz"),
  "indec-precios-comercio": () => readFixture("precios_comercio.xls.gz"),
  "bcra-rem": () => readFixture("rem.xlsx"),
  "bcra-itcrm": () => readFixture("tipo_de_cambio_real.xlsx"),
  "bcra-ipmp": () => readFixture("materias_primas.xlsx"),
};
export const WHOLE_FILE_IDS = Object.keys(FILE_FIXTURES) as WholeFileId[];

/** El balance cambiario con sus títulos, desde diciembre de 2020. La app lo lee por partes. */
export const readExchangeFile = () => readFixture("balance_cambiario.xlsx");

/** El informe de Hacienda. El de noviembre trae todos los meses del año; el de diciembre de 2025, sólo ese y el del año anterior. */
export const readFiscalFixture = (month: "2026-11" | "2025-12") => readFixture(`resultado_fiscal_${month}.xlsx`);

let parsed: Record<string, FileSeries> | null = null;

/** Las series que la app lee de cada archivo, menos las planillas de reservas. */
export function parsedFileFixtures(): Record<string, FileSeries> {
  parsed ??= {
    ...Object.fromEntries(WHOLE_FILE_IDS.map((id) => [id, FILE_PARSERS[id](FILE_FIXTURES[id]())])),
    "bcra-cambios": parseExchangeBalance(readXlsxSheet(readExchangeFile(), EXCHANGE_BALANCE_SHEET)),
  };
  return parsed;
}

/** Planillas de reservas enteras. La de enero salió de Excel y la de junio se imprimió a PDF: adentro son distintas. */
export const readTemplatePdf = (month: "2026-01" | "2026-06") => new Uint8Array(readFixture(`planilla_${month}.pdf.gz`));
