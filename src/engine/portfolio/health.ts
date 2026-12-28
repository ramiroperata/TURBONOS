import { formatMoney, formatPct } from "@/lib/format";
import type { DataQualityMeta } from "@/types/portfolioV2";

/**
 * Evaluador determinístico de salud y calidad de datos de la cartera (Fase 1, RFC §6).
 * Sin modelos ni opiniones: cada semáforo responde a un umbral verificable.
 */

export type HealthSeverity = "ok" | "warn" | "error";

export type HealthIndicatorId =
  | "live_price_coverage"
  | "stale_prices"
  | "missing_historical_fx"
  | "negative_cash"
  | "missing_history_series"
  | "equity_price_return_only"
  | "local_persistence_backup"
  | "nav_reconciliation";

export interface HealthIndicator {
  id: HealthIndicatorId;
  label: string;
  severity: HealthSeverity;
  summary: string;
  affectedIds: string[];
  action?: string;
}

export interface PortfolioHealthReport {
  overallStatus: HealthSeverity;
  okCount: number;
  warnCount: number;
  errorCount: number;
  indicators: HealthIndicator[];
}

export interface PortfolioHealthInput {
  quality: DataQualityMeta;
  /** % del NAV en activos con precio stale (> 3 ruedas hábiles). */
  staleSharePct?: number;
  /** Identificadores de series históricas faltantes o truncadas. */
  missingHistoryIds?: readonly string[];
  /** % del NAV afectado por series históricas faltantes. */
  missingHistoryNavPct?: number;
  /** Estado de persistencia del navegador. */
  storageStatus?: "persisted" | "temporary" | "unsupported";
  /** Antigüedad del último respaldo exportado en días; null si nunca se exportó. */
  backupAgeDays?: number | null;
  /** Detalle del último error de escritura local; null si no hubo fallos. */
  lastWriteError?: string | null;
  /** El usuario eligió medir sin caja: el descubierto sigue siendo cierto, pero ya no falsea el patrimonio. */
  investedOnly?: boolean;
}

const fmtPct = (v: number): string => formatPct(v, 1);

