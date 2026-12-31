"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { AllocationCut, TaggedHolding } from "@/engine/portfolio/allocation";
import {
  buildPortfolioTreemap,
  layoutSquarified,
  type TreemapCurrency,
  type TreemapLeaf,
  type TreemapMetric,
} from "@/engine/portfolio/treemap";
import { formatDateAR, formatMoney, formatPct } from "@/lib/format";
import type { EquityList } from "@/types/equity";
import type { PortfolioBook } from "@/types/portfolio";
import type { HistoryState } from "./context";
import { CardNote } from "../macro/parts";
import { HowItWorks } from "../macro/TrendBlock";
import { Card, EmptyChart, Segmented, SourceIssue } from "./ui";

const METRICS = [
  { value: "day", label: "Hoy" },
  { value: "m1", label: "1M" },
  { value: "ytd", label: "Año" },
  { value: "y1", label: "1A" },
  { value: "unrealized", label: "Desde compra" },
] as const;

const CURRENCIES = [
  { value: "ARS", label: "ARS" },
  { value: "MEP", label: "USD MEP" },
] as const;

const METRIC_LABEL: Record<TreemapMetric, string> = {
  day: "Variación del día",
  m1: "Retorno 1 mes",
  ytd: "Retorno del año",
  y1: "Retorno 1 año",
  unrealized: "Resultado desde compra",
};

function tileBackground(metricPct: number | null, scalePct: number): string {
  if (metricPct === null) return "var(--surface-subtle)";
  if (Math.abs(metricPct) < 0.05) return "var(--surface-muted)";
  const t = Math.min(1, Math.abs(metricPct) / Math.max(0.5, scalePct));
  const mix = Math.round(14 + t * 30);
  const signal = metricPct > 0 ? "var(--signal-pos)" : "var(--signal-neg)";
  return `color-mix(in srgb, ${signal} ${mix}%, var(--surface-muted))`;
}

function tileAccent(metricPct: number | null): string {
  if (metricPct === null || Math.abs(metricPct) < 0.05) return "var(--border-hairline)";
  return metricPct > 0 ? "var(--signal-pos)" : "var(--signal-neg)";
}

function metricValueClass(metricPct: number | null): string {
  if (metricPct === null || Math.abs(metricPct) < 0.05) return "text-[var(--ink-secondary)]";
  return metricPct > 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]";
}

function LeafButton({
  leaf,
  left,
  top,
  width,
  height,
  pixelW,
  pixelH,
  scalePct,
  isSelected,
  onSelect,
  onHover,
}: {
  leaf: TreemapLeaf;
  left: number;
  top: number;
  width: number;
  height: number;
  pixelW: number;
  pixelH: number;
  scalePct: number;
  isSelected: boolean;
  onSelect: () => void;
  onHover: (leaf: TreemapLeaf | null) => void;
}) {
  const showLabel = pixelW >= 48 && pixelH >= 28;
  const showValue = pixelW >= 62 && pixelH >= 44;
  const showWeight = pixelW >= 80 && pixelH >= 62;
  const ariaValue = leaf.metricPct === null ? leaf.metricMissingReason ?? "sin dato" : formatPct(leaf.metricPct, 1, true);

  return (
    <button
      type="button"
      onClick={onSelect}
      onMouseEnter={() => onHover(leaf)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(leaf)}
      onBlur={() => onHover(null)}
      aria-label={`${leaf.label}, peso ${formatPct(leaf.weightPct, 1)}, ${ariaValue}`}
      className={`absolute flex cursor-pointer flex-col items-start justify-center overflow-hidden rounded-[4px] border px-1.5 text-left transition-[filter,border-color] duration-150 hover:brightness-110 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)] ${
        isSelected ? "z-10 border-[var(--brand-accent)]" : leaf.metricPct === null ? "border-dashed border-[var(--border-hairline)]" : "border-[var(--surface-panel)]/70"
      }`}
      style={{
        left: `${left}%`,
        top: `${top}%`,
        width: `${width}%`,
        height: `${height}%`,
        backgroundColor: tileBackground(leaf.metricPct, scalePct),
        boxShadow: leaf.metricPct === null ? undefined : `inset 0 2px 0 ${tileAccent(leaf.metricPct)}`,
      }}
    >
      {showLabel && (
        <span className="max-w-full truncate text-xs font-semibold leading-tight text-[var(--ink-primary)]">
          {leaf.label}
        </span>
      )}
      {showValue && (
        <span className={`max-w-full truncate font-mono text-[0.6875rem] font-medium leading-tight tabular-nums ${leaf.metricPct === null ? "text-[var(--ink-muted)]" : "text-[var(--ink-primary)]"}`}>
          {leaf.metricPct === null ? "s/d" : formatPct(leaf.metricPct, 1, true)}
        </span>
      )}
      {showWeight && (
        <span className="max-w-full truncate font-mono text-[0.625rem] leading-tight tabular-nums text-[var(--ink-secondary)]">
          {formatPct(leaf.weightPct, 1)}
        </span>
      )}
    </button>
  );
}

