"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { BondValuation, UsdPriceBasis } from "@/types/turbonos";
import { matchesCurveFamily, type FamilyCurveRow, type FixedYieldMetric } from "@/engine/curveSimulator";
import {
  buildYieldHeatmap,
  heatmapCenterPct,
  heatmapConfigFor,
  heatmapLevels,
  type HeatmapFamilyKey,
  type YieldHeatmapRow,
} from "@/engine/yieldHeatmap";
import { formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { heatBackground } from "@/lib/heatColor";
import { SEGMENT_ON } from "./segmented";

/** Con más, el número deja de leerse bien sobre el verde (contraste menor a 4,5). */
const MAX_STRENGTH = 56;

const SOVEREIGN_GROUPS = [
  { law: "ARG", label: "Bonares · ley argentina" },
  { law: "NY", label: "Globales · ley Nueva York" },
] as const;

const formatLevel = (pct: number) => {
  const decimals = Number.isInteger(pct) ? 0 : Math.abs(Math.round(pct * 10) - pct * 10) < 1e-6 ? 1 : 2;
  return `${formatNumberAR(pct, decimals)}%`;
};
/** En la celda va sin el signo %, que ya está en el título: así entran las trece columnas. */
const formatCell = (pct: number | null) => formatPct(pct, 1, true).replace("%", "");

const STICKY = "sticky left-0 z-10 bg-[var(--surface-panel)]";
const HEAD = "pb-1.5 text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]";

function HeatmapRow({
  item,
  fullColorPct,
  onSelectBond,
  onSelectLevel,
}: {
  item: YieldHeatmapRow;
  fullColorPct: number;
  onSelectBond: (ticker: string) => void;
  onSelectLevel?: (levelPct: number) => void;
}) {
  const { row, cells, currentIndex } = item;
  return (
    <tr>
      <th scope="row" className={`${STICKY} py-px pr-2 text-left font-normal`}>
        <button
          type="button"
          onClick={() => onSelectBond(row.ticker)}
          title={`Abrir ${row.quoteTicker}`}
          className="cursor-pointer text-left font-mono text-xs font-semibold text-[var(--ink-primary)] hover:text-[var(--brand-accent)]"
        >
          {row.quoteTicker}
          <span className="block text-[0.625rem] font-normal tabular-nums text-[var(--ink-secondary)] @lg:hidden">
            {formatPct(row.yieldPct, 1)}
          </span>
        </button>
      </th>
      <td className="hidden pr-2 text-right font-mono text-[0.6875rem] tabular-nums text-[var(--ink-secondary)] @2xl:table-cell">
        {formatNumberAR(row.price, 2)}
      </td>
      <td className="hidden pr-2 text-right font-mono text-[0.6875rem] tabular-nums text-[var(--ink-primary)] @lg:table-cell">
        {formatPct(row.yieldPct, 1)}
      </td>
      {cells.map((cell, i) => (
        <td
          key={cell.levelPct}
          onClick={onSelectLevel && (() => onSelectLevel(cell.levelPct))}
          title={`${row.quoteTicker} al ${formatLevel(cell.levelPct)}: ${formatMoney(cell.price, row.displayCurrency)} (${formatPct(cell.priceChangePct, 1, true)}). Hoy: ${formatMoney(row.price, row.displayCurrency)} al ${formatPct(row.yieldPct, 1)}`}
          className={`p-px ${onSelectLevel ? "cursor-pointer" : ""}`}
        >
          <span
            style={
              cell.priceChangePct === null
                ? undefined
                : heatBackground(cell.priceChangePct, fullColorPct, MAX_STRENGTH)
            }
            className={`block rounded-[3px] py-2 text-center font-mono text-[0.6875rem] tabular-nums text-[var(--ink-primary)] @lg:py-1 @2xl:text-[0.6875rem] ${
              i === currentIndex ? "font-bold ring-1 ring-inset ring-[var(--ink-primary)]" : ""
            }`}
          >
            {formatCell(cell.priceChangePct)}
          </span>
        </td>
      ))}
    </tr>
  );
}

/** Lo que dice el mapa, para el título de donde se muestre. */
export const HEATMAP_SUBTITLE = "Cuánto cambia el precio, en %, si el bono pasa a rendir la tasa de la columna.";

/** Mapa de calor de sensibilidad de precio contra niveles objetivo de tasa para cualquier familia. */
export function YieldHeatmap({
  rows,
  family = "SOBERANOS",
  fixedMetric,
  valuations,
  usdPriceBasis,
  yieldLabel,
  selectedLevelPct = null,
  onSelectBond,
  onSelectLevel,
}: {
  rows: FamilyCurveRow[];
  family?: HeatmapFamilyKey;
  fixedMetric?: FixedYieldMetric;
  /** Todas las del catálogo: con ellas se nombra el bono que quedó afuera por no tener un precio confiable. */
  valuations?: BondValuation[];
  usdPriceBasis?: UsdPriceBasis;
  yieldLabel: string;
  /** Tasa objetivo del simulador, si está en uso. */
  selectedLevelPct?: number | null;
  onSelectBond: (ticker: string) => void;
  /** Lleva una columna al simulador. Donde no hay simulador, las columnas no se tocan. */
  onSelectLevel?: (levelPct: number) => void;
}) {
  const config = heatmapConfigFor(family, fixedMetric);
  const [stepPct, setStepPct] = useState<number>(config.defaultStep);
  const activeStep = config.steps.includes(stepPct) ? stepPct : config.defaultStep;

  const anchorKey = `${family}:${usdPriceBasis ?? ""}:${fixedMetric ?? ""}`;
  const [anchor, setAnchor] = useState<{ key: string; centerPct: number | null }>({
    key: anchorKey,
    centerPct: null,
  });
  // Al cambiar de familia, MEP/CCL o métrica (TEM/TNA/TEA), el centro se busca de nuevo.
  const centerPct = heatmapCenterPct(
    rows,
    anchor.key === anchorKey ? anchor.centerPct : null,
    config.centerPrecision
  );
  if (centerPct !== anchor.centerPct || anchorKey !== anchor.key) {
    setAnchor({ key: anchorKey, centerPct });
  }

  const levels = useMemo(
    () => (centerPct === null ? [] : heatmapLevels(centerPct, activeStep, config.minLevelPct)),
    [centerPct, activeStep, config.minLevelPct]
  );
  const heatmap = useMemo(
    () => buildYieldHeatmap(rows, family, levels, fixedMetric),
    [rows, family, levels, fixedMetric]
  );

  const missingTickers = useMemo(() => {
    if (family === "CORPORATES" || !valuations) return [];
    const shown = new Set(rows.map((r) => r.ticker));
    return valuations
      .filter((v) => matchesCurveFamily(v, family) && !shown.has(v.bond.ticker))
      .map((v) => v.bond.ticker);
  }, [family, rows, valuations]);

  // En el celular no entran todas las columnas: arranca en el medio, donde están las tasas de hoy.
  const scrollRef = useRef<HTMLDivElement>(null);
  const hasLevels = levels.length > 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (hasLevels && el) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  }, [hasLevels, anchorKey]);

  if (!hasLevels) {
    return (
      <p className="py-6 text-center text-xs text-[var(--ink-secondary)]">
        Todavía no hay precios confiables para armar el mapa.
      </p>
    );
  }

  return (
    <div className="@container flex flex-col gap-2.5">
      <div ref={scrollRef} className="overflow-x-auto">
        <table className="w-full border-collapse">
          <caption className="sr-only">
            Cambio de precio, en %, de cada bono si pasa a rendir la {yieldLabel} de cada columna
          </caption>
          <thead>
            <tr>
              <th scope="col" className={`${STICKY} ${HEAD} text-left`}>
                Bono
              </th>
              <th scope="col" className={`${HEAD} hidden pr-2 text-right @2xl:table-cell`}>
                {config.currencyLabel}
              </th>
              <th scope="col" className={`${HEAD} hidden pr-2 text-right @lg:table-cell`}>
                {yieldLabel}
              </th>
              {levels.map((level) => {
                const isSelected = selectedLevelPct !== null && Math.abs(selectedLevelPct - level) < 0.01;
                const look = `block w-full rounded-[3px] py-1 text-center font-mono text-[0.6875rem] font-semibold tabular-nums @2xl:text-[0.6875rem] ${
                  isSelected ? SEGMENT_ON : "bg-[var(--surface-subtle)] text-[var(--ink-primary)]"
                }`;
                return (
                  <th key={level} scope="col" className="min-w-[2.5rem] px-px pb-1.5">
                    {onSelectLevel ? (
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        title={`Llevar ${formatLevel(level)} al simulador`}
                        onClick={() => onSelectLevel(level)}
                        className={`${look} cursor-pointer transition-colors ${isSelected ? "" : "hover:bg-[var(--surface-hover)]"}`}
                      >
                        {formatLevel(level)}
                      </button>
                    ) : (
                      <span className={look}>{formatLevel(level)}</span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          {family === "SOBERANOS" ? (
            SOVEREIGN_GROUPS.map((group, g) => {
              const items = heatmap.filter((h) => h.row.group === group.law);
              if (items.length === 0) return null;
              return (
                <tbody key={group.law}>
                  <tr>
                    <th scope="rowgroup" colSpan={levels.length + 3} className={`pb-1 text-left ${g > 0 ? "pt-2" : ""}`}>
                      <span className="sticky left-0 text-[0.6875rem] font-semibold text-[var(--ink-secondary)]">
                        {group.label}
                      </span>
                    </th>
                  </tr>
                  {items.map((item) => (
                    <HeatmapRow
                      key={item.row.ticker}
                      item={item}
                      fullColorPct={config.fullColorPct}
                      onSelectBond={onSelectBond}
                      onSelectLevel={onSelectLevel}
                    />
                  ))}
                </tbody>
              );
            })
          ) : (
            <tbody>
              {heatmap.map((item) => (
                <HeatmapRow
                  key={item.row.ticker}
                  item={item}
                  fullColorPct={config.fullColorPct}
                  onSelectBond={onSelectBond}
                  onSelectLevel={onSelectLevel}
                />
              ))}
            </tbody>
          )}
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[0.6875rem] text-[var(--ink-secondary)]">
        <div className="flex flex-col gap-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-5 shrink-0 rounded-[3px] ring-1 ring-inset ring-[var(--ink-primary)]" />
            Columna más cercana a la {yieldLabel} de hoy
          </span>
          {config.caveat && <span className="text-[var(--ink-muted)]">{config.caveat}</span>}
          {missingTickers.length > 0 && <span>Sin precio confiable: {missingTickers.join(", ")}</span>}
        </div>
        <div className="flex items-center gap-2">
          <span>Una columna cada</span>
          <div
            className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
            role="group"
            aria-label="Puntos porcentuales entre columnas"
          >
            {config.steps.map((step) => (
              <button
                key={step}
                type="button"
                aria-pressed={activeStep === step}
                onClick={() => setStepPct(step)}
                className={`cursor-pointer rounded-md px-2 py-1 font-mono font-semibold transition-colors ${
                  activeStep === step
                    ? SEGMENT_ON
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {formatNumberAR(step, Number.isInteger(step) ? 0 : Math.abs(Math.round(step * 10) - step * 10) < 1e-6 ? 1 : 2)}
              </button>
            ))}
          </div>
          <span>pp</span>
        </div>
      </div>
    </div>
  );
}
