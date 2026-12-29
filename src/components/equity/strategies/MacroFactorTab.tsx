"use client";

import { useMemo, useState } from "react";
import type { LevelPoint } from "@/engine/equity/riskProfile";
import { buildMacroFactorDashboard, type MacroFactorInputItem } from "@/engine/equity/strategiesMacro";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import { OPTION_ON, SEGMENT_ON } from "../../segmented";
import { CARD, Stat, StatStrip, TableSkeleton, ThinTag } from "../equityParts";

const EMBI_PRESETS = [400, 500, 600, 800, 1000, 1200] as const;
const SPY_SHOCKS = [-10, -5, 0, 5, 10] as const;
const HORIZONS = [4, 8, 12] as const;

function signedTone(v: number | null) {
  if (v === null || !Number.isFinite(v)) return "text-[var(--ink-muted)]";
  if (v > 0.5) return "font-semibold text-[var(--signal-pos)]";
  if (v < -0.5) return "font-semibold text-[var(--signal-neg)]";
  return "text-[var(--ink-secondary)]";
}

function residualZTone(z: number | null, isReliable: boolean) {
  if (z === null || !isReliable) return "text-[var(--ink-muted)]";
  if (z <= -1.5) return "font-semibold text-[var(--signal-pos)]";
  if (z >= 1.5) return "font-semibold text-[var(--signal-warn)]";
  return "text-[var(--ink-secondary)]";
}

