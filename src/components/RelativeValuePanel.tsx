"use client";

import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type {
  RelativeValueApiResponse,
  RelativeValueCategory,
  RelativeValueSeries,
} from "@/engine/relativeValueEngine";
import type { MarketQuote } from "@/types/turbonos";
import { SignalEvidenceCard, VERDICT_STYLE, halfSpreadsFromQuotes, summarizeEvidence } from "./SignalEvidence";
import { formatAxisCompact, formatNumberAR, formatShortDateAR } from "@/lib/format";
import { HeldPairMark } from "./HeldMark";
import { InfoTip } from "./InfoTip";
import { UNTESTED_HELP, UntestedMark } from "./UntestedMark";

const CARD =
  "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)]";

const CATEGORY_OPTIONS: Array<{ key: "all" | RelativeValueCategory; label: string }> = [
  { key: "all", label: "Todos" },
  { key: "legislation", label: "Legislación" },
  { key: "parity_ratio", label: "Ratios" },
  { key: "butterfly", label: "Butterflies" },
  { key: "fx_canje", label: "Canje" },
  { key: "cer_relative", label: "CER" },
  { key: "macro", label: "EMBI" },
];

function formatUnitVal(val: number | null, unit: RelativeValueSeries["unit"]): string {
  if (val === null || !Number.isFinite(val)) return "—";
  if (unit === "%") return `${formatNumberAR(val, 2)}%`;
  if (unit === "pb") return `${formatNumberAR(val, 0)} pb`;
  if (unit === "ratio") return formatNumberAR(val, 3);
  return formatNumberAR(val, 2);
}

function zTone(z: number | null): string {
  if (z === null) return "var(--ink-rail-muted)";
  if (z >= 1.5) return "var(--signal-neg)";
  if (z <= -1.5) return "var(--signal-pos)";
  return "var(--ink-primary)";
}

/**
 * z-score orientado para el color: en el par CER un spread de TIR alto significa que la
 * primera pata está barata, al revés que en el resto.
 */
function toneZ(s: RelativeValueSeries): number | null {
  return s.category === "cer_relative" && s.zScore !== null ? -s.zScore : s.zScore;
}

function signalBadge(s: RelativeValueSeries): { text: string; color: string; background: string } {
  if (s.signal === "nodata" || s.signal === "neutral") {
    return {
      text: s.signal === "nodata" ? "Sin datos" : "Rango",
      color: "var(--ink-secondary)",
      background: "var(--surface-subtle)",
    };
  }
  const isCer = s.category === "cer_relative";
  const isCheap = isCer ? s.signal === "rich" : s.signal === "cheap";
  const word = isCheap ? "barato" : "caro";
  return {
    text: isCer ? `${s.legs[0]} ${word}` : isCheap ? "Barato" : "Caro",
    color: isCheap ? "var(--signal-pos)" : "var(--signal-neg)",
    background: isCheap ? "var(--signal-pos-soft)" : "var(--signal-neg-soft)",
  };
}

