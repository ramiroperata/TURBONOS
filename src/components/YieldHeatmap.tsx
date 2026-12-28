"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { BondValuation, UsdPriceBasis } from "@/types/turbonos";
import { matchesCurveFamily, type FamilyCurveRow } from "@/engine/curveSimulator";
import {
  HEATMAP_STEPS_PCT,
  buildYieldHeatmap,
  heatmapCenterPct,
  heatmapLevels,
  type HeatmapStepPct,
  type YieldHeatmapRow,
} from "@/engine/yieldHeatmap";
import { formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { heatBackground } from "@/lib/heatColor";

/** El color llega al máximo en ±40%. Es fijo: un tono dice siempre lo mismo, en MEP, en CCL y con cualquier paso. */
const FULL_COLOR_PCT = 40;
/** Con más, el número deja de leerse bien sobre el verde (contraste menor a 4,5). */
const MAX_STRENGTH = 56;

const GROUPS = [
  { law: "ARG", label: "Bonares · ley argentina" },
  { law: "NY", label: "Globales · ley Nueva York" },
] as const;

const formatLevel = (pct: number) => `${formatNumberAR(pct, Number.isInteger(pct) ? 0 : 1)}%`;
/** En la celda va sin el signo %, que ya está en el título: así entran las trece columnas. */
const formatCell = (pct: number | null) => formatPct(pct, 1, true).replace("%", "");

const STICKY = "sticky left-0 z-10 bg-[var(--surface-panel)]";
const HEAD = "pb-1.5 text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]";

function HeatmapRow({
  item,
  onSelectBond,
  onSelectLevel,
}: {
  item: YieldHeatmapRow;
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
            style={cell.priceChangePct === null ? undefined : heatBackground(cell.priceChangePct, FULL_COLOR_PCT, MAX_STRENGTH)}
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
export const HEATMAP_SUBTITLE = "Cuánto cambia el precio, en %, si el bono pasa a rendir la TIR de la columna.";

/** Bonares y Globales contra niveles de TIR: todos los escenarios de "Tasa objetivo" a la vez. */
export function YieldHeatmap({
  rows,
  valuations,
  usdPriceBasis,
  yieldLabel,
  selectedLevelPct = null,
  onSelectBond,
  onSelectLevel,
}: {
  rows: FamilyCurveRow[];
  /** Todas las del catálogo: con ellas se nombra el soberano que quedó afuera por no tener un precio confiable. */
  valuations: BondValuation[];
  usdPriceBasis: UsdPriceBasis;
  yieldLabel: string;
  /** TIR objetivo del simulador, si está en uso. */
  selectedLevelPct?: number | null;
  onSelectBond: (ticker: string) => void;
  /** Lleva una columna al simulador. Donde no hay simulador, las columnas no se tocan. */
  onSelectLevel?: (levelPct: number) => void;
}) {
  const [stepPct, setStepPct] = useState<HeatmapStepPct>(1);
  const [anchor, setAnchor] = useState<{ basis: UsdPriceBasis; centerPct: number | null }>({
    basis: usdPriceBasis,
    centerPct: null,
  });
  // Al pasar de MEP a CCL las TIR cambian de nivel: el centro se busca de nuevo.
  const centerPct = heatmapCenterPct(rows, anchor.basis === usdPriceBasis ? anchor.centerPct : null);
  if (centerPct !== anchor.centerPct || usdPriceBasis !== anchor.basis) {
    setAnchor({ basis: usdPriceBasis, centerPct });
  }

  const levels = useMemo(() => (centerPct === null ? [] : heatmapLevels(centerPct, stepPct)), [centerPct, stepPct]);
  const heatmap = useMemo(() => buildYieldHeatmap(rows, "SOBERANOS", levels), [rows, levels]);

  const missingTickers = useMemo(() => {
    const shown = new Set(rows.map((r) => r.ticker));
    return valuations
      .filter((v) => matchesCurveFamily(v, "SOBERANOS") && !shown.has(v.bond.ticker))
      .map((v) => v.bond.ticker);
  }, [rows, valuations]);

  // En el celular no entran todas las columnas: arranca en el medio, donde están las TIR de hoy.
  const scrollRef = useRef<HTMLDivElement>(null);
  const hasLevels = levels.length > 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (hasLevels && el) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  }, [hasLevels]);

  if (!hasLevels) {
    return <p className="py-6 text-center text-xs text-[var(--ink-secondary)]">Todavía no hay precios de soberanos para armar el mapa.</p>;
  }

  return (
    <div className="@container flex flex-col gap-2.5">
      <div ref={scrollRef} className="overflow-x-auto">
        <table className="w-full border-collapse">
          <caption className="sr-only">
            Cambio de precio, en %, de cada bono soberano si pasa a rendir la TIR de cada columna
          </caption>
          <thead>
            <tr>
              <th scope="col" className={`${STICKY} ${HEAD} text-left`}>
                Bono
              </th>
              <th scope="col" className={`${HEAD} hidden pr-2 text-right @2xl:table-cell`}>
                US$
              </th>
              <th scope="col" className={`${HEAD} hidden pr-2 text-right @lg:table-cell`}>
                TIR hoy
              </th>
              {levels.map((level) => {
                const isSelected = selectedLevelPct !== null && Math.abs(selectedLevelPct - level) < 0.01;
                const look = `block w-full rounded-[3px] py-1 text-center font-mono text-[0.6875rem] font-semibold tabular-nums @2xl:text-[0.6875rem] ${
                  isSelected ? "accent-solid" : "bg-[var(--surface-subtle)] text-[var(--ink-primary)]"
                }`;
                return (
                  <th key={level} scope="col" className="min-w-[2.375rem] px-px pb-1.5">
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
          {GROUPS.map((group, g) => {
            const items = heatmap.filter((h) => h.row.group === group.law);
            if (items.length === 0) return null;
            return (
              <tbody key={group.law}>
                <tr>
                  <th scope="rowgroup" colSpan={levels.length + 3} className={`pb-1 text-left ${g > 0 ? "pt-2" : ""}`}>
                    <span className="sticky left-0 text-[0.6875rem] font-semibold text-[var(--ink-secondary)]">{group.label}</span>
                  </th>
                </tr>
                {items.map((item) => (
                  <HeatmapRow key={item.row.ticker} item={item} onSelectBond={onSelectBond} onSelectLevel={onSelectLevel} />
                ))}
              </tbody>
            );
          })}
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[0.6875rem] text-[var(--ink-secondary)]">
        <div className="flex flex-col gap-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-5 shrink-0 rounded-[3px] ring-1 ring-inset ring-[var(--ink-primary)]" />
            Columna más cercana a la {yieldLabel} de hoy
          </span>
          {missingTickers.length > 0 && <span>Sin precio confiable: {missingTickers.join(", ")}</span>}
        </div>
        <div className="flex items-center gap-2">
          <span>Una columna cada</span>
          <div
            className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
            role="group"
            aria-label="Puntos de TIR entre columnas"
          >
            {HEATMAP_STEPS_PCT.map((step) => (
              <button
                key={step}
                type="button"
                aria-pressed={stepPct === step}
                onClick={() => setStepPct(step)}
                className={`cursor-pointer rounded-md px-2 py-1 font-mono font-semibold transition-colors ${
                  stepPct === step ? "accent-solid" : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {formatNumberAR(step, Number.isInteger(step) ? 0 : 1)}
              </button>
            ))}
          </div>
          <span>pp</span>
        </div>
      </div>
    </div>
  );
}
