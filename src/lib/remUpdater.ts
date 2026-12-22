import { REM_INPUT_LIMITS, inScenarioRange, isValidMonthKey } from "@/lib/scenarioLimits";
import type { LongTermAssumptions, MonthlyMacroPoint, RemDefaults } from "@/types/turbonos";

/**
 * Actualización y vigencia de src/data/rem_defaults.json (Capa 1 del escenario).
 *
 * Convención única de unidades (JSON y CSV): todo en PORCENTAJE, como en
 * rem_defaults.json. "2.5" significa 2,5% (no 250%); "0.025" se rechaza como
 * probable fracción. Columnas del CSV (con encabezado, separador coma o punto y coma):
 *   month,inflationPct,tamarTnaPct,devalPct        (devaluación mensual en %)
 *   month,inflationPct,tamarTnaPct,fxLevelA3500    (nivel del A3500 a fin de mes)
 * Con niveles, d_m = E_m / E_{m−1} − 1, con E_0 = ancla A3500 vigente (fxA3500Current).
 */

export const REM_MONTHS = 12;

export type RemInputFormat = "json" | "csv";

export interface ParsedRemPath {
  monthly: MonthlyMacroPoint[];
  longTerm?: LongTermAssumptions;
  referenceLabel?: string;
  asOfDate?: string;
  /** Cómo se obtuvo la devaluación. */
  devalSource: "deval" | "fxLevel";
  warnings: string[];
}

export type ParseRemResult = { ok: true; path: ParsedRemPath } | { ok: false; errors: string[] };

interface RawRow {
  month: string;
  inflationPct: number;
  tamarTnaPct: number;
  devalPct?: number;
  fxLevelA3500?: number;
}

/** Redondeo a 4 decimales; normaliza −0 a 0 (un mes sin variación no se escribe "-0"). */
const round4 = (v: number) => Math.round(v * 10000) / 10000 || 0;

/**
 * Umbrales de la heurística de "fracción en vez de porcentaje": si todos los valores
 * (en módulo) quedan por debajo, y alguno no es cero, se rechaza la carga. Un sendero en
 * 0% exacto (todo cero) pasa: es un escenario legítimo de tipo de cambio o precios planos.
 */
const FRACTION_HINT = {
  inflationMonthlyPct: 0.1,
  tamarTNA: 1,
  devalMonthlyPct: 0.05,
} as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function toNumber(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "") return Number(v.trim().replace(",", "."));
  return Number.NaN;
}

function nextMonth(m: string): string {
  const [y, mo] = m.split("-").map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
}

function rowFromRecord(r: Record<string, unknown>): RawRow {
  const pick = (...keys: string[]) => {
    for (const k of keys) if (r[k] !== undefined) return toNumber(r[k]);
    return undefined;
  };
  const deval = pick("devalPct", "devalMonthlyPct");
  const fx = pick("fxLevelA3500");
  return {
    month: typeof r.month === "string" ? r.month.trim() : "",
    inflationPct: pick("inflationPct", "inflationMonthlyPct") ?? Number.NaN,
    tamarTnaPct: pick("tamarTnaPct", "tamarTNA") ?? Number.NaN,
    ...(deval !== undefined ? { devalPct: deval } : {}),
    ...(fx !== undefined ? { fxLevelA3500: fx } : {}),
  };
}

interface ParsedRows {
  rows: RawRow[];
  errors: string[];
  longTerm?: Record<string, unknown>;
  referenceLabel?: string;
  asOfDate?: string;
}