export function evaluatePortfolioHealth(input: PortfolioHealthInput): PortfolioHealthReport {
  const {
    quality,
    staleSharePct = 0,
    missingHistoryIds = [],
    missingHistoryNavPct = 0,
    storageStatus = "temporary",
    backupAgeDays = null,
    lastWriteError = null,
    investedOnly = false,
  } = input;

  const indicators: HealthIndicator[] = [];

  // 1. Cobertura de precios vivos.
  const hasMissingPrices = quality.missingPriceIds.length > 0;
  const coverageSeverity: HealthSeverity =
    hasMissingPrices || (quality.coveragePct !== null && quality.coveragePct < 85)
      ? "error"
      : quality.coveragePct === null || quality.coveragePct < 98
        ? "warn"
        : "ok";
  indicators.push({
    id: "live_price_coverage",
    label: "Cobertura de precios vivos",
    severity: coverageSeverity,
    summary: hasMissingPrices
      ? `${quality.missingPriceIds.length} activo(s) sin precio de mercado. ${quality.coveragePct === null ? "No se puede medir cuánto pesan." : `Contándolos a su costo, el ${fmtPct(quality.coveragePct)} de la cartera tiene precio.`}`
      : quality.coveragePct === null
        ? "No se puede medir: falta el dólar para valuar algún activo."
        : `${fmtPct(quality.coveragePct)} del patrimonio con precio real de mercado.`,
    affectedIds: [...quality.missingPriceIds],
    action:
      coverageSeverity === "ok"
        ? undefined
        : "Revisá las especies sin cotización; no suman al patrimonio hasta contar con precio real.",
  });

  // 2. Precios desactualizados (> 3 ruedas hábiles).
  const staleCount = quality.staleIds.length;
  const staleSeverity: HealthSeverity =
    staleCount >= 3 || staleSharePct > 10 ? "error" : staleCount >= 1 ? "warn" : "ok";
  indicators.push({
    id: "stale_prices",
    label: "Precios desactualizados",
    severity: staleSeverity,
    summary:
      staleCount === 0
        ? "Ningún activo con más de 3 ruedas sin precio nuevo."
        : `${staleCount} activo(s) con más de 3 ruedas sin precio nuevo (${fmtPct(staleSharePct)} del patrimonio).`,
    affectedIds: [...quality.staleIds],
    action:
      staleSeverity === "ok" ? undefined : "Verificá la liquidez o la última rueda operada de esos activos.",
  });

  // 3. Operaciones sin FX histórico (MEP/CCL).
  const missingFxCount = quality.missingFxEventIds.length;
  indicators.push({
    id: "missing_historical_fx",
    label: "Operaciones sin FX histórico",
    severity: missingFxCount > 0 ? "warn" : "ok",
    summary:
      missingFxCount === 0
        ? "Todas las operaciones cuentan con tipo de cambio histórico."
        : `${missingFxCount} operación(es) sin MEP/CCL histórico; el costo en USD queda en sin dato.`,
    affectedIds: [...quality.missingFxEventIds],
    action: missingFxCount > 0 ? "Completá el dólar MEP/CCL histórico de esas operaciones." : undefined,
  });

  // 4. Caja negativa (descubierto sin depósito cargado).
  const negCash = quality.negativeCashAccounts.filter((a) => a.balance < -0.01);
  indicators.push({
    id: "negative_cash",
    label: "Caja negativa",
    severity: negCash.length === 0 ? "ok" : investedOnly ? "warn" : "error",
    summary:
      negCash.length === 0
        ? "Todas las cuentas tienen saldo liquidado no negativo."
        : `${negCash.length} cuenta(s)/moneda(s) en descubierto implícito (sin depósitos cargados).${investedOnly ? " Se mide sin caja." : ""}`,
    affectedIds: negCash.map((a) => `${a.accountId}:${a.currency}`),
    action:
      negCash.length > 0
        ? "Cargá los depósitos o el saldo inicial real; el sistema no crea depósitos automáticos."
        : undefined,
  });

  // 5. Series históricas truncadas o faltantes.
  const missingHistCount = missingHistoryIds.length;
  const histSeverity: HealthSeverity =
    missingHistoryNavPct > 20 ? "error" : missingHistCount > 0 ? "warn" : "ok";
  indicators.push({
    id: "missing_history_series",
    label: "Series históricas",
    severity: histSeverity,
    summary:
      missingHistCount === 0
        ? "Todas las series históricas solicitadas están completas."
        : `${missingHistCount} serie(s) sin historia (${fmtPct(missingHistoryNavPct)} del patrimonio).`,
    affectedIds: [...missingHistoryIds],
    action:
      histSeverity === "ok"
        ? undefined
        : "Esas especies quedan marcadas como sin serie para TWR/riesgo hasta que exista historia.",
  });

  // 6. Retorno de renta variable sin dividendos históricos (informativo).
  const priceOnlyCount = quality.priceReturnOnlyIds.length;
  indicators.push({
    id: "equity_price_return_only",
    label: "Acciones sin dividendos cargados",
    severity: priceOnlyCount > 0 ? "warn" : "ok",
    summary:
      priceOnlyCount === 0
        ? "Sin acciones o CEDEARs pendientes de dividendos."
        : `${priceOnlyCount} acción(es)/CEDEAR(s) se miden solo por precio hasta cargar dividendos.`,
    affectedIds: [...quality.priceReturnOnlyIds],
  });

  // 7. Persistencia local y antigüedad de respaldo.
  let persistenceSeverity: HealthSeverity;
  let persistenceSummary: string;
  let persistenceAction: string | undefined;
  if (lastWriteError !== null) {
    persistenceSeverity = "error";
    persistenceSummary = `Falló la última escritura local: ${lastWriteError}`;
    persistenceAction = "Exportá un respaldo JSON inmediatamente y revisá la cuota del navegador.";
  } else if (storageStatus === "persisted" && backupAgeDays !== null && backupAgeDays < 30) {
    persistenceSeverity = "ok";
    persistenceSummary = `Almacenamiento persistente activo; último respaldo hace ${Math.floor(backupAgeDays)} día(s).`;
  } else {
    persistenceSeverity = "warn";
    const parts: string[] = [];
    if (storageStatus !== "persisted") {
      parts.push(
        storageStatus === "unsupported"
          ? "navegador sin confirmación de persistencia"
          : "almacenamiento temporal (el navegador puede limpiarlo)"
      );
    }
    if (backupAgeDays === null) {
      parts.push("sin respaldo JSON exportado");
    } else if (backupAgeDays >= 30) {
      parts.push(`último respaldo hace ${Math.floor(backupAgeDays)} día(s)`);
    }
    persistenceSummary = `Atención: ${parts.join(" y ")}.`;
    persistenceAction = "Exportá un respaldo JSON v3 y aceptá el permiso de almacenamiento persistente.";
  }
  indicators.push({
    id: "local_persistence_backup",
    label: "Respaldo y persistencia local",
    severity: persistenceSeverity,
    summary: persistenceSummary,
    affectedIds: [],
    action: persistenceAction,
  });

  // 8. Dos controles: los dos libros valen lo mismo, y cada resultado explica la plata que movió el activo.
  const { reconciliationDiff: diff, resultGaps: gaps } = quality;
  const isApart = diff !== null && !(diff < 0.01);
  const reconProblems = [
    ...(isApart ? [`El patrimonio difiere en ${formatMoney(diff, "ARS", false, 2)} entre los dos libros.`] : []),
    ...(gaps.length > 0 ? [`El resultado no explica la plata de ${gaps.map((g) => `${g.symbol} (${formatMoney(g.diffArs, "ARS", true, 0)})`).join(", ")}.`] : []),
  ];
  indicators.push({
    id: "nav_reconciliation",
    label: "Reconciliación patrimonial",
    severity: reconProblems.length > 0 ? "error" : diff === null ? "warn" : "ok",
    summary:
      reconProblems.length > 0
        ? reconProblems.join(" ")
        : diff === null
          ? "No se pudo comparar: falta el dólar de algún saldo."
          : "Los dos libros valen lo mismo y el resultado de cada activo coincide con la plata que movió.",
    affectedIds: gaps.map((g) => g.symbol),
    action: reconProblems.length > 0 ? "Revisá esos movimientos en Operaciones: falta o sobra algo en el patrimonio o en el resultado." : undefined,
  });

  const errorCount = indicators.filter((i) => i.severity === "error").length;
  const warnCount = indicators.filter((i) => i.severity === "warn").length;
  const okCount = indicators.length - errorCount - warnCount;
  const overallStatus: HealthSeverity = errorCount > 0 ? "error" : warnCount > 0 ? "warn" : "ok";

  return { overallStatus, okCount, warnCount, errorCount, indicators };
}