export function PortfolioTreemapCard({
  rows,
  cut,
  cutLabel,
  history,
  book,
  onSelectBond,
  onSelectEquity,
  displayCurrency,
  onDisplayCurrency,
}: {
  rows: readonly TaggedHolding[];
  cut: AllocationCut;
  cutLabel: string;
  history: HistoryState;
  book: PortfolioBook;
  onSelectBond: (ticker: string) => void;
  onSelectEquity?: (paper: { list: EquityList; symbol: string }) => void;
  displayCurrency?: TreemapCurrency;
  onDisplayCurrency?: (currency: TreemapCurrency) => void;
}) {
  const [metric, setMetric] = useState<TreemapMetric>("day");
  const [localCurrency, setLocalCurrency] = useState<TreemapCurrency>("ARS");
  const currency = displayCurrency ?? localCurrency;
  const setCurrency = onDisplayCurrency ?? setLocalCurrency;
  const [focusedGroup, setFocusedGroup] = useState<string | null>(null);
  const [hoveredLeaf, setHoveredLeaf] = useState<TreemapLeaf | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 720, height: 360 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) setSize({ width: rect.width, height: rect.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const data = useMemo(
    () => buildPortfolioTreemap({ rows, cut, metric, currency, panel: history.panel }),
    [rows, cut, metric, currency, history.panel]
  );

  // Al cambiar el corte, si el grupo enfocado ya no existe, volvemos a toda la cartera.
  const activeGroup = useMemo(
    () => (focusedGroup ? data.groups.find((g) => g.label === focusedGroup) ?? null : null),
    [data.groups, focusedGroup]
  );

  const aspectRatio = size.height > 0 ? size.width / size.height : 1.8;

  const allLeaves = useMemo(() => data.groups.flatMap((g) => g.leaves), [data.groups]);
  const activeLeaf = useMemo(
    () => hoveredLeaf ?? (selectedKey ? allLeaves.find((l) => l.key === selectedKey) ?? null : null),
    [hoveredLeaf, selectedKey, allLeaves]
  );

  const needsHistory = metric === "m1" || metric === "ytd" || metric === "y1";
  const historyIssue =
    needsHistory && !history.panel
      ? history.status === "loading"
        ? "Cargando la historia de precios para este plazo…"
        : "Sin historia de precios para este plazo: podés ver Hoy o Desde compra."
      : needsHistory && history.panel && !data.historyRange
        ? "La historia descargada no cubre este plazo todavía."
        : null;

  if (rows.length === 0) {
    return (
      <Card id="pf-treemap" title="Mapa de composición y rendimiento" note={`Por ${cutLabel.toLowerCase()}.`}>
        <EmptyChart text="No hay tenencias valuadas para mostrar en el mapa." />
      </Card>
    );
  }

  const groupRects = activeGroup
    ? []
    : layoutSquarified(
        data.groups.map((g) => ({ ...g, value: g.valueArs })),
        aspectRatio
      );

  const drilledLeafRects = activeGroup
    ? layoutSquarified(
        activeGroup.leaves.map((l) => ({ ...l, value: l.valueArs })),
        aspectRatio
      )
    : [];

  return (
    <Card
      id="pf-treemap"
      title="Mapa de composición y rendimiento"
      note={`Área = peso en cartera por ${cutLabel.toLowerCase()}. Color = ${METRIC_LABEL[metric].toLowerCase()}${
        metric === "day" ? "" : currency === "ARS" ? " en pesos" : " en dólares MEP"
      }${data.historyRange ? ` (${formatDateAR(data.historyRange.from)} al ${formatDateAR(data.historyRange.to)})` : ""}.`}
      controls={
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Qué variación pintar" options={METRICS} value={metric} onChange={setMetric} />
          {metric !== "day" && (
            <Segmented label="Moneda de la variación" options={CURRENCIES} value={currency} onChange={setCurrency} />
          )}
        </div>
      }
    >
      {activeGroup && (
        <div className="mb-2 flex flex-wrap items-center gap-2 text-[0.8125rem]">
          <button
            type="button"
            onClick={() => setFocusedGroup(null)}
            className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
          >
            <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
            Toda la cartera
          </button>
          <span className="text-[var(--ink-muted)]">/</span>
          <span className="font-semibold text-[var(--ink-primary)]">{activeGroup.label}</span>
          <span className="font-mono text-xs tabular-nums text-[var(--ink-secondary)]">
            {formatPct(activeGroup.weightPct, 1)}
            {activeGroup.metricPct !== null && ` · ${formatPct(activeGroup.metricPct, 1, true)}`}
          </span>
        </div>
      )}

      {historyIssue && <SourceIssue text={historyIssue} />}

      <div
        ref={containerRef}
        role="region"
        aria-label={`Mapa de composición y rendimiento por ${cutLabel}`}
        className="relative mt-2 h-80 w-full overflow-hidden rounded-lg bg-[var(--surface-canvas)] md:h-[26rem]"
      >
        {activeGroup
          ? drilledLeafRects.map((rect) => (
              <LeafButton
                key={rect.item.key}
                leaf={rect.item}
                left={rect.x}
                top={rect.y}
                width={rect.w}
                height={rect.h}
                pixelW={(rect.w / 100) * size.width}
                pixelH={(rect.h / 100) * size.height}
                scalePct={data.scalePct}
                isSelected={selectedKey === rect.item.key}
                onSelect={() => setSelectedKey((prev) => (prev === rect.item.key ? null : rect.item.key))}
                onHover={setHoveredLeaf}
              />
            ))
          : groupRects.map((gRect) => {
              const g = gRect.item;
              const groupPixelW = (gRect.w / 100) * size.width;
              const groupPixelH = (gRect.h / 100) * size.height;

              if (g.leaves.length === 1) {
                const leaf = g.leaves[0];
                return (
                  <LeafButton
                    key={leaf.key}
                    leaf={leaf}
                    left={gRect.x}
                    top={gRect.y}
                    width={gRect.w}
                    height={gRect.h}
                    pixelW={groupPixelW}
                    pixelH={groupPixelH}
                    scalePct={data.scalePct}
                    isSelected={selectedKey === leaf.key}
                    onSelect={() => setSelectedKey((prev) => (prev === leaf.key ? null : leaf.key))}
                    onHover={setHoveredLeaf}
                  />
                );
              }

              const showHeader = groupPixelW >= 110 && groupPixelH >= 74;
              const headerH = showHeader ? 20 : 0;
              const innerW = Math.max(1, groupPixelW - 4);
              const innerH = Math.max(1, groupPixelH - headerH - 4);
              const leafRects = layoutSquarified(
                g.leaves.map((l) => ({ ...l, value: l.valueArs })),
                innerW / innerH
              );

              return (
                <div
                  key={g.label}
                  className="absolute overflow-hidden rounded-[6px] border border-[var(--border-strong)]/80 bg-[var(--surface-panel)]"
                  style={{
                    left: `${gRect.x}%`,
                    top: `${gRect.y}%`,
                    width: `${gRect.w}%`,
                    height: `${gRect.h}%`,
                  }}
                >
                  {showHeader && (
                    <button
                      type="button"
                      onClick={() => setFocusedGroup(g.label)}
                      title={`Ver solo ${g.label}`}
                      className="flex h-5 w-full cursor-pointer items-center justify-between gap-2 bg-[var(--surface-subtle)] px-1.5 text-left text-[0.625rem] hover:bg-[var(--surface-hover)]"
                    >
                      <span className="truncate font-semibold text-[var(--ink-primary)]">{g.label}</span>
                      <span className="shrink-0 font-mono tabular-nums text-[var(--ink-secondary)]">
                        {formatPct(g.weightPct, 1)}
                        {g.metricPct !== null && (
                          <span className={`ml-1 ${metricValueClass(g.metricPct)}`}>{formatPct(g.metricPct, 1, true)}</span>
                        )}
                      </span>
                    </button>
                  )}
                  <div className="relative" style={{ height: showHeader ? "calc(100% - 1.25rem)" : "100%" }}>
                    {leafRects.map((lRect) => (
                      <LeafButton
                        key={lRect.item.key}
                        leaf={lRect.item}
                        left={lRect.x}
                        top={lRect.y}
                        width={lRect.w}
                        height={lRect.h}
                        pixelW={(lRect.w / 100) * innerW}
                        pixelH={(lRect.h / 100) * innerH}
                        scalePct={data.scalePct}
                        isSelected={selectedKey === lRect.item.key}
                        onSelect={() => setSelectedKey((prev) => (prev === lRect.item.key ? null : lRect.item.key))}
                        onHover={setHoveredLeaf}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
      </div>

      {/* Barra fija de detalle (sirve en escritorio y en celular sin salir de la pantalla) */}
      <div
        aria-live="polite"
        className="mt-2.5 flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3 py-2 text-[0.8125rem]"
      >
        {activeLeaf ? (
          <>
            <div className="min-w-0">
              <span className="font-semibold text-[var(--ink-primary)]">{activeLeaf.label}</span>
              {activeLeaf.name !== activeLeaf.symbol && (
                <span className="ml-2 text-xs text-[var(--ink-secondary)]">{activeLeaf.name}</span>
              )}
              <span className="ml-2 text-xs text-[var(--ink-muted)]">· {activeLeaf.group}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs tabular-nums">
              <span className="text-[var(--ink-secondary)]">Peso {formatPct(activeLeaf.weightPct, 1)}</span>
              <span className="text-[var(--ink-primary)]">
                {formatMoney(activeLeaf.valueArs, "ARS", false, 0)}
                {activeLeaf.valueUsd !== null && ` (${formatMoney(activeLeaf.valueUsd, "USD", false, 0)})`}
              </span>
              <span className={metricValueClass(activeLeaf.metricPct)}>
                {activeLeaf.metricPct === null
                  ? `s/d (${activeLeaf.metricMissingReason ?? "sin dato"})`
                  : formatPct(activeLeaf.metricPct, 2, true)}
              </span>
              {activeLeaf.isBondOrOn ? (
                <button
                  type="button"
                  onClick={() => onSelectBond(activeLeaf.symbol)}
                  className="cursor-pointer font-sans text-xs font-medium text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-4"
                >
                  Ver ficha
                </button>
              ) : (
                (activeLeaf.holdingClass === "stock" || activeLeaf.holdingClass === "cedear") &&
                onSelectEquity && (
                  <button
                    type="button"
                    onClick={() =>
                      onSelectEquity({ list: activeLeaf.holdingClass === "cedear" ? "cedears" : "stocks", symbol: activeLeaf.symbol })
                    }
                    className="cursor-pointer font-sans text-xs font-medium text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-4"
                  >
                    Ver ficha
                  </button>
                )
              )}
            </div>
          </>
        ) : (
          <p className="text-xs text-[var(--ink-secondary)]">
            Pasá el mouse o tocá una celda para ver su detalle. Tocá el encabezado de un grupo para ampliarlo.
          </p>
        )}
      </div>

      {/* Escala cromática */}
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
        <div className="flex items-center gap-2">
          <span className="font-mono tabular-nums">−{formatPct(data.scalePct, 0)}</span>
          <span
            aria-hidden
            className="h-2.5 w-32 rounded-[3px] border border-[var(--border-hairline)]"
            style={{
              background:
                "linear-gradient(to right, color-mix(in srgb, var(--signal-neg) 44%, var(--surface-muted)), var(--surface-muted), color-mix(in srgb, var(--signal-pos) 44%, var(--surface-muted)))",
            }}
          />
          <span className="font-mono tabular-nums">+{formatPct(data.scalePct, 0)}</span>
          <span className="ml-2 inline-flex items-center gap-1">
            <span aria-hidden className="h-2.5 w-2.5 rounded-[2px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)]" />
            Sin dato
          </span>
        </div>
        <span className="tabular-nums">
          Cobertura de la variación: {formatPct(data.metricCoveragePct, 0)}
          {book.fx.mep === null && metric !== "day" && currency === "MEP" ? " (falta MEP en vivo)" : ""}
        </span>
      </div>

      {data.missingCount > 0 && !historyIssue && (
        <CardNote>
          {data.missingCount === 1
            ? "1 posición no tiene dato"
            : `${data.missingCount} posiciones no tienen dato`}{" "}
          para {METRIC_LABEL[metric].toLowerCase()} y{" "}
          {data.missingCount === 1 ? "se muestra neutra" : "se muestran neutras"}.
        </CardNote>
      )}

      <HowItWorks>
        <p>
          El área de cada celda es proporcional a su peso en pesos sobre toda la cartera. En «Hoy» se usa la variación informada por el mercado; en
          «Desde compra», el resultado no realizado sobre el costo promedio; y en 1M, Año y 1A, el retorno compuesto de la historia de precios (con
          cupones en bonos).
        </p>
        <p>
          La intensidad del color se ajusta al percentil 90 de las variaciones para que un solo papel extremo no opaque al resto. Los activos sin dato
          nunca se muestran como 0%.
        </p>
      </HowItWorks>
    </Card>
  );
}