function parseCsvRows(text: string): ParsedRows {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  if (lines.length === 0) return { rows: [], errors: ["El CSV está vacío."] };
  const sep = lines[0].includes(";") ? ";" : ",";
  const header = lines[0].split(sep).map((h) => h.trim());
  const required = ["month", "inflationPct", "tamarTnaPct"];
  const missing = required.filter((h) => !header.includes(h));
  const hasDeval = header.includes("devalPct");
  const hasFx = header.includes("fxLevelA3500");
  const errors: string[] = [];
  if (missing.length > 0) errors.push(`Faltan columnas en el CSV: ${missing.join(", ")}.`);
  if (hasDeval === hasFx) errors.push("El CSV tiene que traer devalPct o fxLevelA3500 (una sola de las dos).");
  if (errors.length > 0) return { rows: [], errors };
  const rows = lines.slice(1).map((line) => {
    const cells = line.split(sep).map((c) => c.trim());
    const rec: Record<string, unknown> = {};
    header.forEach((h, i) => (rec[h] = cells[i]));
    return rowFromRecord(rec);
  });
  return { rows, errors };
}

function parseJsonRows(text: string): ParsedRows {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { rows: [], errors: ["El archivo no es un JSON válido."] };
  }
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.monthly)
      ? raw.monthly
      : isRecord(raw) && Array.isArray(raw.months)
        ? raw.months
        : null;
  if (!list) return { rows: [], errors: ["El JSON tiene que ser una lista de meses o un objeto con monthly / months."] };
  const rows = list.map((r) => (isRecord(r) ? rowFromRecord(r) : rowFromRecord({})));
  const obj = isRecord(raw) ? raw : {};
  return {
    rows,
    errors: [],
    ...(isRecord(obj.longTerm) ? { longTerm: obj.longTerm } : {}),
    ...(typeof obj.referenceLabel === "string" ? { referenceLabel: obj.referenceLabel } : {}),
    ...(typeof obj.asOfDate === "string" ? { asOfDate: obj.asOfDate } : {}),
  };
}

function checkRange(field: keyof typeof REM_INPUT_LIMITS, v: number, where: string, errors: string[]): void {
  const [lo, hi] = REM_INPUT_LIMITS[field];
  if (!Number.isFinite(v)) {
    errors.push(`${where}: ${field} no es un número.`);
  } else if (!inScenarioRange(field, v) || v < lo || v > hi) {
    errors.push(`${where}: ${field} = ${v} fuera de rango [${lo}, ${hi}].`);
  }
}

/**
 * Parsea el REM mensual (12 meses consecutivos YYYY-MM). `fxAnchor` es el A3500 vigente
 * (E_0) para convertir niveles en devaluación mensual.
 */
