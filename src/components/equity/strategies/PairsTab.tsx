"use client";

import { useMemo, useState } from "react";
import { AlertTriangle } from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { LevelPoint } from "@/engine/equity/riskProfile";
import {
  analyzeEquityPair,
  CURATED_EQUITY_PAIRS,
  PAIR_GROUPS,
  type CointegrationLevel,
  type HedgeMode,
  type PairAnalysis,
  type PairGroupId,
} from "@/engine/equity/strategiesPairs";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import type { EquityList } from "@/types/equity";
import { OPTION_ON, SEGMENT_ON } from "../../segmented";
import { CARD, Stat, StatStrip, TableSkeleton } from "../equityParts";

const Z_WINDOWS = [60, 120, 252] as const;

function zTone(z: number | null) {
  if (z === null) return "text-[var(--ink-muted)]";
  const a = Math.abs(z);
  if (a >= 2) return "font-semibold text-[var(--signal-warn)]";
  if (a >= 1.5) return "font-medium text-[var(--ink-primary)]";
  return "text-[var(--ink-secondary)]";
}

function cointBadge(level: CointegrationLevel) {
  if (level === "1%" || level === "5%") {
    return "bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]";
  }
  if (level === "10%") {
    return "bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]";
  }
  return "bg-[var(--surface-muted)] text-[var(--ink-muted)]";
}

function hurstLabel(h: number | null) {
  if (h === null) return "—";
  const txt = formatNumberAR(h, 2);
  if (h < 0.45) return `${txt} (revierte)`;
  if (h > 0.55) return `${txt} (tendencia)`;
  return `${txt} (aleatorio)`;
}

