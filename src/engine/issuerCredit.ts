/**
 * Indicadores crediticios de los emisores de ONs, a partir de sus balances trimestrales.
 *
 * Los balances traen los resultados acumulados desde el inicio del ejercicio. Para comparar emisores se
 * llevan a los últimos 12 meses: acumulado de este año + año anterior completo − mismo acumulado del año
 * anterior. Hay dos formas de hacerlo, según la moneda funcional:
 *
 * - En pesos (NIC 29): cada balance está en pesos de su fecha de cierre. Antes de sumar se reexpresan con el
 *   IPC, y el total pasa a dólares al A3500 de cierre.
 * - En dólares: los resultados se pasaron a pesos al tipo de cambio de cada momento. Cada acumulado vuelve a
 *   dólares al A3500 promedio de su período.
 *
 * Deuda, caja y patrimonio pasan a dólares al A3500 de cierre.
 */

export interface CreditIssuer {
  name: string;
  sector: string;
  cuit: string;
  fiscalYearEndMonth: number;
  /** NIC 29. Con `untilISO`, hasta ese cierre inclusive. */
  inflationAdjusted: boolean | { untilISO: string };
  isBank?: boolean;
  note?: string;
}

export const FILING_ISSUES = {
  "fecha-corregida": "La fecha de cierre estaba mal cargada en la CNV: se usa la del trimestre presentado.",
  "base-deducida": "La CNV lo lista sin fecha ni tipo: se toma como el consolidado, porque el individual se presentó el mismo día.",
  "monto-ilegible": "Algún importe está mal escrito en la planilla y no se usa.",
  "deuda-dudosa": "La deuda informada no es coherente con los trimestres vecinos y no se usa.",
  "ebitda-dudoso": "El EBITDA acumulado no es coherente con el resultado operativo o repite el del trimestre anterior: no se usa.",
  "costos-netos": "Los costos financieros figuran con signo positivo, netos de otras ganancias: no se usan.",
  "leido-del-balance": "La planilla de la CNV no coincide con el balance: se usa la deuda, las inversiones o el EBITDA del balance.",
  "sin-planilla": "La CNV tiene este balance solo en PDF: los importes se cargaron a mano.",
} as const;
export type FilingIssue = keyof typeof FILING_ISSUES;

/** Un balance. Importes en millones de pesos, como los informó el emisor; los resultados son acumulados. */
export interface IssuerFiling {
  closeISO: string;
  basis: "CONSOLIDADO" | "INDIVIDUAL";
  filingId: string;
  filedISO: string;
  url: string;
  /** A3500 del cierre y promedio desde el inicio del ejercicio. */
  fxClose: number;
  fxAverage: number;
  assets: number;
  equity: number;
  cash: number | null;
  /** Activos financieros corrientes: fondos comunes, bonos y plazos fijos. */
  investments: number | null;
  debtShort: number | null;
  debtLong: number | null;
  revenue: number | null;
  operatingResult: number | null;
  ebitda: number | null;
  /** Positivo: es un costo. */
  financeCosts: number | null;
  issues?: FilingIssue[];
}

export interface IssuerFinancialsFile {
  _metadata: { source: string; url: string; updatedISO: string; fxSource: string; ipcSource: string };
  /** IPC nacional por mes (YYYY-MM), base 100 en el primer mes. */
  ipc: Record<string, number>;
  issuers: Record<string, IssuerFiling[]>;
}

const FLOWS = ["revenue", "operatingResult", "ebitda", "financeCosts"] as const;
type FlowKey = (typeof FLOWS)[number];

/** Importes en millones de dólares; los resultados son de los últimos 12 meses. */
export interface IssuerCreditPoint extends Record<FlowKey, number | null> {
  closeISO: string;
  filing: IssuerFiling;
  debt: number | null;
  cash: number | null;
  /** Caja más inversiones corrientes. */
  liquidity: number | null;
  /** Deuda menos caja e inversiones corrientes. */
  netDebt: number | null;
  equity: number;
  debtToEbitda: number | null;
  netDebtToEbitda: number | null;
  ebitdaToFinanceCosts: number | null;
  cashToShortDebt: number | null;
  liquidityToShortDebt: number | null;
  shortDebtPct: number | null;
  equityToAssetsPct: number;
  /** Endeudamiento: pasivo total sobre patrimonio, como lo define la planilla de la CNV. null sin patrimonio positivo. */
  liabilitiesToEquity: number | null;
}

