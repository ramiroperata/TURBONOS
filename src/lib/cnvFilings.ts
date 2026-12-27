import { readXlsxSheet, listXlsxSheets } from "@/lib/macro/sources/files/xlsx";
import type { EquityFiling } from "@/engine/equity/fundamentals";
import type { StatementLines } from "@/engine/equity/statementLines";
import type { FilingIssue, IssuerFiling } from "@/engine/issuerCredit";

/**
 * Lectura de los balances que las emisoras presentan en la CNV: la página pública de cada empresa lista las
 * presentaciones, y cada balance se baja como planilla con los mismos rubros para todas.
 * Cada empresa carga los importes a su manera (pesos, miles o millones; con punto o con coma).
 */
export const CNV_SITE = "https://www.cnv.gov.ar/SitioWeb";
export const cnvIssuerUrl = (cuit: string, sinceISO: string) => {
  const [y, m, d] = sinceISO.split("-").map(Number);
  return `${CNV_SITE}/Empresas/Empresa/${cuit}?fdesde=${d}/${m}/${y}`;
};
export const cnvFilingUrl = ({ id, cnvId }: Pick<CnvFilingRef, "id" | "cnvId">) => `${CNV_SITE}/Reportes/EstadosContables?presentacionId=${id}&cucnv=${cnvId}`;