export function parseRemInput(rawText: string, format: RemInputFormat, fxAnchor?: number): ParseRemResult {
  const parsed: ParsedRows = format === "csv" ? parseCsvRows(rawText) : parseJsonRows(rawText);
  if (parsed.errors.length > 0) return { ok: false, errors: parsed.errors };
  const rows = parsed.rows;
  const errors: string[] = [];
  const warnings: string[] = [];

  if (rows.length !== REM_MONTHS) errors.push(`Se esperan exactamente ${REM_MONTHS} meses y llegaron ${rows.length}.`);
  rows.forEach((r, i) => {
    if (!isValidMonthKey(r.month)) errors.push(`Fila ${i + 1}: mes inválido (${r.month || "vacío"}); formato YYYY-MM.`);
  });
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.month)) errors.push(`Mes repetido: ${r.month}.`);
    seen.add(r.month);
  }
  for (let i = 1; i < rows.length; i++) {
    if (isValidMonthKey(rows[i - 1].month) && isValidMonthKey(rows[i].month) && rows[i].month !== nextMonth(rows[i - 1].month)) {
      errors.push(`Meses no consecutivos o desordenados: ${rows[i - 1].month} → ${rows[i].month}.`);
    }
  }

  const usesFx = rows.length > 0 && rows.every((r) => r.fxLevelA3500 !== undefined && r.devalPct === undefined);
  const usesDeval = rows.length > 0 && rows.every((r) => r.devalPct !== undefined);
  if (!usesFx && !usesDeval) errors.push("Todos los meses tienen que traer devalPct o todos fxLevelA3500.");

  // Errores típicos de unidad: fracciones donde se esperan porcentajes.
  // Vale también para negativos (−0.01 como fracción de −1%), por eso se mira el módulo.
  const allAbsBelow = (vals: number[], lim: number) =>
    vals.length > 0 && vals.every((v) => Number.isFinite(v) && Math.abs(v) < lim) && vals.some((v) => v !== 0);
  if (allAbsBelow(rows.map((r) => r.inflationPct), FRACTION_HINT.inflationMonthlyPct)) {
    errors.push("La inflación parece estar en fracción (0.025); usá porcentaje: 2.5 = 2,5% mensual.");
  }
  if (allAbsBelow(rows.map((r) => r.tamarTnaPct), FRACTION_HINT.tamarTNA)) {
    errors.push("La TAMAR parece estar en fracción (0.25); usá porcentaje TNA: 25 = 25% TNA.");
  }
  // Solo con devalPct cargado: con niveles, la devaluación sale de E_m / E_{m−1} − 1 ya en %
  // y un sendero casi plano (|d| < 0,05%) es legítimo. Esa es la vía para cargarlo.
  if (usesDeval && allAbsBelow(rows.map((r) => r.devalPct ?? 0), FRACTION_HINT.devalMonthlyPct)) {
    errors.push(
      "La devaluación parece estar en fracción (0.015); usá porcentaje: 1.5 = 1,5% mensual. " +
        "Si el sendero es de verdad casi plano (|d| < 0,05% todos los meses), cargalo con fxLevelA3500."
    );
  }

  let devals: number[] = [];
  // Si la devaluación no se pudo calcular (sin ancla o nivel inválido) ya hay un error
  // específico: no se repite "no es un número" por cada mes.
  let devalsComputed = true;
  if (usesFx) {
    if (!(fxAnchor !== undefined && fxAnchor > 0)) {
      errors.push("Para convertir niveles de A3500 hace falta el ancla vigente (fxA3500Current).");
      devalsComputed = false;
    } else {
      let prev = fxAnchor;
      devals = rows.map((r, i) => {
        const e = r.fxLevelA3500 ?? Number.NaN;
        if (!(Number.isFinite(e) && e > 0)) {
          errors.push(`${r.month}: fxLevelA3500 inválido.`);
          devalsComputed = false;
          return Number.NaN;
        }
        if (i === 0 && (e / fxAnchor > 3 || e / fxAnchor < 1 / 3)) {
          errors.push(`${r.month}: A3500 ${e} incompatible con el ancla ${fxAnchor} (¿unidad equivocada?).`);
        }
        // Variación en PORCENTAJE (× 100), la misma unidad que devalPct: 1450 → 1471,75 = 1,5.
        const d = (e / prev - 1) * 100;
        prev = e;
        return round4(d);
      });
      warnings.push(`Devaluación calculada desde niveles A3500 con E0 = ${fxAnchor}.`);
    }
  } else {
    devals = rows.map((r) => r.devalPct ?? Number.NaN);
  }

  const monthly: MonthlyMacroPoint[] = rows.map((r, i) => ({
    month: r.month,
    inflationMonthlyPct: r.inflationPct,
    tamarTNA: r.tamarTnaPct,
    devalMonthlyPct: devals[i] ?? Number.NaN,
  }));
  for (const m of monthly) {
    checkRange("inflationMonthlyPct", m.inflationMonthlyPct, m.month, errors);
    checkRange("tamarTNA", m.tamarTNA, m.month, errors);
    if (devalsComputed) checkRange("devalMonthlyPct", m.devalMonthlyPct, m.month, errors);
  }

  let longTerm: LongTermAssumptions | undefined;
  if (parsed.longTerm) {
    const lt = parsed.longTerm;
    longTerm = {
      inflationMonthlyPct: toNumber(lt.inflationMonthlyPct ?? lt.inflationPct),
      tamarTNA: toNumber(lt.tamarTNA ?? lt.tamarTnaPct),
      devalMonthlyPct: toNumber(lt.devalMonthlyPct ?? lt.devalPct),
    };
    checkRange("inflationMonthlyPct", longTerm.inflationMonthlyPct, "largo plazo", errors);
    checkRange("tamarTNA", longTerm.tamarTNA, "largo plazo", errors);
    checkRange("devalMonthlyPct", longTerm.devalMonthlyPct, "largo plazo", errors);
    // Un solo valor: misma heurística de fracción que el sendero (0 exacto pasa).
    const looksFraction = (v: number, lim: number) => Number.isFinite(v) && v !== 0 && Math.abs(v) < lim;
    if (looksFraction(longTerm.inflationMonthlyPct, FRACTION_HINT.inflationMonthlyPct)) {
      errors.push(`largo plazo: la inflación (${longTerm.inflationMonthlyPct}) parece estar en fracción; usá porcentaje mensual.`);
    }
    if (looksFraction(longTerm.devalMonthlyPct, FRACTION_HINT.devalMonthlyPct)) {
      errors.push(`largo plazo: la devaluación (${longTerm.devalMonthlyPct}) parece estar en fracción; usá porcentaje mensual.`);
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    path: {
      monthly,
      ...(longTerm ? { longTerm } : {}),
      ...(parsed.referenceLabel ? { referenceLabel: parsed.referenceLabel } : {}),
      ...(parsed.asOfDate ? { asOfDate: parsed.asOfDate } : {}),
      devalSource: usesFx ? "fxLevel" : "deval",
      warnings,
    },
  };
}

