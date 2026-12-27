/**
 * Mora y rentabilidad mensuales de los bancos que cotizan, según el BCRA. Son del banco, no del holding: el ROE de
 * Grupo Galicia sale de su balance (engine/equity/bankMetrics.ts) y no se compara con el de Banco Galicia.
 * Módulo puro: la descarga la hace `npm run banks:update`.
 */
import bankData from "@/data/equity/bank_indicators.json";

export interface BankMonth {
  /** AAAA-MM. */
  month: string;
  /** Financiaciones al sector privado en situación irregular (3 a 5), en %. */
  irregularPct: number | null;
  irregularConsumerPct: number | null;
  irregularCommercialPct: number | null;
  /** Previsiones sobre cartera irregular, en %. */
  coveragePct: number | null;
  /** Rendimiento anual del patrimonio y del activo del banco, en %. */
  roePct: number | null;
  roaPct: number | null;
}
type Indicator = Exclude<keyof BankMonth, "month">;

export interface BankIndicatorsFile {
  _metadata: { description: string; source: string; url: string; asOf: string; notes: string[] };
  /** El total del sistema: el BCRA no lo publica en el JSON por banco. */
  system: BankMonth[];
  banks: Record<string, { bcraCode: string; name: string; months: BankMonth[] }>;
}

export const BANK_INDICATORS = bankData as BankIndicatorsFile;

/** El código con que empieza el título de cada indicador en el informe del BCRA. */
const BCRA_CODES: Record<Indicator, string> = {
  irregularPct: "A11",
  irregularConsumerPct: "A16",
  irregularCommercialPct: "A17",
  coveragePct: "A14",
  roePct: "R1",
  roaPct: "RG1",
};
const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "set", "oct", "nov", "dic"];
/** Con esto el BCRA marca que el dato no corresponde. */
const NOT_APPLICABLE = 99999;

export const bankIndicatorsUrl = (bcraCode: string) =>
  `https://www.bcra.gob.ar/api/endpoints/indicadores-economicos.php?action=indicadores&bco=${bcraCode}`;

/** "Set-2026" → "2026-09". null si no es un mes. */
function columnMonth(label: unknown): string | null {
  const match = /^([a-z]{3})\w*-(\d{4})$/i.exec(String(label ?? "").trim());
  const index = match ? MONTHS.indexOf(match[1].toLowerCase().replace("sep", "set")) : -1;
  return match && index >= 0 ? `${match[2]}-${String(index + 1).padStart(2, "0")}` : null;
}

/** Sin cartera irregular, las previsiones sobre ella no dicen nada. */
export function toBankMonth(month: string, read: (code: string) => unknown): BankMonth {
  const value = (code: string) => {
    const raw = read(code);
    return typeof raw === "number" && Number.isFinite(raw) && raw !== NOT_APPLICABLE ? raw : null;
  };
  const row = Object.fromEntries(Object.entries(BCRA_CODES).map(([key, code]) => [key, value(code)])) as Record<Indicator, number | null>;
  return { month, ...row, coveragePct: row.irregularPct ? row.coveragePct : null };
}

/** Las cinco columnas del JSON del BCRA, una por mes. Lanza si cambió el formato: no se adivina. */
export function parseBankIndicators(payload: unknown): { name: string; months: BankMonth[] } {
  const { success, en_nombre, columnas, secciones } = (payload ?? {}) as {
    success?: boolean;
    en_nombre?: string;
    columnas?: Record<string, unknown>;
    secciones?: Record<string, Array<Record<string, unknown>>>;
  };
  if (!success || !columnas || !secciones || !en_nombre) throw new Error("el BCRA no devolvió los indicadores del banco");
  const rows = new Map(Object.values(secciones).flat().map((row) => [String(row.in_titulo).split("-")[0].trim(), row]));
  const absent = Object.values(BCRA_CODES).filter((code) => !rows.has(code));
  if (absent.length) throw new Error(`faltan indicadores: ${absent.join(", ")}`);
  const months = Object.entries(columnas).map(([column, label]) => {
    const month = columnMonth(label);
    if (!month) throw new Error(`no se reconoce el mes "${label}"`);
    return toBankMonth(month, (code) => rows.get(code)![column.replace("col", "in_c")]);
  });
  return { name: en_nombre.trim(), months };
}

/** El BCRA revisa meses anteriores: vale lo último que publicó. Los más viejos que lo guardado no se agregan. */
export function mergeBankMonths(saved: readonly BankMonth[], next: readonly BankMonth[]): BankMonth[] {
  const first = saved[0]?.month ?? "";
  const byMonth = new Map([...saved, ...next.filter((m) => m.month >= first)].map((m) => [m.month, m]));
  return Array.from(byMonth.values()).sort((a, b) => a.month.localeCompare(b.month));
}

export interface BankIndicators {
  name: string;
  latest: BankMonth;
  yearBefore: BankMonth | null;
  /** El sistema en el mismo mes. null si no está cargado: no se compara con otro mes. */
  system: BankMonth | null;
  months: BankMonth[];
  systemMonths: BankMonth[];
}

/** null: el papel no es de un banco con datos del BCRA. */
export function bankIndicatorsOf(ticker: string, file: BankIndicatorsFile = BANK_INDICATORS): BankIndicators | null {
  const bank = file.banks[ticker];
  const latest = bank?.months.at(-1);
  if (!latest) return null;
  const yearBefore = `${Number(latest.month.slice(0, 4)) - 1}${latest.month.slice(4)}`;
  return {
    name: bank.name,
    latest,
    yearBefore: bank.months.find((m) => m.month === yearBefore) ?? null,
    system: file.system.find((m) => m.month === latest.month) ?? null,
    months: bank.months,
    systemMonths: file.system,
  };
}