export interface IssuerCredit {
  issuer: CreditIssuer;
  /** Del más viejo al más nuevo. */
  points: IssuerCreditPoint[];
  latest: IssuerCreditPoint | null;
}

/** Si el balance de ese cierre está en moneda homogénea (NIC 29). */
export const isInflationAdjusted = ({ inflationAdjusted }: Pick<CreditIssuer, "inflationAdjusted">, closeISO: string) =>
  typeof inflationAdjusted === "boolean" ? inflationAdjusted : closeISO <= inflationAdjusted.untilISO;

/** El mismo cierre, un año antes. */
export const yearBefore = (iso: string) => {
  const [year, month] = iso.split("-").map(Number);
  return new Date(Date.UTC(year - 1, month, 0)).toISOString().slice(0, 10);
};

/** Cierre del ejercicio anterior al que contiene `closeISO`. */
export function previousYearEnd(closeISO: string, fiscalYearEndMonth: number): string {
  const [year, month] = closeISO.split("-").map(Number);
  const endYear = month > fiscalYearEndMonth ? year : year - 1;
  return new Date(Date.UTC(endYear, fiscalYearEndMonth, 0)).toISOString().slice(0, 10);
}

/** Lo que hace falta de un balance para sumar 12 meses. */
export type FlowFiling = Pick<IssuerFiling, "closeISO" | "basis" | "fxClose" | "fxAverage">;

/**
 * Resultado de los últimos 12 meses, en millones de dólares; null si falta algún balance con la misma base.
 * Es la única cuenta de 12 meses de la app: la usan las ONs y las acciones, cada una con el rubro que le toca.
 */
export function trailingTwelveMonths<F extends FlowFiling>(
  flow: (filing: F) => number | null,
  filing: F,
  byClose: ReadonlyMap<string, F>,
  issuer: Pick<CreditIssuer, "fiscalYearEndMonth" | "inflationAdjusted">,
  ipc: Readonly<Record<string, number>>
): number | null {
  const current = flow(filing);
  if (current === null) return null;
  const adjusted = isInflationAdjusted(issuer, filing.closeISO);
  const currentUsd = current / (adjusted ? filing.fxClose : filing.fxAverage);
  if (Number(filing.closeISO.slice(5, 7)) === issuer.fiscalYearEndMonth) return currentUsd;

  const year = byClose.get(previousYearEnd(filing.closeISO, issuer.fiscalYearEndMonth));
  const same = byClose.get(yearBefore(filing.closeISO));
  if (!year || !same || year.basis !== filing.basis || same.basis !== filing.basis) return null;
  const yearValue = flow(year);
  const sameValue = flow(same);
  if (yearValue === null || sameValue === null) return null;

  if (!isInflationAdjusted(issuer, year.closeISO)) return currentUsd + yearValue / year.fxAverage - sameValue / same.fxAverage;
  const index = (iso: string) => ipc[iso.slice(0, 7)];
  const toYearEnd = index(year.closeISO) / index(same.closeISO);
  if (!Number.isFinite(toYearEnd)) return null;
  const rest = yearValue - sameValue * toYearEnd;
  if (!adjusted) return currentUsd + rest / year.fxClose;
  const toClose = index(filing.closeISO) / index(year.closeISO);
  return Number.isFinite(toClose) ? (current + rest * toClose) / filing.fxClose : null;
}

/** Un cociente sin denominador positivo no dice nada: null. */
const ratio = (a: number | null, b: number | null) => (a === null || b === null || b <= 0 ? null : a / b);