// ─── Merge ────────────────────────────────────────────────────────────────────

export interface RemAnchorUpdate {
  /** CER spot (BCRA serie 30) y su fecha. */
  cer?: { value: number; date: string };
  /** A3500 (BCRA serie 5) y su fecha. */
  a3500?: { value: number; date: string };
  /**
   * TAMAR spot (BCRA serie 44). rem_defaults.json no tiene ancla de TAMAR (el sendero
   * mensual es expectativa): solo se registra tamarAsOfDate y se informa en el diff.
   */
  tamar?: { value: number; date: string };
}

export interface RemUpdate {
  asOfDate: string;
  path?: Pick<ParsedRemPath, "monthly" | "longTerm" | "referenceLabel">;
  anchors?: RemAnchorUpdate;
}

export interface RemDiffRow {
  field: string;
  before: string | number | null;
  after: string | number | null;
}

export type MergeRemResult = { ok: true; nextRem: RemDefaults; diffSummary: RemDiffRow[]; notes: string[] } | { ok: false; errors: string[] };

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Aplica anclas y/o sendero sobre rem_defaults.json. Valida el resultado con
 * scenarioLimits y devuelve el diff campo a campo. Las claves que no se tocan conservan
 * su orden y valor (diffs de Git limpios).
 */
export function mergeRemDefaults(currentRem: RemDefaults, update: RemUpdate): MergeRemResult {
  const errors: string[] = [];
  const notes: string[] = [];
  if (!ISO_RE.test(update.asOfDate)) errors.push(`Fecha de corte inválida (${update.asOfDate}).`);
  if (!update.path && !update.anchors) errors.push("No hay nada para actualizar (ni anclas ni sendero).");
  const next: RemDefaults = { ...currentRem, monthly: currentRem.monthly.map((m) => ({ ...m })), longTerm: { ...currentRem.longTerm } };

  const a = update.anchors;
  if (a?.cer) {
    if (!inScenarioRange("cerCurrent", a.cer.value) || !ISO_RE.test(a.cer.date)) errors.push(`CER inválido (${a.cer.value} al ${a.cer.date}).`);
    else {
      next.cerCurrent = a.cer.value;
      next.cerAsOfDate = a.cer.date;
    }
  }
  if (a?.a3500) {
    if (!inScenarioRange("fxA3500Current", a.a3500.value) || !ISO_RE.test(a.a3500.date)) {
      errors.push(`A3500 inválido (${a.a3500.value} al ${a.a3500.date}).`);
    } else {
      next.fxA3500Current = a.a3500.value;
      next.fxA3500AsOfDate = a.a3500.date;
    }
  }
  if (a?.tamar) {
    if (!inScenarioRange("tamarTNA", a.tamar.value) || !ISO_RE.test(a.tamar.date)) {
      errors.push(`TAMAR inválida (${a.tamar.value} al ${a.tamar.date}).`);
    } else {
      next.tamarCurrent = a.tamar.value;
      next.tamarAsOfDate = a.tamar.date;
      notes.push(`TAMAR spot BCRA ${a.tamar.value}% TNA al ${a.tamar.date}: el sendero mensual no se pisa (es expectativa REM).`);
    }
  }

  if (update.path) {
    const months = update.path.monthly;
    if (months.length !== REM_MONTHS) errors.push(`El sendero tiene que tener ${REM_MONTHS} meses.`);
    for (const m of months) {
      if (!isValidMonthKey(m.month)) errors.push(`Mes inválido ${m.month}.`);
      if (!inScenarioRange("inflationMonthlyPct", m.inflationMonthlyPct)) errors.push(`${m.month}: inflación fuera de rango.`);
      if (!inScenarioRange("tamarTNA", m.tamarTNA)) errors.push(`${m.month}: TAMAR fuera de rango.`);
      if (!inScenarioRange("devalMonthlyPct", m.devalMonthlyPct)) errors.push(`${m.month}: devaluación fuera de rango.`);
    }
    next.monthly = months.map((m) => ({
      month: m.month,
      inflationMonthlyPct: m.inflationMonthlyPct,
      tamarTNA: m.tamarTNA,
      devalMonthlyPct: m.devalMonthlyPct,
    }));
    if (update.path.longTerm) next.longTerm = { ...update.path.longTerm };
    if (update.path.referenceLabel) next.referenceLabel = update.path.referenceLabel;
    next.remSurveyDate = update.asOfDate;
    // Describían el relevamiento anterior.
    delete next.remPublishedDate;
    delete next.methodology;
  } else if (currentRem.remSurveyDate === undefined) {
    // Solo anclas: asOfDate pasa a la fecha del ancla, así que se conserva la del REM
    // para que la vigencia siga midiendo la antigüedad de las expectativas.
    next.remSurveyDate = currentRem.asOfDate;
    notes.push(`Se registra remSurveyDate = ${currentRem.asOfDate} (fecha del sendero vigente).`);
  }
  next.asOfDate = update.asOfDate;

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, nextRem: next, diffSummary: diffRem(currentRem, next), notes };
}

