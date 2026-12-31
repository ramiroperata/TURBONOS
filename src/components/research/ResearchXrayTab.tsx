"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, Info, Share2 } from "lucide-react";
import { HISTORICAL_CRISES } from "@/data/research/presets";
import { analyzeCovariance } from "@/engine/research/covariance";
import { buildPortfolioXray, type XrayRiskRow } from "@/engine/research/xray";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { labelOf, type LabSettings, type LabWeight } from "@/lib/research/lab";
import { xrayAssetMetadata } from "@/lib/research/xrayMeta";
import { encodeXrayParams, XRAY_QUICK_PRESETS } from "@/lib/research/xrayUrl";
import type { CovarianceMethod } from "@/types/research";
import { CardNote, HowItWorks } from "../macro/parts";
import { Card, DataTable, EmptyChart, Figures, Kpi, type DataColumn, type Figure } from "../portfolio/ui";
import { OPTION_ON } from "../segmented";
import { num, pct, type ResearchTabProps } from "./shared";

const LABEL = "text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--ink-muted)]";

export function ResearchXrayTab({
  active,
  benchmark,
  activeDataset,
  seriesById,
  isLoading,
  method,
  settings,
  onLoadPreset,
}: ResearchTabProps & {
  method: CovarianceMethod;
  settings: LabSettings;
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

  const concentrationFigures: Figure[] = xray
    ? [
        {
          label: "N efectivo",
          value: formatNumberAR(xray.concentration.effectiveN, 1),
          hint: `de ${xray.concentration.assetCount}`,
          help: "Cantidad de activos equivalentes según los pesos (1 / Σ peso²).",
        },
        {
          label: "Top 1",
          value: xray.concentration.top1 ? formatPct(xray.concentration.top1.weightPct, 1) : "—",
          hint: xray.concentration.top1?.label,
        },
        {
          label: "Top 3",
          value: formatPct(xray.concentration.top3Pct, 1),
        },
        {
          label: "Riesgo AR",
          value: formatPct(xray.concentration.argentinaWeightPct, 1),
        },
      ]
    : [];

  const riskColumns: DataColumn<XrayRiskRow>[] = [
    { key: "asset", header: "Activo", align: "left", cell: (r) => <span className="font-sans font-medium text-[var(--ink-primary)]">{r.label}</span> },
    { key: "weight", header: "Peso", cell: (r) => <span className="text-[var(--ink-secondary)]">{formatPct(r.weightPct, 1)}</span> },
    { key: "risk", header: "Riesgo", cell: (r) => <span className="font-semibold text-[var(--ink-primary)]">{formatPct(r.riskSharePct, 1)}</span> },
    {
      key: "diff",
      header: "Dif.",
      cell: (r) => (
        <span className={r.mismatchPp >= 15 ? "font-semibold text-[var(--signal-warn)]" : "text-[var(--ink-muted)]"}>
          {r.mismatchPp > 0 ? "+" : ""}
          {formatNumberAR(r.mismatchPp, 1)} pp
        </span>
      ),
    },
  ];

  type CrisisRow = NonNullable<typeof xray>["crises"]["covered"][number];
  const crisisColumns: DataColumn<CrisisRow>[] = [
    { key: "episode", header: "Episodio", align: "left", cell: ({ portfolio: c }) => <span className="font-sans font-medium text-[var(--ink-primary)]">{c.crisis.label}</span> },
    {
      key: "portfolio",
      header: "Cartera",
      cell: ({ portfolio: c }) => (
        <span className={`font-semibold ${(c.totalReturn ?? 0) >= 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}`}>
          {pct(c.totalReturn, 1, true)}
        </span>
      ),
    },
    { key: "drawdown", header: "Peor caída", cell: ({ portfolio: c }) => <span className="text-[var(--ink-secondary)]">{pct(c.maxDrawdown, 1)}</span> },
    ...(benchmark
      ? [
          {
            key: "benchmark",
            header: benchmark.label,
            cell: ({ benchmark: b }: CrisisRow) => <span className="text-[var(--ink-secondary)]">{b ? pct(b.totalReturn, 1, true) : "—"}</span>,
          },
        ]
      : []),
  ];

  type StressRow = NonNullable<typeof xray>["stress"][number];
  const stressColumns: DataColumn<StressRow>[] = [
    {
      key: "scenario",
      header: "Escenario",
      align: "left",
      cell: ({ scenario }) => (
        <span title={scenario.note} className="font-sans font-medium text-[var(--ink-primary)]">
          {scenario.label}
        </span>
      ),
    },
    {
      key: "impactPct",
      header: "Impacto %",
      cell: ({ result }) => (
        <span className={`font-semibold ${result.portfolioReturn >= 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}`}>
          {pct(result.portfolioReturn, 1, true)}
        </span>
      ),
    },
    { key: "impactUsd", header: "En US$", cell: ({ result }) => <span className="text-[var(--ink-secondary)]">{formatMoney(result.pnlUsd, "USD", true, 0)}</span> },
  ];

  return (
    <div className="space-y-4">
      {/* Barra superior: presets rápidos y enlace compartible */}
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

      {!xray ? (
        <EmptyChart
          text={
            isLoading
              ? "Calculando radiografía sobre las series históricas en dólares…"
              : (active.problem ?? "Elegí al menos un activo o probá una cartera de ejemplo para ver la radiografía.")
          }
        />
      ) : (
        <>
          {/* En plata real */}
          <section aria-label="Resultado en dólares" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Kpi
              label="Valor final"
              value={formatMoney(xray.moneySummary.finalValue, "USD", false, 0)}
              hint={
                xray.moneySummary.netContributed !== xray.moneySummary.initialCapital
                  ? `Aportado neto: ${formatMoney(xray.moneySummary.netContributed, "USD", false, 0)}`
                  : `Capital inicial: ${formatMoney(xray.moneySummary.initialCapital, "USD", false, 0)}`
              }
            />
            <Kpi
              label="Ganancia / pérdida neta"
              value={formatMoney(xray.moneySummary.netGainUsd, "USD", true, 0)}
              tone={xray.moneySummary.netGainUsd}
              hint={`Total ${formatPct(xray.moneySummary.totalReturnPct, 1, true)} · Anual ${formatPct(xray.moneySummary.cagrPct, 1, true)}`}
            />
            <Kpi
              label="Peor caída histórica"
              value={formatPct(xray.moneySummary.worstDrawdownPct, 1)}
              tone={xray.moneySummary.worstDrawdownPct !== null && xray.moneySummary.worstDrawdownPct < 0 ? xray.moneySummary.worstDrawdownPct : null}
              hint={`${formatMoney(xray.moneySummary.worstDrawdownUsd, "USD", true, 0)} pico a valle${
                xray.moneySummary.stillUnderwater
                  ? " · aún sin recuperar"
                  : xray.moneySummary.longestRecoveryDays !== null
                    ? ` · recup. máx. ${xray.moneySummary.longestRecoveryDays} d`
                    : ""
              }`}
            />
            <Kpi
              label={`Contra ${benchmark ? benchmark.label : "benchmark"}`}
              value={
                xray.moneySummary.vsBenchmarkReturnPct === null
                  ? "s/d"
                  : `${xray.moneySummary.vsBenchmarkReturnPct >= 0 ? "+" : ""}${formatNumberAR(xray.moneySummary.vsBenchmarkReturnPct, 1)} pp`
              }
              tone={xray.moneySummary.vsBenchmarkReturnPct}
              hint={
                benchmark
                  ? `${formatMoney(xray.moneySummary.vsBenchmarkFinalUsd, "USD", true, 0)} vs ${benchmark.label}`
                  : "Sin benchmark configurado"
              }
            />
          </section>

          {/* Hallazgos objetivos */}
          <Card
            id="inv-xray-hallazgos"
            title="Hallazgos objetivos"
            note={
              xray.moneySummary.startDate && xray.moneySummary.endDate
                ? `${formatDateAR(xray.moneySummary.startDate)} – ${formatDateAR(xray.moneySummary.endDate)} (${formatNumberAR(xray.moneySummary.tradingDays, 0)} ruedas)`
                : `${formatNumberAR(xray.moneySummary.tradingDays, 0)} ruedas`
            }
          >
            {xray.findings.length === 0 ? (
              <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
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
            <HowItWorks>Diagnóstico descriptivo sobre historia real; no es recomendación de inversión.</HowItWorks>
          </Card>

          {/* Concentración real y balance de riesgo */}
          <div className="grid gap-4 lg:grid-cols-2">
            <Card id="inv-xray-concentracion" title="Concentración real" note="Pesos efectivos por grupo de activos y emisores compartidos.">
              <Figures items={concentrationFigures} />

              <div className="space-y-2">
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
            </Card>

            <Card
              id="inv-xray-riesgo"
              title="Peso vs aporte al riesgo"
              note={`Vol. ${formatPct(xray.moneySummary.annualizedVolPct, 1)} · Sharpe ${num(xray.moneySummary.sharpe, 2)}`}
            >
              {!xray.riskBalance ? (
                <EmptyChart text="Hace falta más historia en común para calcular la descomposición de volatilidad." />
              ) : (
                <div tabIndex={0} role="region" aria-label="Peso versus aporte al riesgo" className="macro-scroll overflow-x-auto">
                  <div className="min-w-[20rem]">
                    <DataTable
                      caption="Comparación entre el peso en capital y el aporte al riesgo de cada activo"
                      rows={xray.riskBalance.rows}
                      rowKey={(r) => r.id}
                      columns={riskColumns}
                    />
                  </div>
                </div>
              )}
            </Card>
          </div>

          {/* Crisis históricas y pruebas de estrés */}
          <div className="grid gap-4 lg:grid-cols-2">
            <Card id="inv-xray-crisis" title="Crisis históricas" note="Desempeño real dentro del período cubierto.">
              {xray.crises.covered.length === 0 ? (
                <EmptyChart text="El período analizado no cubre ninguna de las crisis históricas de referencia." />
              ) : (
                <div tabIndex={0} role="region" aria-label="Crisis históricas" className="macro-scroll overflow-x-auto">
                  <div className="min-w-[22rem]">
                    <DataTable
                      caption="Comportamiento de la cartera en crisis históricas"
                      rows={xray.crises.covered}
                      rowKey={({ portfolio: c }) => c.crisis.id}
                      columns={crisisColumns}
                    />
                  </div>
                </div>
              )}
              {xray.crises.uncoveredCount > 0 && (
                <CardNote>
                  {xray.crises.uncoveredCount} episodio{xray.crises.uncoveredCount === 1 ? "" : "s"} fuera del período común.
                </CardNote>
              )}
            </Card>

            <Card id="inv-xray-estres" title="Pruebas de estrés (hipotéticas)" note="Escenarios hipotéticos por grupo de activos.">
              <div tabIndex={0} role="region" aria-label="Pruebas de estrés hipotéticas" className="macro-scroll overflow-x-auto">
                <div className="min-w-[20rem]">
                  <DataTable
                    caption="Impacto hipotético de escenarios de estrés sobre el capital inicial"
                    rows={xray.stress}
                    rowKey={({ scenario }) => scenario.id}
                    columns={stressColumns}
                  />
                </div>
              </div>
              <HowItWorks>
                Shocks fijos por grupo sobre el capital inicial ({formatMoney(xray.moneySummary.initialCapital, "USD", false, 0)}).
              </HowItWorks>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