export function buildIssuerCredit(issuer: CreditIssuer, filings: readonly IssuerFiling[], ipc: Readonly<Record<string, number>>): IssuerCredit {
  const byClose = new Map(filings.map((f) => [f.closeISO, f]));
  const points = [...filings]
    .sort((a, b) => a.closeISO.localeCompare(b.closeISO))
    .map((filing): IssuerCreditPoint => {
      const usd = (value: number | null) => (value === null ? null : value / filing.fxClose);
      const flows = Object.fromEntries(
        FLOWS.map((key) => [key, trailingTwelveMonths((f: IssuerFiling) => f[key], filing, byClose, issuer, ipc)])
      ) as Record<FlowKey, number | null>;
      const debt = issuer.isBank || filing.debtShort === null || filing.debtLong === null ? null : usd(filing.debtShort + filing.debtLong);
      const cash = usd(filing.cash);
      const liquidity = cash === null ? null : cash + (usd(filing.investments) ?? 0);
      const netDebt = debt === null || liquidity === null ? null : debt - liquidity;
      const ebitda = issuer.isBank ? null : flows.ebitda;
      return {
        ...flows,
        ebitda,
        closeISO: filing.closeISO,
        filing,
        debt,
        cash,
        liquidity,
        netDebt,
        equity: filing.equity / filing.fxClose,
        debtToEbitda: ratio(debt, ebitda),
        netDebtToEbitda: ratio(netDebt, ebitda),
        ebitdaToFinanceCosts: issuer.isBank ? null : ratio(ebitda, flows.financeCosts),
        cashToShortDebt: issuer.isBank ? null : ratio(filing.cash, filing.debtShort),
        liquidityToShortDebt: issuer.isBank ? null : ratio(liquidity, usd(filing.debtShort)),
        shortDebtPct: debt === null || debt <= 0 ? null : (filing.debtShort! / (filing.debtShort! + filing.debtLong!)) * 100,
        equityToAssetsPct: (filing.equity / filing.assets) * 100,
        liabilitiesToEquity: ratio(filing.assets - filing.equity, filing.equity),
      };
    });
  return { issuer, points, latest: points.at(-1) ?? null };
}

/** El mismo cierre del año anterior, para comparar sin estacionalidad. */
export const pointYearBefore = (credit: IssuerCredit): IssuerCreditPoint | null =>
  credit.latest ? (credit.points.find((p) => p.closeISO === yearBefore(credit.latest!.closeISO)) ?? null) : null;

/** Límites de la condición medida en data/credit/thinBalanceRecord.ts: si cambian, ese historial deja de valer. */
export const THIN_BALANCE = { liquidityToShortDebt: 0.5, equityToAssetsPct: 15 } as const;

/**
 * Poca caja y poco patrimonio a la vez. No es un pronóstico ni una calificación.
 * null si es un banco o si falta la caja o la deuda de corto plazo y el patrimonio solo no alcanza para descartarlo.
 */
export function isThinBalance(issuer: CreditIssuer, point: Pick<IssuerCreditPoint, "liquidityToShortDebt" | "equityToAssetsPct">): boolean | null {
  if (issuer.isBank) return null;
  if (point.equityToAssetsPct >= THIN_BALANCE.equityToAssetsPct) return false;
  if (point.liquidityToShortDebt === null) return null;
  return point.liquidityToShortDebt < THIN_BALANCE.liquidityToShortDebt;
}

export function medianOf(values: ReadonlyArray<number | null>): number | null {
  const sorted = values.filter((v): v is number => v !== null).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Trimestres sin balance usable entre el primero y el último. */
export function missingCloses(points: ReadonlyArray<Pick<IssuerCreditPoint, "closeISO">>): string[] {
  if (points.length === 0) return [];
  const present = new Set(points.map((p) => p.closeISO));
  const last = points[points.length - 1].closeISO;
  const missing: string[] = [];
  let [year, month] = points[0].closeISO.split("-").map(Number);
  for (;;) {
    month += 3;
    if (month > 12) [year, month] = [year + 1, month - 12];
    const closeISO = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    if (closeISO >= last) return missing;
    if (!present.has(closeISO)) missing.push(closeISO);
  }
}

/** Por qué no hay EBITDA de 12 meses en el último balance; null si lo hay. */
export function ebitdaGapReason({ issuer, latest }: IssuerCredit): string | null {
  if (!latest || latest.ebitda !== null) return null;
  if (issuer.isBank) return "No se aplica a un banco.";
  if (latest.filing.issues?.includes("ebitda-dudoso")) return "El EBITDA del último balance no es coherente y no se usa.";
  if (latest.filing.ebitda === null) return "El último balance no informa el EBITDA en la planilla de la CNV.";
  return "Falta el EBITDA de un balance anterior, o no se usa, y sin él no se pueden sumar los 12 meses.";
}