export interface CnvFilingRef {
  id: string;
  cnvId: string;
  closeISO: string;
  basis: IssuerFiling["basis"];
  filedISO: string;
  url: string;
  dateFixed: boolean;
  /** La CNV lo lista sin fecha ni tipo: se dedujeron del individual presentado el mismo día. */
  inferred?: boolean;
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
/** "30 nov. 2026", como la escribe la página de la empresa. null si no la hay. */
export function readCnvDate(text: string): string | null {
  const [, day, name, year] = /(\d{1,2}) (\w{3})\w*\.? (\d{4})/.exec(text) ?? [];
  const month = day ? MONTHS.indexOf(name.toLowerCase()) : -1;
  return month < 0 ? null : `${year}-${String(month + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
}

const isQuarterEnd = (iso: string) => /-(03-31|06-30|09-30|12-31)$/.test(iso);

/** Último fin de trimestre anterior a la presentación. Los ejercicios de estos emisores cierran en junio o diciembre. */
function lastQuarterEnd(iso: string): string {
  const [year, month] = iso.split("-").map(Number);
  return new Date(Date.UTC(year, Math.floor((month - 1) / 3) * 3, 0)).toISOString().slice(0, 10);
}

/** La CNV escribe 2026-09-30 y, a veces, 30/09/26. */
function parseCloseDate(text: string): string | null {
  const iso = /FECHA CIERRE:\s*(\d{4}-\d{2}-\d{2})/.exec(text)?.[1];
  if (iso) return iso;
  const [, day, month, year] = /FECHA CIERRE:\s*(\d{2})\/(\d{2})\/(\d{4}|\d{2})\b/.exec(text) ?? [];
  return day ? `${year.length === 2 ? `20${year}` : year}-${month}-${day}` : null;
}

/** Ninguna presenta un balance un año y medio después del cierre: es otra fecha mal cargada. */
const MAX_FILING_DELAY_DAYS = 550;
const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/** Balances listados en la página de la empresa, del más nuevo al más viejo. */
export const parseCnvIssuerPage = (html: string): CnvFilingRef[] => readCnvIssuerPage(html).refs;

/** Un balance que la CNV lista sin decir de qué cierre es ni si es el consolidado. */
export type UndatedCnvFiling = Pick<CnvFilingRef, "id" | "cnvId" | "filedISO" | "url">;

/**
 * Además de los balances identificados, los que no dicen de qué cierre son: así figuran casi todos los de marzo y junio de
 * 2023. La fecha está adentro de la planilla (`readCloseDate`).
 */
export function readCnvIssuerPage(html: string): { refs: CnvFilingRef[]; undated: UndatedCnvFiling[] } {
  const refs = new Map<string, CnvFilingRef>();
  const links = new Map<string, string>();
  const undeclared: Array<Pick<CnvFilingRef, "id" | "cnvId" | "filedISO">> = [];
  for (const [row] of html.matchAll(/<tr[\s>][\s\S]*?<\/tr>/g)) {
    const text = row.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const id = /EstadosContables\?presentacionId=(\d+)&(?:amp;)?cucnv=(\d+)/.exec(row);
    const link = /href="(https:\/\/aif2\.cnv\.gov\.ar\/presentations\/publicview\/[\w-]+)"/i.exec(row)?.[1];
    const number = id?.[1] ?? / (\d{7}) /.exec(text)?.[1];
    if (number && link) links.set(number, link);
    const filedISO = readCnvDate(text);
    const close = parseCloseDate(text);
    const basis = /TIPO BALANCE:\s*(CONSOLIDADO|INDIVIDUAL)/.exec(text)?.[1];
    if (!id || !filedISO) continue;
    if (!close || !basis) {
      undeclared.push({ id: id[1], cnvId: id[2], filedISO });
      continue;
    }
    const dateFixed = !isQuarterEnd(close) || close >= filedISO || daysBetween(close, filedISO) > MAX_FILING_DELAY_DAYS;
    refs.set(id[1], {
      id: id[1],
      cnvId: id[2],
      closeISO: dateFixed ? lastQuarterEnd(filedISO) : close,
      basis: basis as IssuerFiling["basis"],
      filedISO,
      url: "",
      dateFixed,
    });
  }
  for (const loose of undeclared) {
    const sameDay = Array.from(refs.values()).filter((r) => r.filedISO === loose.filedISO);
    // Se presentan de a dos. Si el que está identificado es el individual, el otro es el consolidado.
    if (sameDay.length === 1 && sameDay[0].basis === "INDIVIDUAL")
      refs.set(loose.id, { ...sameDay[0], ...loose, basis: "CONSOLIDADO", inferred: true });
  }
  const withUrl = <T extends Pick<CnvFilingRef, "id" | "cnvId">>(ref: T) => ({ ...ref, url: links.get(ref.id) ?? cnvFilingUrl(ref) });
  return { refs: Array.from(refs.values(), withUrl), undated: undeclared.filter(({ id }) => !refs.has(id)).map(withUrl) };
}

/**
 * Identifica los balances sin fecha con lo que dice su planilla. De un mismo cierre, el de más activo es el consolidado:
 * suma lo de las controladas. Si hay uno solo, es de lo que la empresa venía presentando.
 */
export function dateFilings(
  undated: ReadonlyArray<UndatedCnvFiling & { closeISO: string; assets: number }>,
  refs: readonly CnvFilingRef[]
): CnvFilingRef[] {
  const known = new Set(refs.map((r) => r.closeISO));
  const fresh = undated.filter((f) => !known.has(f.closeISO));
  const consolidates = refs.some((r) => r.basis === "CONSOLIDADO");
  return fresh.map(({ assets, ...filing }) => {
    const largest = Math.max(...fresh.filter((f) => f.closeISO === filing.closeISO).map((f) => f.assets));
    return { ...filing, basis: consolidates && assets === largest ? "CONSOLIDADO" : "INDIVIDUAL", inferred: true, dateFixed: false };
  });
}

/**
 * Un balance por cierre: el consolidado si lo hay y, si se presentó más de una vez, el último.
 * Un individual suelto entre dos consolidados se deja afuera: mostraría un salto de deuda y caja que no existió.
 */
export function pickFilings(refs: readonly CnvFilingRef[]): CnvFilingRef[] {
  const best = new Map<string, CnvFilingRef>();
  const rank = (r: CnvFilingRef) => (r.basis === "CONSOLIDADO" ? 1e9 : 0) + Number(r.id);
  for (const ref of refs) {
    const current = best.get(ref.closeISO);
    if (!current || rank(ref) > rank(current)) best.set(ref.closeISO, ref);
  }
  return Array.from(best.values())
    .sort((a, b) => a.closeISO.localeCompare(b.closeISO))
    .filter((ref, i, all) => !(ref.basis === "INDIVIDUAL" && all[i - 1]?.basis === "CONSOLIDADO" && all[i + 1]?.basis === "CONSOLIDADO"));
}

/**
 * El balance individual que acompaña a cada consolidado. En el individual las controladas entran por su valor
 * patrimonial, así que su resultado y su patrimonio son los de los accionistas de la empresa, sin terceros.
 */
export function pairSeparateFilings(refs: readonly CnvFilingRef[], picked: readonly CnvFilingRef[]): Map<string, CnvFilingRef> {
  const pairs = new Map<string, CnvFilingRef>();
  for (const { id, closeISO, basis } of picked) {
    if (basis !== "CONSOLIDADO") continue;
    const separate = refs.filter((r) => r.basis === "INDIVIDUAL" && r.closeISO === closeISO).sort((a, b) => Number(b.id) - Number(a.id))[0];
    if (separate) pairs.set(id, separate);
  }
  return pairs;
}

/** Importe de la planilla. null si está vacío; NaN si no se puede leer sin adivinar. */
export function parseCnvAmount(raw: unknown): number | null {
  if (typeof raw === "number") return raw;
  let text = String(raw ?? "").trim();
  if (text === "" || text === "-") return null;
  const negative = text.startsWith("(") && text.endsWith(")");
  if (negative) text = text.slice(1, -1);
  // "4.149.54000" es 4.149.540,00 sin la coma: el último grupo trae los dos decimales pegados.
  if (/^-?\d{1,3}(\.\d{3})*\.\d{3}00$/.test(text)) text = text.slice(0, -2).replace(/\./g, "");
  else if (/^-?\d{1,3}(\.\d{3}){2,}(,\d+)?$/.test(text) || /^-?\d{1,3}(\.\d{3})+,\d+$/.test(text)) text = text.replace(/\./g, "").replace(",", ".");
  else if (/^-?\d{1,3}(,\d{3}){2,}(\.\d+)?$/.test(text) || /^-?\d{1,3}(,\d{3})+\.\d+$/.test(text)) text = text.replace(/,/g, "");
  else if (/^-?\d+,\d{1,2}$/.test(text)) text = text.replace(",", ".");
  // "1.234" puede ser mil doscientos o uno con decimales: los decimales de la CNV son dos.
  else if (/^-?\d{1,3}\.\d{3}$/.test(text)) text = text.replace(".", "");
  else if (!/^-?\d+(\.\d{1,2})?$/.test(text)) return NaN;
  const value = Number(text);
  return negative ? -value : value;
}

const CODES = {
  assets: "1999999",
  liabilities: "2399999",
  equity: "2299999",
  liabilitiesAndEquity: "2999999",
  cash: "1122500",
  investments: "1122300",
  debtShort: "2322200",
  debtLong: "2312300",
  revenue: "3000100",
  operatingResult: "3019999",
  ebitda: "8000004",
  financeCosts: "3021500",
  depreciation: "3011600",
  capital: "2210999",
  minorityInterest: "2211300",
  netIncome: "3049999",
  eps: "8000000",
  operatingCashFlow: "3241100",
  investingCashFlow: "3241200",
  financingCashFlow: "3241300",
} as const;
type Field = keyof typeof CODES;

/**
 * El resto de los rubros, para los estados completos. Un banco usa otro formulario, que repite códigos con otro
 * significado (3000200 es el costo de ventas o los intereses pagados): se reconoce porque trae los depósitos.
 *
 * `parts` y `total` son la cuenta que tiene que cerrar. Si no cierra, el bloque entero queda afuera.
 */
interface LineBlock {
  lines: Partial<Record<keyof StatementLines, readonly string[]>>;
  /** Rubros de la suma que ya se guardan aparte. */
  alsoAdds?: readonly string[];
  total: string;
}

const COMPANY_BLOCKS: readonly LineBlock[] = [
  { lines: { costOfSales: ["3000200"] }, alsoAdds: [CODES.revenue], total: "3009999" },
  {
    lines: { grossProfit: ["3009999"], adminExpenses: ["3011301", "3011300"], sellingExpenses: ["3011200"], otherOperating: ["3011100", "3011400"], depreciationExpense: ["3011600"] },
    total: CODES.operatingResult,
  },
  { lines: { financeIncome: ["3021400"], financeExpense: [CODES.financeCosts], recpam: ["3021800"], otherFinancial: ["3021900"] }, alsoAdds: [CODES.operatingResult], total: "3029999" },
  { lines: { pretaxResult: ["3029999"], incomeTax: ["3031100"] }, total: "3032000" },
  { lines: { receivables: ["1121999"], inventories: ["1120100"], otherCurrentAssets: ["1122400"] }, alsoAdds: [CODES.cash, CODES.investments], total: "1139999" },
  {
    lines: { fixedAssets: ["1110100"], intangibles: ["1110200"], longInvestments: ["1112400"], longReceivables: ["1111999"], otherLongAssets: ["1112500"] },
    total: "1119999",
  },
  { lines: { currentAssets: ["1139999"], longAssets: ["1119999"] }, total: CODES.assets },
  { lines: { currentLiabilities: ["2339999"], longLiabilities: ["2319999"] }, total: CODES.liabilities },
];

const BANK_BLOCKS: readonly LineBlock[] = [
  {
    lines: {
      interestExpense: ["3000200"],
      feeIncome: ["3000102"],
      feeExpense: ["3000201"],
      loanLosses: ["3000101"],
      otherBanking: ["3000301", "3000302", "3000303", "3000304"],
    },
    alsoAdds: [CODES.revenue],
    total: "3009999",
  },
  {
    lines: {
      netOperatingIncome: ["3009999"],
      personnel: ["3011400"],
      adminExpenses: ["3011301", "3011300"],
      otherExpenses: ["3011500"],
      depreciationExpense: ["3011600"],
      associatesResult: ["3011700"],
      recpam: ["3021800"],
    },
    total: "3029999",
  },
  { lines: { pretaxResult: ["3029999"], incomeTax: ["3031100"] }, total: CODES.netIncome },
  {
    lines: {
      securities: ["1122600"],
      loans: ["1122700"],
      reposAndOtherSecurities: ["1122800"],
      otherBankAssets: ["1122900", "1123100", "1123200", "1110100", "1123300", "1110200", "1122400"],
    },
    alsoAdds: [CODES.cash, CODES.investments],
    total: CODES.assets,
  },
  {
    lines: {
      deposits: ["2311000"],
      bondsIssued: ["2311500", "2311600"],
      otherBankLiabilities: ["2311100", "2311200", "2311300", "2311400", "2322100", "2312200", "2322300"],
    },
    total: CODES.liabilities,
  },
];
const CAPITAL_ADJUSTMENT = "2210300";
/** Diferencia aceptada entre la suma y su total, sobre el activo: es redondeo. */
const BLOCK_TOLERANCE = 0.0005;

/** Los rubros que cierran con su total. En un bloque que cierra, uno vacío vale cero: la suma da sin él. */
function readLines(rows: ReadonlyMap<string, unknown>, assets: number): StatementLines {
  const at = (code: string) => parseCnvAmount(rows.get(code));
  const isBank = rows.has("2311000");
  const lines: StatementLines = {};
  for (const block of isBank ? BANK_BLOCKS : COMPANY_BLOCKS) {
    // La planilla vieja no abre las operaciones discontinuadas: el resultado antes de impuestos llega al final.
    const total = at(block.total) ?? (block.total === "3032000" ? at(CODES.netIncome) : null);
    const entries = (Object.entries(block.lines) as Array<[keyof StatementLines, readonly string[]]>).map(([key, codes]) => [key, codes.reduce((sum, c) => sum + (at(c) ?? 0), 0)] as const);
    const sum = entries.reduce((acc, [, value]) => acc + value, 0) + (block.alsoAdds ?? []).reduce((acc, c) => acc + (at(c) ?? 0), 0);
    if (total === null || !(Math.abs(sum - total) <= assets * BLOCK_TOLERANCE)) continue;
    for (const [key, value] of entries) lines[key] = value;
  }
  const capitalAdjustment = at(CAPITAL_ADJUSTMENT);
  if (capitalAdjustment !== null && !Number.isNaN(capitalAdjustment)) lines.capitalAdjustment = capitalAdjustment;
  return lines;
}

type StatementValues = Record<Field, number | null>;

export interface CnvStatement {
  values: StatementValues;
  unreadable: boolean;
  /** El individual, si la empresa lo cargó en la misma planilla que el consolidado. */
  separate?: StatementValues;
  /** Los demás rubros, los que cierran con su total. */
  lines: StatementLines;
}

/** Los importes que se usan, en la unidad en que los cargó la empresa. Lanza si el balance no cierra. */
export function parseCnvStatement(file: Buffer): CnvStatement {
  return parseCnvRows(readXlsxSheet(file, listXlsxSheets(file)[0]).map((row) => [String(row[0] ?? "").trim(), row[2]]));
}

/** La fecha de cierre que dice la planilla. null si está vacía. */
export function readCloseDate(file: Buffer): string | null {
  for (const row of readXlsxSheet(file, listXlsxSheets(file)[0]).slice(0, 8)) {
    const at = row.findIndex((cell) => /^Fecha Cierre:/.test(String(cell ?? "").trim()));
    const [, day, month, year] = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(at < 0 ? "" : String(row[at + 1] ?? "").trim()) ?? [];
    if (day) return `${year}-${month}-${day}`;
  }
  return null;
}

const isCode = (code: string) => /^\d{7}$/.test(code);

/**
 * La planilla puede traer el formulario dos veces. Casi siempre es el mismo balance con algún dato corregido, y vale
 * el último. Banco de Valores carga ahí el consolidado y el individual: se distinguen porque el activo es otro.
 */
export function parseCnvRows(rows: ReadonlyArray<readonly [code: string, amount: unknown]>): CnvStatement {
  const coded = rows.filter(([code]) => isCode(code));
  const restart = coded.findIndex(([code], i) => i > 0 && code === coded[0][0]);
  if (restart > 0) {
    const [first, second] = [coded.slice(0, restart), coded.slice(restart)].map((half) => {
      const amounts = new Map(half);
      return { half, assets: parseCnvAmount(amounts.get(CODES.assets)), minority: parseCnvAmount(amounts.get(CODES.minorityInterest)) };
    });
    if (first.assets && second.assets && first.assets !== second.assets) {
      const [group, own] = first.minority === null && second.minority !== null ? [second, first] : [first, second];
      const statement = readAmounts(group.half);
      try {
        return { ...statement, separate: readAmounts(own.half).values };
      } catch {
        // El individual mal cargado no invalida al consolidado.
        return statement;
      }
    }
  }
  return readAmounts(coded);
}

function readAmounts(coded: ReadonlyArray<readonly [code: string, amount: unknown]>): CnvStatement {
  const rows = new Map(coded);
  let unreadable = false;
  const values = Object.fromEntries(
    (Object.keys(CODES) as Field[]).map((field) => {
      const value = parseCnvAmount(rows.get(CODES[field]));
      if (Number.isNaN(value)) unreadable = true;
      return [field, Number.isNaN(value) ? null : value];
    })
  ) as StatementValues;
  // Las dos mitades del balance suman lo mismo: si el total del activo está mal escrito, sirve el otro.
  values.assets ??= values.liabilitiesAndEquity;
  const { assets, liabilities, equity } = values;
  if (!assets || assets <= 0 || equity === null || liabilities === null) throw new Error("no trae activo, pasivo y patrimonio");
  if (Math.abs(assets - liabilities - equity) > assets * 0.001) throw new Error("el activo no es igual al pasivo más el patrimonio");
  return { values, unreadable, lines: readLines(rows, assets) };
}

/** Los activos de estos emisores van de US$50 millones a US$50.000 millones: hay una sola unidad que cae ahí. */
export function unitToMillions(assets: number, fxClose: number): number {
  const scale = [1, 1e-3, 1e-6].find((s) => {
    const usdM = (assets * s) / fxClose;
    return usdM >= 50 && usdM < 50_000;
  });
  if (scale === undefined) throw new Error("no se reconoce si está en pesos, miles o millones");
  return scale;
}

const millions = (value: number | null, scale: number) => (value === null ? null : Math.round(value * scale * 10) / 10);

export type DraftFiling = IssuerFiling & { depreciation: number | null };

export function toDraftFiling(ref: CnvFilingRef, { values, unreadable }: CnvStatement, fx: { fxClose: number; fxAverage: number }): DraftFiling {
  const scale = unitToMillions(values.assets!, fx.fxClose);
  const issues: FilingIssue[] = [];
  if (ref.dateFixed) issues.push("fecha-corregida");
  if (ref.inferred) issues.push("base-deducida");
  if (unreadable) issues.push("monto-ilegible");
  if (values.financeCosts !== null && values.financeCosts > 0) issues.push("costos-netos");
  return {
    closeISO: ref.closeISO,
    basis: ref.basis,
    filingId: ref.id,
    filedISO: ref.filedISO,
    url: ref.url,
    ...fx,
    assets: millions(values.assets, scale)!,
    equity: millions(values.equity, scale)!,
    cash: millions(values.cash, scale),
    investments: millions(values.investments, scale),
    debtShort: millions(values.debtShort, scale),
    debtLong: millions(values.debtLong, scale),
    revenue: millions(values.revenue, scale),
    operatingResult: millions(values.operatingResult, scale),
    // Cero es un campo que la empresa no completó.
    ebitda: millions(values.ebitda || null, scale),
    financeCosts: values.financeCosts !== null && values.financeCosts < 0 ? millions(-values.financeCosts, scale) : null,
    depreciation: millions(values.depreciation || null, scale),
    issues,
  };
}

/** El patrimonio del individual y el de los dueños en el consolidado son la misma cuenta: hasta acá, es redondeo. */
const SAME_EQUITY = 0.001;

/**
 * Lo que el balance le agrega a una acción. `separate` es el individual del mismo cierre: su resultado es el de
 * los accionistas. Una empresa que solo presenta individual no consolida a nadie, así que no hay terceros.
 */
export function toEquityFiling(
  ref: CnvFilingRef,
  { values, separate: sameFile, lines }: CnvStatement,
  separate: { ref: CnvFilingRef; statement: CnvStatement } | null,
  fxClose: number
): EquityFiling {
  const scale = unitToMillions(values.assets!, fxClose);
  const own = separate?.statement.values ?? sameFile ?? (ref.basis === "INDIVIDUAL" ? values : null);
  const ownScale = own ? unitToMillions(own.assets!, fxClose) : null;
  const equity = values.equity! * scale;
  const separateEquity = own ? own.equity! * ownScale! : null;
  const sameEquity = separateEquity !== null && Math.abs(equity - separateEquity) <= Math.abs(equity) * SAME_EQUITY;
  // El campo vacío no dice que no haya terceros: lo dice que el patrimonio de los dos balances sea el mismo.
  const minorityInterest = values.minorityInterest !== null ? millions(values.minorityInterest, scale) : sameEquity ? 0 : null;
  return {
    closeISO: ref.closeISO,
    filingId: ref.id,
    // El capital necesita más decimales: Edenor tiene 906 millones y Transener, 444,67.
    capital: values.capital === null ? null : Math.round(values.capital * scale * 1000) / 1000,
    netIncome: millions(values.netIncome, scale),
    netIncomeOwners: own ? millions(own.netIncome, ownScale!) : null,
    minorityInterest,
    eps: values.eps || null,
    operatingCashFlow: millions(values.operatingCashFlow, scale),
    investingCashFlow: millions(values.investingCashFlow, scale),
    financingCashFlow: millions(values.financingCashFlow, scale),
    ...(separate && { ownersUrl: separate.ref.url }),
    lines: Object.fromEntries(Object.entries(lines).map(([key, value]) => [key, millions(value, scale)])),
  };
}

const DEBT_JUMP = 3;

/** Controles entre trimestres. Lo que no pasa queda en null con su motivo: no se corrige ni se estima. */
export function checkAcrossQuarters(drafts: readonly DraftFiling[], fiscalYearEndMonth: number): IssuerFiling[] {
  const sorted = [...drafts].sort((a, b) => a.closeISO.localeCompare(b.closeISO));
  const debtUsd = (f: DraftFiling | undefined) =>
    f && f.debtShort !== null && f.debtLong !== null && f.debtShort >= 0 && f.debtLong >= 0 ? (f.debtShort + f.debtLong) / f.fxClose : null;
  return sorted.map((filing, i) => {
    const { depreciation, ...out } = filing;
    const issues = [...(filing.issues ?? [])];
    const before = sorted[i - 1];
    const [mine, prev, next] = [debtUsd(filing), debtUsd(before), debtUsd(sorted[i + 1])];
    const odd =
      mine === null
        ? (filing.debtShort ?? 0) < 0 || (filing.debtLong ?? 0) < 0
        : !!prev && !!next && (mine * DEBT_JUMP < Math.min(prev, next) || mine > DEBT_JUMP * Math.max(prev, next));
    // El control es para la planilla: un salto en lo que se leyó del balance es un salto de verdad.
    if (odd && !issues.includes("leido-del-balance")) {
      issues.push("deuda-dudosa");
      out.debtShort = null;
      out.debtLong = null;
    }
    const startsYear = before && Number(before.closeISO.slice(5, 7)) === fiscalYearEndMonth;
    if (before && !startsYear) {
      const nonCash = (f: DraftFiling) => (f.ebitda === null || f.operatingResult === null ? null : f.ebitda - f.operatingResult);
      const [now, prior] = [nonCash(filing), nonCash(before)];
      const repeated = (depreciation !== null && depreciation === before.depreciation) || filing.ebitda === before.ebitda;
      const shrinks = now !== null && prior !== null && prior > 0 && now < prior / 2;
      if (filing.ebitda !== null && (repeated || shrinks)) {
        issues.push("ebitda-dudoso");
        out.ebitda = null;
      }
    }
    if (issues.length) out.issues = issues;
    else delete out.issues;
    return out;
  });
}