export function RelativeValuePanel({
  oneWayBps,
  quotes,
}: {
  /** Costo por punta del usuario, en pb. */
  oneWayBps: number;
  quotes: Record<string, MarketQuote>;
}) {
  const [windowDays, setWindowDays] = useState<60 | 120 | 252>(120);
  const [category, setCategory] = useState<"all" | RelativeValueCategory>("all");
  const [data, setData] = useState<RelativeValueApiResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const loadData = async (w: 60 | 120 | 252) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/relative-value?window=${w}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as RelativeValueApiResponse;
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error cargando series históricas");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    const run = async () => {
      try {
        const res = await fetch(`/api/relative-value?window=${windowDays}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as RelativeValueApiResponse;
        if (active) {
          setData(json);
          setError(null);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : "Error cargando series históricas");
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [windowDays]);

  const filteredSeries = useMemo(() => {
    const list = data?.series ?? [];
    return category === "all" ? list : list.filter((s) => s.category === category);
  }, [data, category]);

  const selected =
    filteredSeries.find((s) => s.id === selectedId) ?? filteredSeries[0] ?? null;

  const chartPoints = useMemo(() => {
    if (!selected) return [];
    return selected.points
      .filter((p) => p.mean !== null)
      .slice(-Math.min(252, selected.windowDays + 80))
      .map((p) => ({
        ...p,
        band1:
          p.lower1 !== null && p.upper1 !== null
            ? ([p.lower1, p.upper1] as [number, number])
            : undefined,
      }));
  }, [selected]);

  return (
    <div className="space-y-4">
      <section className={CARD}>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-0.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
                Valor relativo con historia real · Z-scores de spreads
              </h3>
              <InfoTip label="Valor relativo con historia real">Series históricas reales desde Data912, CER oficial (BCRA) y EMBI (ArgentinaDatos). Z-score causal móvil, bandas ±1σ / ±2σ, vida media de reversión y qué pasó en cinco años siguiendo las señales entre bonos en dólares. {UNTESTED_HELP}</InfoTip>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[0.6875rem]">
              {([60, 120, 252] as const).map((w) => (
                <button
                  key={w}
                  id={`rv-window-${w}`}
                  type="button"
                  onClick={() => {
                    if (w !== windowDays) {
                      setLoading(true);
                      setWindowDays(w);
                    }
                  }}
                  className={`cursor-pointer rounded-md px-2.5 py-1 font-mono font-semibold ${
                    windowDays === w
                      ? "accent-solid shadow-xs"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {w}d
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void loadData(windowDays)}
              disabled={loading}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[0.6875rem] font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? "motion-safe:animate-spin" : ""}`} />
              Actualizar
            </button>
          </div>
        </div>

        {/* Categorías */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1">
            {CATEGORY_OPTIONS.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => setCategory(c.key)}
                className={`cursor-pointer rounded-md border px-2 py-1 text-[0.6875rem] font-semibold ${
                  category === c.key
                    ? "border-[var(--brand-accent)] bg-[var(--brand-soft)] text-[var(--brand-accent)]"
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
          {data && (
            <span className="font-mono text-[0.6875rem] text-[var(--ink-rail-muted)]">
              {data.source === "data912_historical"
                ? `Historia real · ${data.tickersLoaded.length} especies`
                : data.source === "partial"
                  ? `Carga parcial · ${data.tickersLoaded.length} especies`
                  : "Sin datos históricos"}
            </span>
          )}
        </div>

        {error && (
          <p className="rounded-lg border border-[var(--signal-neg)]/30 bg-[var(--signal-neg-soft)] px-3 py-2 text-xs text-[var(--signal-neg)]">
            No se pudo consultar `/api/relative-value`: {error}
          </p>
        )}

        {loading && !data ? (
          <p className="py-10 text-center text-xs text-[var(--ink-secondary)]">
            Cargando series históricas reales…
          </p>
        ) : filteredSeries.length === 0 ? (
          <p className="py-10 text-center text-xs text-[var(--ink-secondary)]">
            Sin spreads con suficiente historia para esta categoría.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            {/* Tabla rankeada por |z-score| */}
            <div className="overflow-x-auto xl:col-span-7 2xl:col-span-6">
              <table className="w-full min-w-[32.5rem] border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                    <th className="py-2 pl-2.5 pr-1.5 text-left">Par / Spread</th>
                    <th className="px-2 py-2 text-right">Actual</th>
                    <th className="px-2 py-2 text-right">Media</th>
                    <th className="px-2 py-2 text-right">Z-score</th>
                    <th className="px-2 py-2 text-right">Pct.</th>
                    <th className="px-2 py-2 text-right" title="Vida media estimada de reversión (Ornstein-Uhlenbeck)">
                      t½
                    </th>
                    <th
                      className="py-2 pl-2 pr-2.5 text-left"
                      title="Señal de hoy y, abajo, qué pasó en cinco años siguiéndola, después de tus costos"
                    >
                      Señal · ¿Rindió?
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                  {filteredSeries.map((s) => {
                    const isSel = selected?.id === s.id;
                    const badge = signalBadge(s);
                    const evidence = data?.evidence?.[s.id];
                    const verdict = evidence
                      ? VERDICT_STYLE[summarizeEvidence(evidence, oneWayBps, halfSpreadsFromQuotes(s.legs, quotes)).verdict]
                      : null;
                    return (
                      <tr
                        key={s.id}
                        onClick={() => setSelectedId(s.id)}
                        className={`cursor-pointer transition-colors ${
                          isSel ? "bg-[var(--brand-soft)]" : "hover:bg-[var(--surface-subtle)]"
                        }`}
                      >
                        <td className="py-2 pl-2.5 pr-1.5 font-sans font-semibold text-[var(--ink-primary)]">
                          {s.label} <HeldPairMark tickers={s.legs} />
                          {s.category === "cer_relative" && (
                            <span className="block text-[0.625rem] font-normal text-[var(--ink-rail-muted)]">
                              {formatNumberAR(s.totalPoints, 0)} ruedas reales
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-right text-[var(--ink-primary)]">
                          {formatUnitVal(s.currentValue, s.unit)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-right text-[var(--ink-secondary)]">
                          {formatUnitVal(s.mean, s.unit)}
                        </td>
                        <td
                          className="px-2 py-2 text-right font-bold"
                          style={{ color: zTone(toneZ(s)) }}
                        >
                          {s.zScore !== null ? `${s.zScore > 0 ? "+" : ""}${formatNumberAR(s.zScore, 2)}σ` : "—"}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-right text-[var(--ink-secondary)]">
                          {s.percentile !== null ? `${formatNumberAR(s.percentile, 0)}%` : "—"}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-right text-[var(--ink-secondary)]">
                          {s.halfLifeDays !== null ? `${formatNumberAR(s.halfLifeDays, 0)}d` : "—"}
                        </td>
                        <td className="whitespace-nowrap py-2 pl-2 pr-2.5 font-sans text-[0.6875rem]">
                          <span
                            className="inline-block rounded px-1.5 py-0.5 text-[0.625rem] font-semibold"
                            style={{ backgroundColor: badge.background, color: badge.color }}
                          >
                            {badge.text}
                          </span>
                          {verdict ? (
                            <span className="mt-0.5 block text-[0.625rem] font-semibold" style={{ color: verdict.color }}>
                              {verdict.label}
                            </span>
                          ) : (
                            <span className="mt-0.5 block">
                              <UntestedMark />
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Gráfico con bandas ±1σ y ±2σ */}
            <div className="flex flex-col rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3 xl:col-span-5 2xl:col-span-6">
              {selected && (
                <>
                  <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold text-[var(--ink-primary)]">
                        {selected.label}
                      </h4>
                      <p className="text-[0.6875rem] text-[var(--ink-secondary)]">
                        {selected.description} {selected.signalLabel}.
                        {selected.category === "cer_relative" &&
                          ` ${formatNumberAR(selected.totalPoints, 0)} ruedas reales.`}
                      </p>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <div className="text-lg font-bold" style={{ color: zTone(toneZ(selected)) }}>
                        {selected.zScore !== null
                          ? `${selected.zScore > 0 ? "+" : ""}${formatNumberAR(selected.zScore, 2)}σ`
                          : "—"}
                      </div>
                      <div className="text-[0.625rem] text-[var(--ink-rail-muted)]">
                        {selected.latestDate ? `al ${formatShortDateAR(selected.latestDate)}` : ""}
                      </div>
                    </div>
                  </div>
                  <div className="mb-2 flex flex-wrap gap-3 text-[0.6875rem] text-[var(--ink-secondary)]">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-0.5 w-3 bg-[var(--brand-accent)]" />
                      Spread
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-0.5 w-3 border-t border-dashed border-[var(--ink-secondary)]" />
                      Media {windowDays}d
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-3 rounded-xs bg-[var(--brand-accent)]/20" />
                      Banda ±1σ
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-0.5 w-3 border-t border-dotted border-[var(--signal-neg)]" />
                      Límites ±2σ
                    </span>
                  </div>
                  {chartPoints.length === 0 ? (
                    <p
                      id="rv-insufficient"
                      className="flex h-[18.125rem] items-center justify-center px-6 text-center text-xs text-[var(--ink-secondary)]"
                    >
                      {selected.insufficientReason ??
                        "Todavía no hay ruedas suficientes para calcular la media y el z-score."}
                    </p>
                  ) : (
                    <div className="relative min-h-[18.125rem] w-full flex-1">
                      <div className="absolute inset-0">
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart data={chartPoints} margin={{ top: 8, right: 12, bottom: 4, left: 2 }}>
                          <CartesianGrid stroke="var(--border-hairline)" strokeDasharray="3 3" />
                          <XAxis
                            dataKey="date"
                            tick={{ fill: "var(--ink-rail-muted)", fontSize: "0.625rem" }}
                            stroke="var(--border-strong)"
                            tickFormatter={(d: string) => formatShortDateAR(d)}
                            minTickGap={28}
                          />
                          <YAxis
                            domain={["auto", "auto"]}
                            tick={{ fill: "var(--ink-rail-muted)", fontSize: "0.625rem" }}
                            stroke="var(--border-strong)"
                            tickFormatter={(v: number) =>
                              selected.unit === "pb"
                                ? formatAxisCompact(v, { suffix: selected.category === "cer_relative" ? " pb" : "" })
                                : selected.unit === "ratio"
                                  ? formatNumberAR(v, 2)
                                  : formatNumberAR(v, 1)
                            }
                          />
                          <Tooltip
                            contentStyle={{
                              background: "var(--surface-elevated)",
                              border: "1px solid var(--border-hairline)",
                              borderRadius: 8,
                              fontSize: "0.75rem",
                            }}
                            labelFormatter={(d) => formatShortDateAR(String(d))}
                            formatter={(val, name) => {
                              const n = Array.isArray(val) ? Number(val[0]) : Number(val);
                              return [formatUnitVal(n, selected.unit), String(name)];
                            }}
                          />
                          <Area
                            type="monotone"
                            dataKey="band1"
                            name="±1σ"
                            stroke="none"
                            fill="var(--brand-accent)"
                            fillOpacity={0.14}
                            isAnimationActive={false}
                          />
                          <Line type="monotone" dataKey="upper2" name="+2σ" stroke="var(--signal-neg)" strokeDasharray="2 3" dot={false} strokeWidth={1.2} isAnimationActive={false} />
                          <Line type="monotone" dataKey="lower2" name="−2σ" stroke="var(--signal-pos)" strokeDasharray="2 3" dot={false} strokeWidth={1.2} isAnimationActive={false} />
                          <Line type="monotone" dataKey="mean" name="Media" stroke="var(--ink-secondary)" strokeDasharray="5 4" dot={false} strokeWidth={1.4} isAnimationActive={false} />
                          <Line type="monotone" dataKey="value" name="Actual" stroke="var(--brand-accent)" dot={false} strokeWidth={2.2} isAnimationActive={false} />
                        </ComposedChart>
                      </ResponsiveContainer>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {selected && data?.evidence?.[selected.id] && (
              <div className="xl:col-span-12">
                <SignalEvidenceCard
                  key={selected.id}
                  label={selected.label}
                  legs={selected.legs}
                  evidence={data.evidence[selected.id]}
                  oneWayBps={oneWayBps}
                  quotes={quotes}
                  windowDays={data.windowDays}
                />
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