/** Diff campo a campo (escalares de primer nivel, sendero mensual y largo plazo). */
export function diffRem(before: RemDefaults, after: RemDefaults): RemDiffRow[] {
  const rows: RemDiffRow[] = [];
  const scalar = (v: unknown): string | number | null => (typeof v === "string" || typeof v === "number" ? v : null);
  const keys = [
    "asOfDate",
    "remSurveyDate",
    "referenceLabel",
    "cerCurrent",
    "cerAsOfDate",
    "fxA3500Current",
    "fxA3500AsOfDate",
    "tamarCurrent",
    "tamarAsOfDate",
    "defaultDiscountRateTNA",
    "defaultDiscountRateUSD",
  ] as const;
  for (const k of keys) {
    const b = scalar(before[k]);
    const a = scalar(after[k]);
    if (b !== a) rows.push({ field: k, before: b, after: a });
  }
  const months = [...new Set([...before.monthly.map((m) => m.month), ...after.monthly.map((m) => m.month)])].sort();
  const fields = ["inflationMonthlyPct", "tamarTNA", "devalMonthlyPct"] as const;
  for (const month of months) {
    const b = before.monthly.find((m) => m.month === month);
    const a = after.monthly.find((m) => m.month === month);
    for (const f of fields) {
      const bv = b ? b[f] : null;
      const av = a ? a[f] : null;
      if (bv !== av) rows.push({ field: `monthly[${month}].${f}`, before: bv, after: av });
    }
  }
  for (const f of fields) {
    if (before.longTerm[f] !== after.longTerm[f]) {
      rows.push({ field: `longTerm.${f}`, before: before.longTerm[f], after: after.longTerm[f] });
    }
  }
  return rows;
}