export function PairsTab({
  seriesByKey,
  availableSymbols,
  isLoading,
  onOpen,
}: {
  /** Series diarias en USD CCL indexadas por `stocks:GGAL` o `cedears:AAPL`. */
  seriesByKey: ReadonlyMap<string, readonly LevelPoint[]>;
  availableSymbols: ReadonlyArray<{ key: string; list: EquityList; symbol: string; label: string }>;
  isLoading: boolean;
  onOpen: (symbol: string) => void;
}) {
  const [groupFilter, setGroupFilter] = useState<PairGroupId | "all">("all");
  const [hedgeMode, setHedgeMode] = useState<HedgeMode>("ols");
  const [zWindow, setZWindow] = useState<number>(60);
  const [selectedId, setSelectedId] = useState<string>(CURATED_EQUITY_PAIRS[0].id);
  const [chartMode, setChartMode] = useState<"z" | "spread">("z");
  const [customA, setCustomA] = useState<string>("stocks:GGAL");
  const [customB, setCustomB] = useState<string>("stocks:YPFD");
  const [useCustom, setUseCustom] = useState(false);

  const analyses = useMemo(() => {
    const list: PairAnalysis[] = [];
    for (const def of CURATED_EQUITY_PAIRS) {
      const sA = seriesByKey.get(`${def.listA}:${def.symbolA}`);
      const sB = seriesByKey.get(`${def.listB}:${def.symbolB}`);
      if (!sA || !sB) continue;
      const result = analyzeEquityPair({
        ...def,
        seriesA: sA,
        seriesB: sB,
        hedgeMode,
        zWindow,
      });
      if (result) list.push(result);
    }
    return list.sort((a, b) => Math.abs(b.currentZ ?? 0) - Math.abs(a.currentZ ?? 0));
  }, [seriesByKey, hedgeMode, zWindow]);

  const customAnalysis = useMemo(() => {
    if (!useCustom || customA === customB) return null;
    const sA = seriesByKey.get(customA);
    const sB = seriesByKey.get(customB);
    if (!sA || !sB) return null;
    const [listA, symbolA] = customA.split(":") as [EquityList, string];
    const [listB, symbolB] = customB.split(":") as [EquityList, string];
    return analyzeEquityPair({
      id: `custom-${customA}-${customB}`,
      label: `${symbolA} / ${symbolB}`,
      rationale: "Par personalizado en dólares CCL",
      listA,
      symbolA,
      listB,
      symbolB,
      seriesA: sA,
      seriesB: sB,
      hedgeMode,
      zWindow,
    });
  }, [useCustom, customA, customB, seriesByKey, hedgeMode, zWindow]);

  const visible = useMemo(
    () => (groupFilter === "all" ? analyses : analyses.filter((a) => a.group === groupFilter)),
    [analyses, groupFilter]
  );

  const selected = useMemo(() => {
    if (useCustom) return customAnalysis;
    return visible.find((a) => a.id === selectedId) ?? analyses.find((a) => a.id === selectedId) ?? visible[0] ?? null;
  }, [useCustom, customAnalysis, visible, analyses, selectedId]);

  if (isLoading && analyses.length === 0) {
    return <TableSkeleton label="Calculando cointegración, Hurst y vida media de pares" />;
  }

  return (
    <div className="space-y-3.5">
      {/* Barra de controles */}
      <div className={`${CARD} space-y-2.5 p-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Grupo de pares">
            <button
              type="button"
              onClick={() => {
                setUseCustom(false);
                setGroupFilter("all");
              }}
              className={`min-h-7 cursor-pointer rounded-md border px-2.5 text-xs font-medium transition-colors ${
                !useCustom && groupFilter === "all"
                  ? OPTION_ON
                  : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              Todos ({analyses.length})
            </button>
            {PAIR_GROUPS.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => {
                  setUseCustom(false);
                  setGroupFilter(g.id);
                }}
                className={`min-h-7 cursor-pointer rounded-md border px-2.5 text-xs font-medium transition-colors ${
                  !useCustom && groupFilter === g.id
                    ? OPTION_ON
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {g.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setUseCustom(true)}
              className={`min-h-7 cursor-pointer rounded-md border px-2.5 text-xs font-medium transition-colors ${
                useCustom
                  ? OPTION_ON
                  : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              Par libre
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex rounded-lg bg-[var(--surface-subtle)] p-0.5" role="group" aria-label="Cobertura">
              {(
                [
                  { id: "ols", label: "OLS β" },
                  { id: "dollar_neutral", label: "1:1 (β=1)" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setHedgeMode(m.id)}
                  className={`min-h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors ${
                    hedgeMode === m.id ? SEGMENT_ON : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 text-xs">
              <span className="text-[var(--ink-muted)]">Ventana Z:</span>
              {Z_WINDOWS.map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => setZWindow(w)}
                  className={`min-h-7 cursor-pointer rounded-md border px-2 font-mono text-xs transition-colors ${
                    zWindow === w
                      ? OPTION_ON
                      : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {w}r
                </button>
              ))}
            </div>
          </div>
        </div>

        {useCustom && availableSymbols.length >= 2 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-2.5 text-xs">
            <label className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
              <span>Papel A:</span>
              <select
                value={customA}
                onChange={(e) => setCustomA(e.target.value)}
                className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-xs text-[var(--ink-primary)]"
              >
                {availableSymbols.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
              <span>Papel B:</span>
              <select
                value={customB}
                onChange={(e) => setCustomB(e.target.value)}
                className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-xs text-[var(--ink-primary)]"
              >
                {availableSymbols.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            {customA === customB && <span className="text-[var(--signal-warn)]">Elegí dos papeles distintos.</span>}
          </div>
        )}
      </div>

      {/* Tabla screener de pares */}
      {!useCustom && (
        <section className={`${CARD} overflow-hidden`}>
          <div className="border-b border-[var(--border-hairline)] px-4 py-3">
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              Radar de pares estadísticos (en dólares CCL)
            </h3>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              Spread logarítmico `ln(A) − (α + β·ln(B))`. Z positivo indica A por encima de su relación histórica con B. Hacé clic en un par para ver la serie y el diagnóstico completo.
            </p>
          </div>
          {visible.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
              Falta historia común en dólares CCL para los pares de este grupo.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                    <th className="px-3 py-2 text-left font-semibold">Par (A / B)</th>
                    <th className="px-2 py-2 text-right font-semibold">Z-score</th>
                    <th className="px-2 py-2 text-right font-semibold">Desvío</th>
                    <th className="px-2 py-2 text-right font-semibold">β cobertura</th>
                    <th className="px-2 py-2 text-center font-semibold">Cointeg. (ADF)</th>
                    <th className="px-2 py-2 text-right font-semibold">Vida media OU</th>
                    <th className="px-2 py-2 text-right font-semibold">Hurst</th>
                    <th className="px-2 py-2 text-right font-semibold">Corr 60r / Total</th>
                    <th className="px-3 py-2 text-right font-semibold">Ruedas</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                  {visible.map((p) => {
                    const isSelected = selected?.id === p.id;
                    return (
                      <tr
                        key={p.id}
                        onClick={() => setSelectedId(p.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? "bg-[var(--surface-muted)]" : "hover:bg-[var(--surface-subtle)]"
                        }`}
                      >
                        <td className="px-3 py-2 font-sans">
                          <div className="font-semibold text-[var(--ink-primary)]">{p.label}</div>
                          {p.rationale && (
                            <span className="block max-w-[16rem] truncate text-[0.6875rem] text-[var(--ink-muted)]">
                              {p.rationale}
                            </span>
                          )}
                        </td>
                        <td className={`px-2 py-2 text-right ${zTone(p.currentZ)}`}>
                          {p.currentZ === null ? "—" : `${p.currentZ > 0 ? "+" : ""}${formatNumberAR(p.currentZ, 2)}σ`}
                        </td>
                        <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                          {p.currentSpreadDevPct === null ? "—" : formatPct(p.currentSpreadDevPct, 1, true)}
                        </td>
                        <td className="px-2 py-2 text-right text-[var(--ink-primary)]">
                          {formatNumberAR(p.hedgeBeta, 2)}
                        </td>
                        <td className="px-2 py-2 text-center">
                          <span
                            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[0.6875rem] font-medium ${cointBadge(p.cointegration)}`}
                            title={p.adfTStat !== null ? `ADF t = ${formatNumberAR(p.adfTStat, 2)} (MacKinnon 2 vars)` : undefined}
                          >
                            {p.cointegration === "no" ? "No" : `Sí (${p.cointegration})`}
                          </span>
                        </td>
                        <td className="px-2 py-2 text-right text-[var(--ink-primary)]">
                          {p.halfLifeDays === null ? "—" : `${formatNumberAR(p.halfLifeDays, 0)} r.`}
                        </td>
                        <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                          {p.hurst === null ? "—" : formatNumberAR(p.hurst, 2)}
                        </td>
                        <td className="px-2 py-2 text-right">
                          <span className={p.correlationBreak ? "font-semibold text-[var(--signal-warn)]" : "text-[var(--ink-secondary)]"}>
                            {p.corr60 === null ? "—" : formatNumberAR(p.corr60, 2)} / {p.corrFull === null ? "—" : formatNumberAR(p.corrFull, 2)}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right text-[var(--ink-muted)]">{p.observations}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Detalle y gráfico del par elegido */}
      {selected && (
        <section className={`${CARD} space-y-4 p-4`}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                Diagnóstico econométrico: {selected.label}
              </h3>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                {formatDateAR(selected.startDate)} – {formatDateAR(selected.endDate)} ({selected.observations} ruedas comunes) · Cobertura: 1 US$ en{" "}
                <button
                  type="button"
                  onClick={() => onOpen(selected.symbolA)}
                  className="cursor-pointer font-semibold text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-2"
                >
                  {selected.symbolA}
                </button>{" "}
                contra {formatNumberAR(selected.hedgeBeta, 2)} US$ en{" "}
                <button
                  type="button"
                  onClick={() => onOpen(selected.symbolB)}
                  className="cursor-pointer font-semibold text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-2"
                >
                  {selected.symbolB}
                </button>
                .
              </p>
            </div>
            <div className="inline-flex rounded-lg bg-[var(--surface-subtle)] p-0.5" role="group" aria-label="Serie del gráfico">
              {(
                [
                  { id: "z", label: `Z-score (${selected.zWindow}r)` },
                  { id: "spread", label: "Spread log (%)" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setChartMode(opt.id)}
                  className={`min-h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors ${
                    chartMode === opt.id ? SEGMENT_ON : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <StatStrip label="Métricas del par seleccionado">
            <Stat
              label="Z-score actual"
              value={selected.currentZ === null ? "—" : `${selected.currentZ > 0 ? "+" : ""}${formatNumberAR(selected.currentZ, 2)}σ`}
              hint={
                selected.currentZ === null
                  ? undefined
                  : selected.currentZ > 0
                    ? `${selected.symbolA} arriba de ${selected.symbolB}`
                    : `${selected.symbolA} abajo de ${selected.symbolB}`
              }
            />
            <Stat
              label="ADF (Engle-Granger)"
              value={selected.adfTStat === null ? "—" : formatNumberAR(selected.adfTStat, 2)}
              hint={
                selected.cointegration === "no"
                  ? "No cointegrado (MacKinnon 10%)"
                  : `Cointegrado al ${selected.cointegration}`
              }
            />
            <Stat
              label="Vida media (OU)"
              value={selected.halfLifeDays === null ? "No revierte" : `${formatNumberAR(selected.halfLifeDays, 1)} ruedas`}
              hint="Tiempo esperado a mitad de desvío"
            />
            <Stat label="Hurst (H)" value={hurstLabel(selected.hurst)} hint="H < 0,45 reversión" />
            <Stat
              label="Volatilidad spread"
              value={selected.spreadAnnualVolPct === null ? "—" : formatPct(selected.spreadAnnualVolPct, 1)}
              hint="Anualizada (252 ruedas)"
            />
          </StatStrip>

          {selected.warnings.length > 0 && (
            <ul className="space-y-1.5">
              {selected.warnings.map((w) => (
                <li
                  key={w}
                  className="flex items-start gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--signal-warn-soft)] px-3 py-2 text-xs text-[var(--ink-primary)]"
                >
                  <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--signal-warn)]" />
                  <span>{w}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={selected.series} margin={{ top: 8, right: 16, bottom: 4, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                <XAxis
                  dataKey="date"
                  tickFormatter={(d: string) => d.slice(5)}
                  tick={{ fill: "var(--ink-muted)", fontSize: "0.6875rem" }}
                  stroke="var(--border-hairline)"
                  minTickGap={32}
                />
                <YAxis
                  tick={{ fill: "var(--ink-muted)", fontSize: "0.6875rem" }}
                  stroke="var(--border-hairline)"
                  width={46}
                  tickFormatter={(v: number) =>
                    chartMode === "z" ? `${formatNumberAR(v, 1)}σ` : `${formatNumberAR(v, 0)}%`
                  }
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "var(--surface-panel)",
                    borderColor: "var(--border-strong)",
                    borderRadius: "0.5rem",
                    fontSize: "0.75rem",
                    color: "var(--ink-primary)",
                  }}
                  labelFormatter={(label) => formatDateAR(String(label))}
                  formatter={(value) => {
                    const num = typeof value === "number" ? value : Number(value);
                    if (!Number.isFinite(num)) return ["—", chartMode === "z" ? "Z-score" : "Spread"];
                    return [
                      chartMode === "z" ? `${num > 0 ? "+" : ""}${formatNumberAR(num, 2)}σ` : formatPct(num, 2, true),
                      chartMode === "z" ? "Z-score" : "Spread log",
                    ];
                  }}
                />
                <ReferenceLine y={0} stroke="var(--ink-muted)" strokeDasharray="4 4" />
                {chartMode === "z" && (
                  <>
                    <ReferenceLine y={2} stroke="var(--signal-neg)" strokeDasharray="3 3" />
                    <ReferenceLine y={-2} stroke="var(--signal-pos)" strokeDasharray="3 3" />
                    <ReferenceLine y={1} stroke="var(--border-strong)" strokeDasharray="2 4" />
                    <ReferenceLine y={-1} stroke="var(--border-strong)" strokeDasharray="2 4" />
                  </>
                )}
                <Line
                  type="monotone"
                  dataKey={chartMode === "z" ? "zScore" : "spreadPct"}
                  stroke="var(--data-series-1)"
                  strokeWidth={2}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}
    </div>
  );
}
