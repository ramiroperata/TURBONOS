import { MIN_DAYS_TO_ANNUALIZE } from "@/engine/yieldToWorstEngine";
import type { IssuerCreditPoint } from "@/engine/issuerCredit";
import type { BondValuation, CorporateBondRow, CorporatePurchase, UsdYieldConvention } from "@/types/turbonos";

/** Rescate a opción del emisor: lo tiene, no lo tiene o no se pudo leer la cláusula. */
export type CallStatus = "CALLABLE" | "NOT_CALLABLE" | "UNVERIFIED";

export interface CorporateFilters {
  issuer: string | null;
  law: CorporateBondRow["item"]["law"] | null;
  /** Vence a más tardar el 31/12 de este año. */
  maxYear: number | null;
  /** TIR mínima, en la convención que se muestra. */
  minYieldPct: number | null;
  call: CallStatus | null;
}

export const NO_CORPORATE_FILTERS: CorporateFilters = { issuer: null, law: null, maxYear: null, minYieldPct: null, call: null };

/** Indicadores del emisor que se pueden ver y ordenar en la tabla de ONs. */
export const CORPORATE_CREDIT_KEYS = ["ebitda", "netDebt", "netDebtToEbitda", "ebitdaToFinanceCosts", "liabilitiesToEquity"] as const;
export type CorporateCreditKey = (typeof CORPORATE_CREDIT_KEYS)[number];

/** Lo que la tabla muestra además de cada fila, con el ticker del catálogo o el emisor como clave. */
export interface CorporateRowData {
  purchases?: Record<string, CorporatePurchase>;
  valuations?: Record<string, Pick<BondValuation, "technicalValue" | "parityPct" | "currentYieldPct">>;
  /** Último balance por emisor. */
  credits?: Record<string, Pick<IssuerCreditPoint, CorporateCreditKey> | null>;
}

export type CorporateSortKey =
  | CorporateCreditKey
  | "technicalValue"
  | "parity"
  | "currentYield"
  | "ticker"
  | "maturity"
  | "price"
  | "yield"
  | "worst"
  | "buyMep"
  | "buyCable"
  | "duration"
  | "rateRise"
  | "spread"
  | "coupon"
  | "volume";

export interface CorporateSort {
  key: CorporateSortKey;
  desc: boolean;
}

export const corporateYield = (row: CorporateBondRow, convention: UsdYieldConvention): number | null =>
  convention === "sa" ? row.impliedTirSaPct : row.impliedTirTeaPct;

export function callStatus({ item }: Pick<CorporateBondRow, "item">): CallStatus {
  if (!item.callTerms) return "UNVERIFIED";
  return item.callTerms.steps.length > 0 ? "CALLABLE" : "NOT_CALLABLE";
}

/** Las que cumplen todos los filtros. Con TIR mínima, una ON sin TIR queda afuera: no se sabe si la cumple. */
export function filterCorporateRows(
  rows: CorporateBondRow[],
  filters: CorporateFilters,
  convention: UsdYieldConvention
): CorporateBondRow[] {
  const { issuer, law, maxYear, minYieldPct, call } = filters;
  return rows.filter((row) => {
    if (issuer !== null && row.item.issuer !== issuer) return false;
    if (law !== null && row.item.law !== law) return false;
    if (maxYear !== null && Number(row.item.maturityDate.slice(0, 4)) > maxYear) return false;
    if (call !== null && callStatus(row) !== call) return false;
    const yieldPct = corporateYield(row, convention);
    return minYieldPct === null || (yieldPct !== null && yieldPct >= minYieldPct);
  });
}