// ─── Vigencia ─────────────────────────────────────────────────────────────────

export type RemFreshnessStatus = "OK" | "WARN" | "STALE";

export interface RemFreshnessThresholds {
  warnDays: number;
  staleDays: number;
}

export const DEFAULT_REM_FRESHNESS: RemFreshnessThresholds = { warnDays: 35, staleDays: 45 };

export interface RemFreshness {
  asOfDate: string;
  ageDays: number;
  status: RemFreshnessStatus;
}

/**
 * Antigüedad del sendero REM. Usa remSurveyDate cuando existe (asOfDate se mueve con
 * las anclas de CER / A3500) y si no asOfDate. OK hasta warnDays inclusive, WARN hasta
 * staleDays inclusive, STALE por encima.
 */
export function checkRemFreshness(
  remDefaults: Pick<RemDefaults, "asOfDate" | "remSurveyDate">,
  todayDate: string,
  thresholds: RemFreshnessThresholds = DEFAULT_REM_FRESHNESS
): RemFreshness {
  const asOfDate = remDefaults.remSurveyDate ?? remDefaults.asOfDate;
  const ageDays = Math.round(
    (Date.parse(`${todayDate}T12:00:00Z`) - Date.parse(`${asOfDate}T12:00:00Z`)) / 86_400_000
  );
  return {
    asOfDate,
    ageDays: Number.isFinite(ageDays) ? ageDays : Number.POSITIVE_INFINITY,
    status: remFreshnessStatus(ageDays, thresholds),
  };
}

/** Estado de vigencia para una antigüedad en días (la usa también la UI). */
export function remFreshnessStatus(
  ageDays: number,
  thresholds: RemFreshnessThresholds = DEFAULT_REM_FRESHNESS
): RemFreshnessStatus {
  if (!Number.isFinite(ageDays) || ageDays > thresholds.staleDays) return "STALE";
  return ageDays > thresholds.warnDays ? "WARN" : "OK";
}

// ─── Serialización con el formato de rem_defaults.json ───────────────────────

/** Campos en % que el archivo escribe siempre con al menos un decimal (28.0, 2.0). */
const ONE_DECIMAL_KEYS = new Set([
  "defaultDiscountRateTNA",
  "defaultDiscountRateUSD",
  "inflationMonthlyPct",
  "tamarTNA",
  "devalMonthlyPct",
]);

function numberLiteral(key: string, v: unknown): string {
  if (typeof v === "number" && Number.isInteger(v) && ONE_DECIMAL_KEYS.has(key)) return `${v}.0`;
  return JSON.stringify(v);
}

function inlineRecord(o: object): string {
  return `{ ${Object.entries(o)
    .map(([k, v]) => `${JSON.stringify(k)}: ${numberLiteral(k, v)}`)
    .join(", ")} }`;
}

/**
 * rem_defaults.json con su formato actual: claves de primer nivel en orden, un mes por
 * línea y largo plazo expandido. Así una actualización solo cambia las líneas tocadas.
 */
export function serializeRemDefaults(rem: RemDefaults): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(rem)) {
    if (v === undefined) continue;
    if (k === "monthly" && Array.isArray(v)) {
      const rows = v.map((m) => `    ${inlineRecord(m)}`).join(",\n");
      lines.push(`  "monthly": [\n${rows}\n  ]`);
    } else if (k === "longTerm" && typeof v === "object" && v !== null) {
      const inner = Object.entries(v)
        .map(([ik, iv]) => `    ${JSON.stringify(ik)}: ${numberLiteral(ik, iv)}`)
        .join(",\n");
      lines.push(`  "longTerm": {\n${inner}\n  }`);
    } else if (typeof v === "object" && v !== null) {
      lines.push(`  ${JSON.stringify(k)}: ${JSON.stringify(v, null, 2).replace(/\n/g, "\n  ")}`);
    } else {
      lines.push(`  ${JSON.stringify(k)}: ${numberLiteral(k, v)}`);
    }
  }
  return `{\n${lines.join(",\n")}\n}\n`;
}