export function MacroFactorTab({
  items,
  embi,
  spy,
  isLoading,
  onOpen,
}: {
  items: readonly MacroFactorInputItem[];
  embi: readonly LevelPoint[];
  spy: readonly LevelPoint[];
  isLoading: boolean;
  onOpen: (symbol: string) => void;
}) {
  const [targetEmbi, setTargetEmbi] = useState<number>(500);
  const [spyShockPct, setSpyShockPct] = useState<number>(0);
  const [horizonWeeks, setHorizonWeeks] = useState<number>(4);
  const [onlyMerval, setOnlyMerval] = useState<boolean>(true);
  const [sortBy, setSortBy] = useState<"residualZ" | "embi" | "scenario" | "r2">("residualZ");

  const dashboard = useMemo(
    () =>
      buildMacroFactorDashboard({
        items,
        embi,
        spy,
        targetEmbi,
        spyShockPct,
        horizonWeeks,
      }),
    [items, embi, spy, targetEmbi, spyShockPct, horizonWeeks]
  );

  const visibleRows = useMemo(() => {
    const base = onlyMerval ? dashboard.rows.filter((r) => r.isMerval) : dashboard.rows;
    return [...base].sort((a, b) => {
      if (sortBy === "embi") return (a.embiElasticityPct ?? 0) - (b.embiElasticityPct ?? 0);
      if (sortBy === "scenario") return (b.scenarioReturnPct ?? -Infinity) - (a.scenarioReturnPct ?? -Infinity);
      if (sortBy === "r2") return (b.rSquared ?? -1) - (a.rSquared ?? -1);
      return Math.abs(b.residualZ ?? 0) - Math.abs(a.residualZ ?? 0);
    });
  }, [dashboard.rows, onlyMerval, sortBy]);

  const reliableCount = visibleRows.filter((r) => r.isReliable).length;

  if (isLoading && dashboard.rows.length === 0) {
    return <TableSkeleton label="Estimando modelo multifactorial EMBI + SPY" />;
  }

  return (
    <div className="space-y-3.5">
      <StatStrip label="Resumen macro del modelo EMBI + SPY">
        <Stat
          label="Riesgo País (EMBI)"
          value={dashboard.embiSpot === null ? "—" : `${formatNumberAR(dashboard.embiSpot, 0)} pb`}
          hint={dashboard.embiDateISO ? `Al ${formatDateAR(dashboard.embiDateISO)}` : undefined}
        />
        <Stat
          label={`Δ EMBI (${dashboard.horizonWeeks} sem.)`}
          value={dashboard.horizonEmbiChangePct === null ? "—" : formatPct(dashboard.horizonEmbiChangePct, 1, true)}
          hint="Semanas cerradas comunes"
        />
        <Stat
          label={`Δ SPY (${dashboard.horizonWeeks} sem.)`}
          value={dashboard.horizonSpyChangePct === null ? "—" : formatPct(dashboard.horizonSpyChangePct, 1, true)}
          hint="En dólares (Total Return)"
        />
        <Stat
          label="Escenario activo"
          value={`EMBI ${formatNumberAR(targetEmbi, 0)} pb`}
          hint={spyShockPct === 0 ? "SPY sin cambio" : `SPY ${formatPct(spyShockPct, 0, true)}`}
        />
        <Stat
          label="Ajuste sólido (R² ≥ 0,20)"
          value={`${reliableCount} / ${visibleRows.length}`}
          hint="Papeles líquidos con muestra ≥ 30 sem."
        />
      </StatStrip>

      {/* Controles del simulador y ventana */}
      <div className={`${CARD} space-y-2.5 p-3`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-[var(--ink-muted)]">EMBI objetivo (pb):</span>
            {EMBI_PRESETS.map((pb) => (
              <button
                key={pb}
                type="button"
                onClick={() => setTargetEmbi(pb)}
                className={`min-h-7 cursor-pointer rounded-md border px-2 font-mono text-xs transition-colors ${
                  targetEmbi === pb
                    ? OPTION_ON
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {pb}
              </button>
            ))}
            <input
              type="number"
              min={150}
              max={3000}
              step={25}
              aria-label="EMBI objetivo personalizado en puntos básicos"
              value={targetEmbi}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v >= 150 && v <= 3000) setTargetEmbi(v);
              }}
              className="w-20 rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-1 font-mono text-xs text-[var(--ink-primary)]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[var(--ink-muted)]">SPY:</span>
            {SPY_SHOCKS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSpyShockPct(s)}
                className={`min-h-7 cursor-pointer rounded-md border px-2 font-mono text-xs transition-colors ${
                  spyShockPct === s
                    ? OPTION_ON
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {s > 0 ? `+${s}%` : `${s}%`}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-2.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[var(--ink-muted)]">Ventana residuo:</span>
            <div className="inline-flex rounded-lg bg-[var(--surface-subtle)] p-0.5" role="group" aria-label="Ventana de residuo">
              {HORIZONS.map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => setHorizonWeeks(h)}
                  className={`min-h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors ${
                    horizonWeeks === h ? SEGMENT_ON : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {h} sem.
                </button>
              ))}
            </div>

            <span className="ml-2 text-[var(--ink-muted)]">Ordenar:</span>
            <div className="inline-flex rounded-lg bg-[var(--surface-subtle)] p-0.5" role="group" aria-label="Ordenar tabla macro">
              {(
                [
                  { id: "residualZ", label: "|Z residuo|" },
                  { id: "scenario", label: "Escenario" },
                  { id: "embi", label: "Beta EMBI" },
                  { id: "r2", label: "R²" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSortBy(opt.id)}
                  className={`min-h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors ${
                    sortBy === opt.id ? SEGMENT_ON : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={onlyMerval}
              onChange={(e) => setOnlyMerval(e.target.checked)}
              className="h-3.5 w-3.5 cursor-pointer accent-[var(--brand-accent)]"
            />
            <span>Solo MSCI Merval</span>
          </label>
        </div>
      </div>

      {/* Tabla principal */}
      <section className={`${CARD} overflow-hidden`}>
        <div className="border-b border-[var(--border-hairline)] px-4 py-3">
          <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
            Descomposición Macro (`EMBI + SPY`), residuos idiosincráticos y escenario de Riesgo País
          </h3>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            Regresión semanal OLS en USD CCL con errores estándar robustos White HC1: `r = α + β_EMBI·ΔEMBI + β_SPY·r_SPY + ε`. Un residuo negativo indica que el papel quedó rezagado frente a lo que explicó la macro en las últimas {horizonWeeks} semanas.
          </p>
        </div>
        {visibleRows.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
            Todavía no llegaron el riesgo país, SPY o la historia en dólares CCL de las acciones.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="px-3 py-2 text-left font-semibold">Acción</th>
                  <th className="px-2 py-2 text-right font-semibold">Elast. EMBI (+10%)</th>
                  <th className="px-2 py-2 text-right font-semibold">Beta SPY</th>
                  <th className="px-2 py-2 text-right font-semibold">R²</th>
                  <th className="px-2 py-2 text-right font-semibold">Real ({horizonWeeks}s)</th>
                  <th className="px-2 py-2 text-right font-semibold">Macro ({horizonWeeks}s)</th>
                  <th className="px-2 py-2 text-right font-semibold">Residuo</th>
                  <th className="px-2 py-2 text-right font-semibold">Z residuo</th>
                  <th className="px-3 py-2 text-right font-semibold">
                    Escenario {targetEmbi} pb (±1 SE)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {visibleRows.map((r) => (
                  <tr
                    key={r.symbol}
                    onClick={() => onOpen(r.symbol)}
                    className="cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]"
                  >
                    <td className="px-3 py-2 font-sans">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-[var(--ink-primary)]">{r.symbol}</span>
                        {r.isMerval && (
                          <span className="rounded bg-[var(--surface-muted)] px-1 py-0.5 text-[0.625rem] text-[var(--ink-muted)]">
                            Merval
                          </span>
                        )}
                        {r.isThin && <ThinTag />}
                      </div>
                      <span className="block max-w-[10.5rem] truncate text-[0.6875rem] text-[var(--ink-muted)]">
                        {r.sector ?? r.name}
                      </span>
                    </td>
                    <td className="px-2 py-2 text-right">
                      {r.embiElasticityPct === null ? (
                        <span className="text-[var(--ink-muted)]">s/d ({r.weeksCount}s)</span>
                      ) : (
                        <>
                          <div className="text-[var(--ink-primary)]">{formatPct(r.embiElasticityPct, 1, true)}</div>
                          <div className="text-[0.6875rem] text-[var(--ink-muted)]">
                            ±{formatNumberAR(r.embiSePct ?? 0, 1)}
                          </div>
                        </>
                      )}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {r.spyBeta === null ? "—" : formatNumberAR(r.spyBeta, 2)}
                    </td>
                    <td className="px-2 py-2 text-right">
                      <span className={r.isReliable ? "text-[var(--ink-primary)]" : "text-[var(--ink-muted)]"}>
                        {r.rSquared === null ? "—" : formatNumberAR(r.rSquared, 2)}
                      </span>
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-primary)]">
                      {r.actualReturnPct === null ? "—" : formatPct(r.actualReturnPct, 1, true)}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {r.macroExpectedPct === null ? "—" : formatPct(r.macroExpectedPct, 1, true)}
                    </td>
                    <td className={`px-2 py-2 text-right ${signedTone(r.residualPct)}`}>
                      {r.residualPct === null ? "—" : formatPct(r.residualPct, 1, true)}
                    </td>
                    <td className={`px-2 py-2 text-right ${residualZTone(r.residualZ, r.isReliable)}`}>
                      {r.residualZ === null
                        ? "—"
                        : `${r.residualZ > 0 ? "+" : ""}${formatNumberAR(r.residualZ, 2)}σ`}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {r.scenarioReturnPct === null ? (
                        <span className="text-[var(--ink-muted)]">—</span>
                      ) : (
                        <>
                          <div className={r.isReliable ? signedTone(r.scenarioReturnPct) : "text-[var(--ink-muted)]"}>
                            {formatPct(r.scenarioReturnPct, 1, true)}
                          </div>
                          <div className="text-[0.6875rem] text-[var(--ink-muted)]">
                            [{formatPct(r.scenarioLowPct, 0, true)} ; {formatPct(r.scenarioHighPct, 0, true)}]
                          </div>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t border-[var(--border-hairline)] px-4 py-2.5 text-[0.6875rem] text-[var(--ink-muted)]">
          Proyección log-proporcional con banda ±1 error estándar HC1. Cuando R² &lt; 0,20 o el papel opera poco, la relación histórica es débil y la columna se atenúa. No es recomendación de inversión.
        </p>
      </section>
    </div>
  );
}