function sortValue(row: CorporateBondRow, key: CorporateSortKey, data: CorporateRowData): number | string | null {
  const purchase = data.purchases?.[row.item.ticker];
  const valuation = data.valuations?.[row.item.ticker];
  switch (key) {
    case "ticker":
      return row.displayTicker;
    case "maturity":
      return row.item.maturityDate;
    case "price":
      return row.price;
    case "yield":
      return row.impliedTirTeaPct;
    case "worst": {
      const worst = row.yieldToWorst;
      // Un rescate a pocos días se muestra como resultado directo: no se ordena junto a tasas anuales.
      return worst && (worst.kind === "MATURITY" || worst.daysToDate >= MIN_DAYS_TO_ANNUALIZE) ? worst.teaPct : null;
    }
    case "buyMep":
      return purchase?.mep.teaPct ?? null;
    case "buyCable":
      return purchase?.cable.teaPct ?? null;
    case "technicalValue":
      return valuation?.technicalValue ?? null;
    case "parity":
      return valuation?.parityPct ?? null;
    case "currentYield":
      return valuation?.currentYieldPct ?? null;
    case "duration":
      return row.modifiedDuration;
    case "rateRise":
      return row.rateRisePct;
    case "spread":
      return row.spreadOverUstBps;
    case "coupon":
      return row.item.couponTnaPct;
    case "volume":
      return row.volumeArsM;
    default:
      return data.credits?.[row.item.issuer]?.[key] ?? null;
  }
}

/** Lo que no tiene dato va siempre al final; los empates, por vencimiento. */
export function sortCorporateRows(
  rows: CorporateBondRow[],
  sort: CorporateSort,
  data: CorporateRowData = {}
): CorporateBondRow[] {
  const direction = sort.desc ? -1 : 1;
  return rows
    .map((row) => ({ row, value: sortValue(row, sort.key, data) }))
    .sort((a, b) => {
      const tie =
        Number(b.row.price !== null) - Number(a.row.price !== null) ||
        a.row.item.maturityDate.localeCompare(b.row.item.maturityDate) ||
        a.row.displayTicker.localeCompare(b.row.displayTicker);
      if (a.value === null || b.value === null) return a.value === b.value ? tie : a.value === null ? 1 : -1;
      const diff =
        typeof a.value === "string" ? a.value.localeCompare(String(b.value)) : a.value - Number(b.value);
      return direction * diff || tie;
    })
    .map(({ row }) => row);
}

/** Distancia a la mediana de las ONs desde la que un spread se marca, en pb. */
export const OUTLIER_SPREAD_BPS = 400;

export interface YieldFlag {
  label: string;
  detail: string;
}

/**
 * Tasas que conviene mirar dos veces, por ticker del catálogo. No dice si la ON es buena o mala: dice
 * que el número se sale de lo común y por qué puede pasar. La mediana es la de todas las ONs en esa
 * especie, no la de las filtradas, para que una marca no dependa del filtro.
 */
export function flagCorporateYields(rows: CorporateBondRow[]): Record<string, YieldFlag> {
  const spreads = rows.flatMap((r) => (r.spreadOverUstBps === null ? [] : [r.spreadOverUstBps])).sort((a, b) => a - b);
  const mid = spreads.length / 2;
  const median = spreads.length === 0 ? null : (spreads[Math.floor(mid)] + spreads[Math.ceil(mid) - 1]) / 2;
  const flags: Record<string, YieldFlag> = {};
  for (const { item, impliedTirTeaPct, spreadOverUstBps } of rows) {
    if (impliedTirTeaPct === null || spreadOverUstBps === null || median === null) continue;
    if (impliedTirTeaPct < 0) {
      flags[item.ticker] = { label: "negativa", detail: "A este precio se paga más de lo que falta cobrar" };
    } else if (spreadOverUstBps < 0) {
      flags[item.ticker] = {
        label: "bajo el Treasury",
        detail: "Rinde menos que un bono del Tesoro de EE.UU. del mismo plazo: el precio puede estar viejo",
      };
    } else if (spreadOverUstBps - median > OUTLIER_SPREAD_BPS) {
      flags[item.ticker] = {
        label: "muy alta",
        detail: `Rinde más de ${OUTLIER_SPREAD_BPS} pb por encima de la mediana de las ONs: puede ser riesgo del emisor o un precio viejo`,
      };
    }
  }
  return flags;
}
