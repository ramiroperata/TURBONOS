/**
 * Actualización de src/data/macro/resultado_fiscal.json: ingresos, gasto y resultado del Sector Público
 * Nacional por mes, desde 2016.
 *
 *   npm run fiscal:update [-- --dry-run]
 *
 * La historia sale de la API de datos.gob.ar, que va unos tres meses atrás, y lo más nuevo, del archivo que
 * publica la Secretaría de Hacienda. La app baja sola los meses que salen después del último guardado, pero
 * sólo mientras sigan en la primera página de noticias: hay que correrlo al menos una vez por año. Donde las
 * dos fuentes traen el mismo mes, tienen que coincidir.
 */
import path from "node:path";
import savedFile from "@/data/macro/resultado_fiscal.json";
import { shiftMonth } from "@/engine/macro/months";
import { fetchNewFiscalMonths } from "@/lib/macro/sources/fiscalResult";
import type { FiscalMonth, FiscalMonths } from "@/lib/macro/sources/files/fiscalReport";
import { DATA_DIR, hasFlag, parseArgs, todayBuenosAires, writeTextFile } from "./cliUtils";

const FILE = path.join(DATA_DIR, "macro", "resultado_fiscal.json");
const FIRST_MONTH = "2016-01";
const API = "https://apis.datos.gob.ar/series/api/series/";
const RESULTS = ["452.3_RESULTADO_RIO_0_M_18_54", "452.3_INTERESES_TOS_0_M_15_62", "452.3_RESULTADO_ERO_0_M_20_25"];
/** La API no publica el total de ingresos, sólo sus partes. */
const REVENUE_PARTS = [
  "452.2_IVA_NETO_RROS_0_T_19_67",
  "452.2_GANANCIASIAS_0_T_9_51",
  "452.2_APORTES_COIAL_0_T_39_29",
  "452.2_DEBITOS_CRTOS_0_T_16_22",
  "452.2_BIENES_PERLES_0_T_17_26",
  "452.2_IMPUESTOS_NOS_0_T_18_87",
  "452.2_DERECHOS_EION_0_T_20_42",
  "452.2_DERECHOS_IION_0_T_20_60",
  "452.2_COMBUSTIBLLES_0_T_12_97",
  "452.2_RESTO_TRIBIOS_0_T_17_0",
  "452.2_FGS_COBRADERO_0_T_53_90",
  "452.2_RESTO_RENTDAD_0_T_22_24",
  "452.2_INGRESOS_NIOS_0_T_23_2",
  "452.2_TRANSFERENTES_0_T_25_22",
  "452.2_RESTO_INGRTES_0_T_25_96",
  "452.2_INGRESOS_CTAL_0_T_16_75",
];
/** El robots.txt de argentina.gob.ar pide diez segundos entre página y página. */
const PAUSE_MS = 10_000;
/** En millones de pesos. */
const TOLERANCE = 1;

const round = (value: number) => Math.round(value * 10) / 10 + 0;

async function fetchHistory(): Promise<FiscalMonths> {
  const url = `${API}?ids=${[...RESULTS, ...REVENUE_PARTS].join(",")}&start_date=${FIRST_MONTH}&limit=1000&format=json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`datos.gob.ar respondió con el error ${res.status}`);
  const { data } = (await res.json()) as { data: Array<[string, ...Array<number | null>]> };
  return Object.fromEntries(
    data.map(([date, ...values]): [string, FiscalMonth] => {
      const month = date.slice(0, 7);
      if (values.some((v) => v === null)) throw new Error(`datos.gob.ar no trae completo ${month}`);
      const [primario, intereses, financiero, ...parts] = values as number[];
      const ingresos = parts.reduce((sum, v) => sum + v, 0);
      if (Math.abs(primario - intereses - financiero) > TOLERANCE) throw new Error(`Las cuentas de ${month} no cierran en datos.gob.ar`);
      return [month, { ingresos: round(ingresos), gasto: round(ingresos - primario), primario: round(primario), intereses: round(intereses), financiero: round(financiero) }];
    })
  );
}

let lastRequest = 0;
async function get<T>(url: string, _revalidate: number, read: (res: Response) => Promise<T>): Promise<T> {
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, lastRequest + PAUSE_MS - Date.now())));
  lastRequest = Date.now();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} respondió con el error ${res.status}`);
  return read(res);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const before = savedFile.months as FiscalMonths;
  const history = await fetchHistory();
  const lastInHistory = Object.keys(history).sort().at(-1)!;
  console.log(`datos.gob.ar: ${Object.keys(history).length} meses, hasta ${lastInHistory}`);
  const report = await fetchNewFiscalMonths(lastInHistory, get);
  console.log(`Hacienda: ${Object.keys(report).sort().join(", ") || "nada más nuevo"}`);

  for (const [month, own] of Object.entries(report)) {
    const other = history[month];
    if (!other) continue;
    for (const key of Object.keys(other) as Array<keyof FiscalMonth>) {
      if (Math.abs(own[key]! - other[key]!) > TOLERANCE) console.log(`${month}, ${key}: Hacienda ${own[key]}, datos.gob.ar ${other[key]}. Queda el de Hacienda.`);
    }
  }
  const after: FiscalMonths = {};
  const last = [...Object.keys(report), lastInHistory].sort().at(-1)!;
  for (let month = FIRST_MONTH; month <= last; month = shiftMonth(month, 1)) {
    // Lo que la API no informa queda de lo ya guardado.
    const row = { ...before[month], ...history[month], ...report[month] };
    if (row.primario === undefined) throw new Error(`Falta ${month}`);
    after[month] = row;
    const old = before[month] ? JSON.stringify(before[month]) : null;
    if (old && old !== JSON.stringify(row)) console.log(`${month}: corregido\n  antes ${old}\n  ahora ${JSON.stringify(row)}`);
  }
  console.log(`${Object.keys(before).length} meses guardados, ${Object.keys(after).length} con lo leído, hasta ${last}.`);
  if (hasFlag(args, "dry-run")) return;
  const rows = Object.entries(after).map(([month, row]) => `    "${month}": ${JSON.stringify(row)}`);
  writeTextFile(FILE, `{\n  "savedOn": "${todayBuenosAires()}",\n  "months": {\n${rows.join(",\n")}\n  }\n}\n`);
  console.log(`Guardado en ${path.relative(process.cwd(), FILE)}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
