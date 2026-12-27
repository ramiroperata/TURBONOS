/** Qué indicadores de deuda se muestran y cómo se escriben. Sin los balances, para poder usarlo en cualquier pantalla. */
import type { IssuerCredit, IssuerCreditPoint } from "@/engine/issuerCredit";
import { formatNumberAR, formatPct } from "@/lib/format";

export type IndicatorKey =
  | "debt"
  | "netDebt"
  | "liquidity"
  | "ebitda"
  | "debtToEbitda"
  | "netDebtToEbitda"
  | "liquidityToShortDebt"
  | "shortDebtPct"
  | "ebitdaToFinanceCosts"
  | "equityToAssetsPct"
  | "liabilitiesToEquity";

export interface Indicator {
  key: IndicatorKey;
  label: string;
  /** Encabezado de columna. */
  short: string;
  help: string;
  format: (value: number | null) => string;
  /** Un monto depende del tamaño de la empresa: no se compara con la mediana. */
  isAmount?: boolean;
}

const amount = (v: number | null) => (v === null ? "sin dato" : formatNumberAR(v, 0));
const times = (v: number | null) => (v === null ? "sin dato" : `${formatNumberAR(v, 2)}x`);
const pct = (v: number | null) => (v === null ? "sin dato" : formatPct(v, 0));

export const INDICATORS: readonly Indicator[] = [
  { key: "debt", label: "Deuda financiera (US$ M)", short: "Deuda US$\u00a0M", help: "Préstamos y ONs, de corto y largo plazo, al A3500 del cierre.", format: amount, isAmount: true },
  { key: "liquidity", label: "Caja e inversiones corrientes (US$ M)", short: "Caja US$\u00a0M", help: "Efectivo más activos financieros corrientes.", format: amount, isAmount: true },
  { key: "netDebt", label: "Deuda neta (US$ M)", short: "Deuda neta US$\u00a0M", help: "Deuda menos caja e inversiones corrientes. Negativa: tiene más caja que deuda.", format: amount, isAmount: true },
  { key: "ebitda", label: "EBITDA, 12 meses (US$ M)", short: "EBITDA US$\u00a0M", help: "El que informa la empresa en la planilla de la CNV, o el de su balance si no coinciden, llevado a los últimos 12 meses.", format: amount, isAmount: true },
  { key: "debtToEbitda", label: "Deuda / EBITDA", short: "Deuda / EBITDA", help: "Años de EBITDA que hacen falta para cubrir la deuda.", format: times },
  { key: "netDebtToEbitda", label: "Deuda neta / EBITDA", short: "Deuda neta / EBITDA", help: "Lo mismo, después de usar la caja y las inversiones corrientes.", format: times },
  { key: "liquidityToShortDebt", label: "Caja e inversiones / deuda a 12 meses", short: "Caja / deuda 12\u00a0m", help: "1x: alcanza justo para la deuda que vence en los próximos 12 meses, sin refinanciar ni generar caja.", format: times },
  { key: "shortDebtPct", label: "Deuda que vence en 12 meses", short: "Vence 12\u00a0m", help: "Parte de la deuda financiera que vence dentro de los 12 meses del cierre.", format: pct },
  { key: "ebitdaToFinanceCosts", label: "EBITDA / costos financieros", short: "EBITDA / costos fin.", help: "Los costos financieros pueden incluir diferencias de cambio, además de los intereses: no es una cobertura de intereses pura.", format: times },
  { key: "equityToAssetsPct", label: "Patrimonio / activo", short: "Patrim. / activo", help: "Parte del activo financiada con capital propio.", format: pct },
  { key: "liabilitiesToEquity", label: "Endeudamiento (pasivo / patrimonio)", short: "Endeudamiento", help: "Todo lo que debe, no solo la deuda financiera, por cada peso de capital propio. En un banco incluye los depósitos.", format: times },
];

export const indicator = (key: IndicatorKey) => INDICATORS.find((i) => i.key === key)!;

/** Lo que tiene sentido en un banco. */
const BANK_INDICATORS: readonly IndicatorKey[] = ["liquidity", "equityToAssetsPct", "liabilitiesToEquity"];

/** Texto de un indicador, o "no aplica" en un banco. */
export const formatIndicator = (credit: Pick<IssuerCredit, "issuer">, point: IssuerCreditPoint | null, { key, format }: Indicator) =>
  credit.issuer.isBank && !BANK_INDICATORS.includes(key) ? "no aplica" : format(point ? point[key] : null);
