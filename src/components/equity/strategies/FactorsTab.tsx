"use client";

import { useMemo, useState } from "react";
import { FlaskConical } from "lucide-react";
import {
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { LevelPoint } from "@/engine/equity/riskProfile";
import type { ScreenerRow } from "@/engine/equity/screener";
import {
  buildFactorMatrix,
  type FactorMatrixRow,
  type FactorUniverse,
} from "@/engine/equity/strategiesFactors";
import { formatNumberAR, formatPct } from "@/lib/format";
import { initialLab } from "@/lib/research/lab";
import { encodeXrayParams } from "@/lib/research/xrayUrl";
import type { EquityModel } from "@/types/equityData";
import type { ResearchAssetId } from "@/types/research";
import { OPTION_ON, SEGMENT_ON } from "../../segmented";
import { CARD, TableSkeleton, ThinTag } from "../equityParts";

const UNIVERSES: ReadonlyArray<{ id: FactorUniverse; label: string }> = [
  { id: "ar_non_fin", label: "AR No Financieras" },
  { id: "ar_banks", label: "AR Bancos y Mercado" },
  { id: "cedears_non_fin", label: "CEDEARs No Financieras" },
  { id: "cedears_banks", label: "CEDEARs Bancos" },
];

type SortFactor = "valuePctile" | "qualityPctile" | "momentumPctile" | "lowRiskPctile" | "expectationsGapPp";
type AxisMetric = "valuePctile" | "qualityPctile" | "momentumPctile" | "lowRiskPctile";

const AXIS_LABELS: Record<AxisMetric, string> = {
  valuePctile: "Percentil Value",
  qualityPctile: "Percentil Quality",
  momentumPctile: "Percentil Momentum 12-1",
  lowRiskPctile: "Percentil Low Risk",
};

function pctileBadge(v: number | null) {
  if (v === null) return "text-[var(--ink-muted)]";
  if (v >= 75) return "font-semibold text-[var(--signal-pos)]";
  if (v <= 25) return "text-[var(--signal-neg)]";
  return "text-[var(--ink-primary)]";
}

function toResearchId(row: FactorMatrixRow): ResearchAssetId {
  return row.list === "stocks" ? `turbonos:stocks:${row.symbol}` : `turbonos:cedears:${row.symbol}`;
}

export function FactorsTab({
  screenerRows,
  modelByKey,
  seriesByKey,
  isLoading,
  onOpen,
}: {
  screenerRows: readonly ScreenerRow[];
  modelByKey: ReadonlyMap<string, EquityModel>;
  seriesByKey: ReadonlyMap<string, readonly LevelPoint[]>;
  isLoading: boolean;
  onOpen: (symbol: string) => void;
}) {
  const [universe, setUniverse] = useState<FactorUniverse>("ar_non_fin");
  const [sortBy, setSortBy] = useState<SortFactor>("momentumPctile");
  const [xAxis, setXAxis] = useState<AxisMetric>("valuePctile");
  const [yAxis, setYAxis] = useState<AxisMetric>("momentumPctile");
  const [onlyLiquid, setOnlyLiquid] = useState(true);

  const isAr = universe.startsWith("ar_");
  const isBank = universe.endsWith("_banks");

  const dcfTerms = useMemo(
    () => ({ discountPct: isAr ? 14 : 10, terminalPct: 3, years: 10 }),
    [isAr]
  );

  const matrix = useMemo(
    () =>
      buildFactorMatrix({
        screenerRows,
        modelByKey,
        seriesByKey,
        universe,
        dcfTerms,
      }),
    [screenerRows, modelByKey, seriesByKey, universe, dcfTerms]
  );

  const visibleRows = useMemo(() => {
    const filtered = onlyLiquid ? matrix.filter((r) => !r.isThin) : matrix;
    return [...filtered].sort((a, b) => {
      if (sortBy === "expectationsGapPp") {
        // Más negativo = vara más baja (mercado descuenta menos crecimiento que el histórico)
        return (a.expectationsGapPp ?? Infinity) - (b.expectationsGapPp ?? Infinity);
      }
      return (b[sortBy] ?? -1) - (a[sortBy] ?? -1);
    });
  }, [matrix, onlyLiquid, sortBy]);

  const scatterData = useMemo(
    () =>
      visibleRows.flatMap((r) => {
        const x = r[xAxis];
        const y = r[yAxis];
        if (x === null || y === null) return [];
        return [{ x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), symbol: r.symbol, name: r.name, sector: r.sector }];
      }),
    [visibleRows, xAxis, yAxis]
  );

  const top5XrayHref = useMemo(() => {
    const top = visibleRows.slice(0, 5);
    if (top.length === 0) return null;
    const baseLab = initialLab();
    const w = 100 / top.length;
    const params = encodeXrayParams(
      {
        slot: 0,
        name: `Top ${top.length} ${UNIVERSES.find((u) => u.id === universe)?.label ?? ""}`.trim(),
        weights: top.map((r) => ({ id: toResearchId(r), pct: w })),
        rebalance: "quarterly",
        origin: "manual",
      },
      baseLab.settings
    );
    return `/?${params.toString()}`;
  }, [visibleRows, universe]);

  if (isLoading && matrix.length === 0) {
    return <TableSkeleton label="Calculando percentiles factoriales y Reverse DCF" />;
  }

  return (
    <div className="space-y-3.5">
      {/* Controles */}
      <div className={`${CARD} space-y-2.5 p-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Universo homogéneo">
            {UNIVERSES.map((u) => (
              <button
                key={u.id}
                type="button"
                onClick={() => setUniverse(u.id)}
                className={`min-h-7 cursor-pointer rounded-md border px-2.5 text-xs font-medium transition-colors ${
                  universe === u.id
                    ? OPTION_ON
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {u.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={onlyLiquid}
                onChange={(e) => setOnlyLiquid(e.target.checked)}
                className="h-3.5 w-3.5 cursor-pointer accent-[var(--brand-accent)]"
              />
              <span>Solo líquidos</span>
            </label>

            {top5XrayHref && (
              <a
                href={top5XrayHref}
                className="accent-solid inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors"
                title="Abre Investigación → Radiografía con los 5 primeros papeles en partes iguales"
              >
                <FlaskConical aria-hidden className="h-3.5 w-3.5" />
                Probar Top 5 en Investigación
              </a>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[var(--ink-muted)]">Ordenar por:</span>
            <div className="inline-flex flex-wrap rounded-lg bg-[var(--surface-subtle)] p-0.5" role="group" aria-label="Factor de orden">
              {(
                [
                  { id: "valuePctile", label: "Value" },
                  { id: "qualityPctile", label: "Quality" },
                  { id: "momentumPctile", label: "Momentum 12-1" },
                  { id: "lowRiskPctile", label: "Low Risk" },
                  ...(!isBank ? [{ id: "expectationsGapPp" as const, label: "Vara Reverse DCF" }] : []),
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

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-[var(--ink-muted)]">
              <span>Eje X:</span>
              <select
                value={xAxis}
                onChange={(e) => setXAxis(e.target.value as AxisMetric)}
                className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-xs text-[var(--ink-primary)]"
              >
                {(Object.keys(AXIS_LABELS) as AxisMetric[]).map((k) => (
                  <option key={k} value={k}>
                    {AXIS_LABELS[k]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1 text-[var(--ink-muted)]">
              <span>Eje Y:</span>
              <select
                value={yAxis}
                onChange={(e) => setYAxis(e.target.value as AxisMetric)}
                className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-xs text-[var(--ink-primary)]"
              >
                {(Object.keys(AXIS_LABELS) as AxisMetric[]).map((k) => (
                  <option key={k} value={k}>
                    {AXIS_LABELS[k]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </div>

      {/* Mapa 2D Interactivo */}
      {scatterData.length >= 2 && (
        <section className={`${CARD} p-4`}>
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              Mapa Factorial 2D: {AXIS_LABELS[xAxis]} vs {AXIS_LABELS[yAxis]}
            </h3>
            <span className="text-[0.6875rem] text-[var(--ink-muted)]">
              {scatterData.length} papeles · cuadrante superior derecho = percentil alto en ambos factores
            </span>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 10, right: 16, bottom: 10, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                <XAxis
                  type="number"
                  dataKey="x"
                  domain={[0, 100]}
                  name={AXIS_LABELS[xAxis]}
                  tick={{ fill: "var(--ink-muted)", fontSize: "0.6875rem" }}
                  stroke="var(--border-hairline)"
                  tickFormatter={(v: number) => `P${v}`}
                />
                <YAxis
                  type="number"
                  dataKey="y"
                  domain={[0, 100]}
                  name={AXIS_LABELS[yAxis]}
                  tick={{ fill: "var(--ink-muted)", fontSize: "0.6875rem" }}
                  stroke="var(--border-hairline)"
                  width={36}
                  tickFormatter={(v: number) => `P${v}`}
                />
                <ReferenceLine x={50} stroke="var(--border-strong)" strokeDasharray="3 3" />
                <ReferenceLine y={50} stroke="var(--border-strong)" strokeDasharray="3 3" />
                <Tooltip
                  cursor={{ strokeDasharray: "3 3", stroke: "var(--border-strong)" }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const p = payload[0].payload as { x: number; y: number; symbol: string; name: string; sector: string | null };
                    return (
                      <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-[var(--shadow-card)]">
                        <p className="font-semibold text-[var(--ink-primary)]">
                          {p.symbol} · {p.name}
                        </p>
                        {p.sector && <p className="text-[0.6875rem] text-[var(--ink-muted)]">{p.sector}</p>}
                        <p className="mt-1 font-mono text-[var(--ink-secondary)]">
                          {AXIS_LABELS[xAxis]}: P{formatNumberAR(p.x, 0)} · {AXIS_LABELS[yAxis]}: P{formatNumberAR(p.y, 0)}
                        </p>
                      </div>
                    );
                  }}
                />
                <Scatter
                  data={scatterData}
                  fill="var(--data-series-1)"
                  onClick={(pt) => {
                    const sym = (pt as { payload?: { symbol?: string } })?.payload?.symbol;
                    if (typeof sym === "string") onOpen(sym);
                  }}
                  className="cursor-pointer"
                  isAnimationActive={false}
                />
              </ScatterChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      {/* Tabla de Factores */}
      <section className={`${CARD} overflow-hidden`}>
        <div className="border-b border-[var(--border-hairline)] px-4 py-3">
          <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
            Matriz Cross-Sectional de Factores ({visibleRows.length} empresas)
          </h3>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            Percentiles transparentes (0–100) dentro del mismo modelo contable. Momentum 12-1 en USD CCL (salta el último mes) escalado por volatilidad + suavidad FIP. Reverse DCF con tasa {dcfTerms.discountPct}% y perpetuidad {dcfTerms.terminalPct}%.
          </p>
        </div>
        {visibleRows.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
            No hay empresas con datos suficientes para este universo.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="px-3 py-2 text-left font-semibold">Papel</th>
                  <th className="px-2 py-2 text-right font-semibold">Value (P)</th>
                  <th className="px-2 py-2 text-right font-semibold">{isBank ? "P/B" : "EV/EBITDA"}</th>
                  <th className="px-2 py-2 text-right font-semibold">Quality (P)</th>
                  <th className="px-2 py-2 text-right font-semibold">{isBank ? "ROE" : "ROIC"}</th>
                  <th className="px-2 py-2 text-right font-semibold">Mom 12-1 (P)</th>
                  <th className="px-2 py-2 text-right font-semibold">Mom / Vol</th>
                  <th className="px-2 py-2 text-right font-semibold">Low Risk (P)</th>
                  <th className="px-2 py-2 text-right font-semibold">Vol. baja</th>
                  {!isBank && <th className="px-3 py-2 text-right font-semibold">Reverse DCF vs Ventas</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {visibleRows.slice(0, 80).map((r) => (
                  <tr
                    key={r.key}
                    onClick={() => onOpen(r.symbol)}
                    className="cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]"
                  >
                    <td className="px-3 py-2 font-sans">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-[var(--ink-primary)]">{r.symbol}</span>
                        {r.isThin && <ThinTag />}
                      </div>
                      <span className="block max-w-[10.5rem] truncate text-[0.6875rem] text-[var(--ink-muted)]">
                        {r.sector ?? r.name}
                      </span>
                    </td>
                    <td className={`px-2 py-2 text-right ${pctileBadge(r.valuePctile)}`}>
                      {r.valuePctile === null ? "—" : `P${formatNumberAR(r.valuePctile, 0)}`}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {isBank
                        ? r.pb === null
                          ? "—"
                          : `${formatNumberAR(r.pb, 2)}x`
                        : r.evEbitda === null
                          ? "—"
                          : `${formatNumberAR(r.evEbitda, 1)}x`}
                    </td>
                    <td className={`px-2 py-2 text-right ${pctileBadge(r.qualityPctile)}`}>
                      {r.qualityPctile === null ? "—" : `P${formatNumberAR(r.qualityPctile, 0)}`}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {isBank
                        ? r.roePct === null
                          ? "—"
                          : formatPct(r.roePct, 1)
                        : r.roicPct === null
                          ? "—"
                          : formatPct(r.roicPct, 1)}
                    </td>
                    <td className={`px-2 py-2 text-right ${pctileBadge(r.momentumPctile)}`}>
                      <div>{r.momentumPctile === null ? "—" : `P${formatNumberAR(r.momentumPctile, 0)}`}</div>
                      {r.mom12_1Pct !== null && (
                        <div className="text-[0.6875rem] text-[var(--ink-muted)]">{formatPct(r.mom12_1Pct, 0, true)}</div>
                      )}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {r.momVolAdj === null ? "—" : formatNumberAR(r.momVolAdj, 2)}
                    </td>
                    <td className={`px-2 py-2 text-right ${pctileBadge(r.lowRiskPctile)}`}>
                      {r.lowRiskPctile === null ? "—" : `P${formatNumberAR(r.lowRiskPctile, 0)}`}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {r.downsideVolPct === null ? "—" : formatPct(r.downsideVolPct, 1)}
                    </td>
                    {!isBank && (
                      <td className="px-3 py-2 text-right">
                        {r.impliedFcfGrowthPct === null ? (
                          <span className="text-[var(--ink-muted)]">—</span>
                        ) : (
                          <>
                            <div className="text-[var(--ink-primary)]">
                              impl. {formatPct(r.impliedFcfGrowthPct, 1, true)}
                            </div>
                            <div
                              className={`text-[0.6875rem] ${
                                r.expectationsGapPp === null
                                  ? "text-[var(--ink-muted)]"
                                  : r.expectationsGapPp <= -5
                                    ? "font-semibold text-[var(--signal-pos)]"
                                    : r.expectationsGapPp >= 10
                                      ? "text-[var(--signal-warn)]"
                                      : "text-[var(--ink-muted)]"
                              }`}
                            >
                              {r.expectationsGapPp === null
                                ? "sin var. ventas"
                                : `brecha ${r.expectationsGapPp > 0 ? "+" : ""}${formatNumberAR(r.expectationsGapPp, 1)} pp`}
                            </div>
                          </>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
