"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, Info, Share2, Wallet } from "lucide-react";
import { HISTORICAL_CRISES } from "@/data/research/presets";
import { analyzeCovariance } from "@/engine/research/covariance";
import { buildPortfolioXray } from "@/engine/research/xray";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { labelOf, type LabSettings, type LabWeight } from "@/lib/research/lab";
import { xrayAssetMetadata } from "@/lib/research/xrayMeta";
import { encodeXrayParams, XRAY_QUICK_PRESETS } from "@/lib/research/xrayUrl";
import type { CovarianceMethod } from "@/types/research";
import { OPTION_ON } from "../segmented";
import { BUTTON, num, pct, type ResearchTabProps } from "./shared";

const CARD = "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)]";
const LABEL = "text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--ink-muted)]";

export function ResearchXrayTab({
  active,
  benchmark,
  activeDataset,
  seriesById,
  isLoading,
  method,
  settings,
  canImportPortfolio,
  onImportPortfolio,
  onLoadPreset,
}: ResearchTabProps & {
  method: CovarianceMethod;
  settings: LabSettings;
  canImportPortfolio: boolean;
  onImportPortfolio: () => void;
  onLoadPreset: (name: string, weights: LabWeight[]) => void;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);

  const covariance = useMemo(
    () => (activeDataset ? analyzeCovariance(activeDataset.assetIds, activeDataset.returns, method) : null),
    [activeDataset, method]
  );

  const priceOnlyLabels = useMemo(() => {
    const usedIds = Object.keys(active.result?.spec.weights ?? {});
    return usedIds
      .filter((id) => seriesById[id]?.returnType === "price_return")
      .map((id) => labelOf(id));
  }, [active.result, seriesById]);

  const xray = useMemo(() => {
    if (!active.result) return null;
    return buildPortfolioXray({
      backtest: active.result,
      benchmark: benchmark ? { label: benchmark.label, result: benchmark.result } : null,
      covariance,
      crises: HISTORICAL_CRISES,
      labelOf,
      metaOf: xrayAssetMetadata,
      priceOnlyLabels,
    });
  }, [active.result, benchmark, covariance, priceOnlyLabels]);

  const handleCopyLink = async () => {
    try {
      const params = encodeXrayParams(active.portfolio, settings);
      const url = `${window.location.origin}${window.location.pathname}?${params.toString()}`;
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // Sin permiso de portapapeles: no interrumpir la vista.
    }
  };

  return (
    <div className="space-y-4">
      {/* Barra superior: presets rápidos, traer cartera y enlace compartible */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Carteras de ejemplo">
          <span className="mr-1 text-xs text-[var(--ink-muted)]">Probar:</span>
          {XRAY_QUICK_PRESETS.map((preset) => {
            const isSameName = active.portfolio.name === preset.name;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onLoadPreset(preset.name, preset.weights)}
                className={`min-h-8 cursor-pointer rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  isSameName
                    ? `border-transparent ${OPTION_ON}`
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canImportPortfolio && (
            <button type="button" onClick={onImportPortfolio} className={BUTTON}>
              <Wallet aria-hidden className="h-3.5 w-3.5" />
              Traer mi cartera
            </button>
          )}
          <button
            type="button"
            onClick={handleCopyLink}
            disabled={active.portfolio.weights.length === 0}
            className="accent-solid inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-[0.8125rem] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          >
            {copied ? <Check aria-hidden className="h-3.5 w-3.5" /> : <Share2 aria-hidden className="h-3.5 w-3.5" />}
            {copied ? "Enlace copiado" : "Copiar enlace"}
          </button>
        </div>
      </div>

      {!xray ? (
        <div className={`${CARD} py-10 text-center text-sm text-[var(--ink-secondary)]`}>
          {isLoading
            ? "Calculando radiografía sobre las series históricas en dólares…"
            : (active.problem ?? "Elegí al menos un activo o probá una cartera de ejemplo para ver la radiografía.")}
        </div>
      ) : (
        <>
          {/* En plata real */}
          <section aria-label="Resultado en dólares" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className={CARD}>
              <p className={LABEL}>Valor final</p>
              <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-[var(--ink-primary)]">
                {formatMoney(xray.moneySummary.finalValue, "USD", false, 0)}
              </p>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                {xray.moneySummary.netContributed !== xray.moneySummary.initialCapital
                  ? `Aportado neto: ${formatMoney(xray.moneySummary.netContributed, "USD", false, 0)}`
                  : `Capital inicial: ${formatMoney(xray.moneySummary.initialCapital, "USD", false, 0)}`}
              </p>
            </div>
            <div className={CARD}>
              <p className={LABEL}>Ganancia / pérdida neta</p>
              <p
                className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                  xray.moneySummary.netGainUsd >= 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"
                }`}
              >
                {formatMoney(xray.moneySummary.netGainUsd, "USD", true, 0)}
              </p>
              <p className="mt-0.5 text-xs tabular-nums text-[var(--ink-secondary)]">
                Total {formatPct(xray.moneySummary.totalReturnPct, 1, true)} · Anual {formatPct(xray.moneySummary.cagrPct, 1, true)}
              </p>
            </div>
            <div className={CARD}>
              <p className={LABEL}>Peor caída histórica</p>
              <p
                className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                  xray.moneySummary.worstDrawdownPct !== null && xray.moneySummary.worstDrawdownPct < 0
                    ? "text-[var(--signal-neg)]"
                    : "text-[var(--ink-primary)]"
                }`}
              >
                {formatPct(xray.moneySummary.worstDrawdownPct, 1)}
              </p>
              <p className="mt-0.5 text-xs tabular-nums text-[var(--ink-secondary)]">
                {formatMoney(xray.moneySummary.worstDrawdownUsd, "USD", true, 0)} pico a valle
                {xray.moneySummary.stillUnderwater
                  ? " · aún sin recuperar"
                  : xray.moneySummary.longestRecoveryDays !== null
                    ? ` · recup. máx. ${xray.moneySummary.longestRecoveryDays} d`
                    : ""}
              </p>
            </div>
            <div className={CARD}>
              <p className={LABEL}>Contra {benchmark ? benchmark.label : "benchmark"}</p>
              <p
                className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                  xray.moneySummary.vsBenchmarkReturnPct === null
                    ? "text-[var(--ink-primary)]"
                    : xray.moneySummary.vsBenchmarkReturnPct >= 0
                      ? "text-[var(--signal-pos)]"
                      : "text-[var(--signal-neg)]"
                }`}
              >
                {xray.moneySummary.vsBenchmarkReturnPct === null
                  ? "s/d"
                  : `${xray.moneySummary.vsBenchmarkReturnPct >= 0 ? "+" : ""}${formatNumberAR(xray.moneySummary.vsBenchmarkReturnPct, 1)} pp`}
              </p>
              <p className="mt-0.5 text-xs tabular-nums text-[var(--ink-secondary)]">
                {benchmark
                  ? `${formatMoney(xray.moneySummary.vsBenchmarkFinalUsd, "USD", true, 0)} vs ${benchmark.label}`
                  : "Elegí un benchmark arriba"}
              </p>
            </div>
          </section>

          {/* Hallazgos objetivos */}
          <section className={CARD}>
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Hallazgos objetivos</h3>
              <span className="text-[0.6875rem] text-[var(--ink-muted)]">
                {xray.moneySummary.startDate && xray.moneySummary.endDate
                  ? `${formatDateAR(xray.moneySummary.startDate)} – ${formatDateAR(xray.moneySummary.endDate)} (${xray.moneySummary.tradingDays} ruedas)`
                  : `${xray.moneySummary.tradingDays} ruedas`}
              </span>
            </div>
            {xray.findings.length === 0 ? (
              <p className="text-xs text-[var(--ink-secondary)]">
                No se detectaron alertas de concentración, caída severa ni muestra corta con los umbrales actuales.
              </p>
            ) : (
              <ul className="space-y-2">
                {xray.findings.map((f) => (
                  <li
                    key={f.id}
                    className={`flex items-start gap-2.5 rounded-lg border border-[var(--border-hairline)] px-3 py-2 text-xs ${
                      f.severity === "warn" ? "bg-[var(--signal-warn-soft)]" : "bg-[var(--surface-subtle)]"
                    }`}
                  >
                    {f.severity === "warn" ? (
                      <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--signal-warn)]" />
                    ) : (
                      <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" />
                    )}
                    <div className="min-w-0">
                      <p className="font-semibold text-[var(--ink-primary)]">{f.title}</p>
                      <p className="mt-0.5 text-[var(--ink-secondary)]">{f.detail}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-[0.6875rem] text-[var(--ink-muted)]">
              Diagnóstico descriptivo sobre historia real; no es recomendación de inversión.
            </p>
          </section>

          {/* Concentración real y balance de riesgo */}
          <div className="grid gap-4 lg:grid-cols-2">
            <section className={CARD}>
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Concentración real</h3>
              <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <dt className={LABEL}>N efectivo</dt>
                  <dd className="mt-0.5 font-mono text-base font-semibold tabular-nums text-[var(--ink-primary)]">
                    {formatNumberAR(xray.concentration.effectiveN, 1)}
                  </dd>
                  <dd className="text-[0.6875rem] text-[var(--ink-muted)]">de {xray.concentration.assetCount}</dd>
                </div>
                <div>
                  <dt className={LABEL}>Top 1</dt>
                  <dd className="mt-0.5 font-mono text-base font-semibold tabular-nums text-[var(--ink-primary)]">
                    {xray.concentration.top1 ? formatPct(xray.concentration.top1.weightPct, 1) : "—"}
                  </dd>
                  <dd className="truncate text-[0.6875rem] text-[var(--ink-muted)]">
                    {xray.concentration.top1?.label ?? ""}
                  </dd>
                </div>
                <div>
                  <dt className={LABEL}>Top 3</dt>
                  <dd className="mt-0.5 font-mono text-base font-semibold tabular-nums text-[var(--ink-primary)]">
                    {formatPct(xray.concentration.top3Pct, 1)}
                  </dd>
                </div>
                <div>
                  <dt className={LABEL}>Riesgo AR</dt>
                  <dd className="mt-0.5 font-mono text-base font-semibold tabular-nums text-[var(--ink-primary)]">
                    {formatPct(xray.concentration.argentinaWeightPct, 1)}
                  </dd>
                </div>
              </dl>

              <div className="mt-4 space-y-2">
                {xray.concentration.byGroup.map((g) => (
                  <div key={g.key}>
                    <div className="flex justify-between text-xs">
                      <span className="text-[var(--ink-secondary)]">{g.label}</span>
                      <span className="font-mono font-medium tabular-nums text-[var(--ink-primary)]">
                        {formatPct(g.weightPct, 1)}
                      </span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                      <div
                        className="h-full rounded-full bg-[var(--data-series-1)]"
                        style={{ width: `${Math.min(100, Math.max(0, g.weightPct))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              {xray.concentration.economicGroups.some((g) => g.tickers.length >= 2 || g.weightPct >= 25) && (
                <div className="mt-4 border-t border-[var(--border-hairline)] pt-3">
                  <p className={LABEL}>Emisores / grupos económicos</p>
                  <ul className="mt-2 space-y-1.5 text-xs">
                    {xray.concentration.economicGroups
                      .filter((g) => g.tickers.length >= 2 || g.weightPct >= 25)
                      .map((g) => (
                        <li key={g.name} className="flex items-baseline justify-between gap-2">
                          <span className="min-w-0 truncate text-[var(--ink-secondary)]">
                            <span className="font-medium text-[var(--ink-primary)]">{g.name}</span>{" "}
                            ({g.tickers.join(", ")})
                          </span>
                          <span className="shrink-0 font-mono font-medium tabular-nums text-[var(--ink-primary)]">
                            {formatPct(g.weightPct, 1)}
                          </span>
                        </li>
                      ))}
                  </ul>
                </div>
              )}
            </section>

            <section className={CARD}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Peso vs aporte al riesgo</h3>
                <span className="text-[0.6875rem] tabular-nums text-[var(--ink-muted)]">
                  Vol. {formatPct(xray.moneySummary.annualizedVolPct, 1)} · Sharpe {num(xray.moneySummary.sharpe, 2)}
                </span>
              </div>
              {!xray.riskBalance ? (
                <p className="mt-4 text-xs text-[var(--ink-secondary)]">
                  Hace falta más historia en común para calcular la descomposición de volatilidad.
                </p>
              ) : (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                        <th className="py-1.5 pr-2 text-left font-semibold">Activo</th>
                        <th className="px-2 py-1.5 text-right font-semibold">Peso</th>
                        <th className="px-2 py-1.5 text-right font-semibold">Riesgo</th>
                        <th className="py-1.5 pl-2 text-right font-semibold">Dif.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                      {xray.riskBalance.rows.map((r) => (
                        <tr key={r.id}>
                          <td className="py-1.5 pr-2 font-sans font-medium text-[var(--ink-primary)]">{r.label}</td>
                          <td className="px-2 py-1.5 text-right text-[var(--ink-secondary)]">{formatPct(r.weightPct, 1)}</td>
                          <td className="px-2 py-1.5 text-right font-semibold text-[var(--ink-primary)]">
                            {formatPct(r.riskSharePct, 1)}
                          </td>
                          <td
                            className={`py-1.5 pl-2 text-right ${
                              r.mismatchPp >= 15
                                ? "font-semibold text-[var(--signal-warn)]"
                                : "text-[var(--ink-muted)]"
                            }`}
                          >
                            {r.mismatchPp > 0 ? "+" : ""}
                            {formatNumberAR(r.mismatchPp, 1)} pp
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          {/* Crisis históricas y pruebas de estrés */}
          <div className="grid gap-4 lg:grid-cols-2">
            <section className={CARD}>
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Crisis históricas</h3>
              {xray.crises.covered.length === 0 ? (
                <p className="mt-3 text-xs text-[var(--ink-secondary)]">
                  El período analizado no cubre ninguna de las crisis históricas de referencia.
                </p>
              ) : (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                        <th className="py-1.5 pr-2 text-left font-semibold">Episodio</th>
                        <th className="px-2 py-1.5 text-right font-semibold">Cartera</th>
                        <th className="px-2 py-1.5 text-right font-semibold">Peor caída</th>
                        {benchmark && (
                          <th className="py-1.5 pl-2 text-right font-semibold">{benchmark.label}</th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                      {xray.crises.covered.map(({ portfolio: c, benchmark: b }) => (
                        <tr key={c.crisis.id}>
                          <td className="py-2 pr-2 font-sans text-[var(--ink-primary)]">
                            <span className="font-medium">{c.crisis.label}</span>
                          </td>
                          <td
                            className={`px-2 py-2 text-right font-semibold ${
                              (c.totalReturn ?? 0) >= 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"
                            }`}
                          >
                            {pct(c.totalReturn, 1, true)}
                          </td>
                          <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                            {pct(c.maxDrawdown, 1)}
                          </td>
                          {benchmark && (
                            <td className="py-2 pl-2 text-right text-[var(--ink-secondary)]">
                              {b ? pct(b.totalReturn, 1, true) : "—"}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {xray.crises.uncoveredCount > 0 && (
                <p className="mt-2 text-[0.6875rem] text-[var(--ink-muted)]">
                  {xray.crises.uncoveredCount} episodio{xray.crises.uncoveredCount === 1 ? "" : "s"} fuera del período común.
                </p>
              )}
            </section>

            <section className={CARD}>
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Pruebas de estrés (hipotéticas)</h3>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                      <th className="py-1.5 pr-2 text-left font-semibold">Escenario</th>
                      <th className="px-2 py-1.5 text-right font-semibold">Impacto %</th>
                      <th className="py-1.5 pl-2 text-right font-semibold">En US$</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                    {xray.stress.map(({ scenario, result }) => (
                      <tr key={scenario.id} title={scenario.note}>
                        <td className="py-2 pr-2 font-sans font-medium text-[var(--ink-primary)]">
                          {scenario.label}
                        </td>
                        <td
                          className={`px-2 py-2 text-right font-semibold ${
                            result.portfolioReturn >= 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"
                          }`}
                        >
                          {pct(result.portfolioReturn, 1, true)}
                        </td>
                        <td className="py-2 pl-2 text-right text-[var(--ink-secondary)]">
                          {formatMoney(result.pnlUsd, "USD", true, 0)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-[0.6875rem] text-[var(--ink-muted)]">
                Shocks fijos por grupo sobre el capital inicial ({formatMoney(xray.moneySummary.initialCapital, "USD", false, 0)}).
              </p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
