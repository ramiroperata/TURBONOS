"use client";

import type { CountryRiskEstimate } from "@/engine/curveAnalyticsEngine";
import { memo, useState } from "react";
import { ArrowRight, ChevronDown, ChevronUp } from "lucide-react";
import { ARS_METRIC_LABEL, displayYieldForBond, usdYieldLabel } from "@/engine/yieldDisplay";
import type {
  ArsYieldMetric,
  BondValuation,
  CaucionRates,
  LiveFxSnapshot,
  PriceFeedMeta,
  PriceSourceId,
  UsdYieldConvention,
} from "@/types/turbonos";
import {
  formatCompactVolume,
  formatDateAR,
  formatMoney,
  formatNumberAR,
  formatPct,
} from "@/lib/format";

interface MarketPulseBarProps {
  fx: LiveFxSnapshot;
  cerValue: number;
  cerDate: string;
  isCerStale: boolean;
  tamarValue: number;
  tamarDate: string;
  isTamarStale: boolean;
  fxA3500Value: number;
  fxA3500Date: string;
  isFxStale: boolean;
  medianLegislationSpreadBps: number | null;
  caucion?: CaucionRates | null;
  embiBps?: number | null;
  /** true si embiBps es el dato publicado; false si es la estimación en vivo. */
  embiIsPublished?: boolean;
  countryRisk?: CountryRiskEstimate | null;
  usdYieldConvention: UsdYieldConvention;
  /** Curvas principales (pesos y USD) degradadas por falta de cotizaciones limpias. */
  degradedCurves?: Array<{ label: string; detail: string }>;
  /** Salud del feed de /api/prices; ausente en respuestas viejas o mocks. */
  feedMeta?: PriceFeedMeta | null;
}

/**
 * Macro Ticker Ribbon compacto de una sola línea (44px).
 * Vive en el chrome superior sin robar espacio vertical al contenido de cada vista.
 */
function MarketPulseBarImpl({
  fx,
  cerValue,
  cerDate,
  isCerStale,
  tamarValue,
  tamarDate,
  isTamarStale,
  fxA3500Value,
  fxA3500Date,
  isFxStale,
  medianLegislationSpreadBps,
  caucion,
  embiBps,
  embiIsPublished = false,
  countryRisk = null,
  usdYieldConvention,
  degradedCurves = [],
  feedMeta,
}: MarketPulseBarProps) {
  const usdUnitText = usdYieldConvention === "sa" ? "semestral" : "TEA";
  const caucionDays = caucion?.shortest?.days ?? 1;
  return (
    <section
      aria-label="Indicadores macro y cambiarios en vivo"
      className="no-scrollbar flex items-center gap-0 overflow-x-auto border-b border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 sm:px-5"
    >
      <TickerItem
        label="MEP"
        title={`Dólar MEP (${fx.sourceTicker ?? "live"})`}
        value={fx.mep !== null ? `$${formatNumberAR(fx.mep, 2)}` : "—"}
        sub={
          fx.mepPctChange !== null
            ? formatPct(fx.mepPctChange, 2, true)
            : (fx.sourceTicker ?? "live")
        }
        subTone={
          fx.mepPctChange !== null
            ? fx.mepPctChange > 0
              ? "neg"
              : fx.mepPctChange < 0
                ? "pos"
                : "muted"
            : "muted"
        }
      />
      <TickerDivider />
      <TickerItem
        label="CCL"
        title={`Dólar CCL · Canje CCL/MEP ${fx.canjePct !== null ? formatPct(fx.canjePct, 2, true) : "—"}`}
        value={fx.ccl !== null ? `$${formatNumberAR(fx.ccl, 2)}` : "—"}
        sub={fx.canjePct !== null ? formatPct(fx.canjePct, 1, true) : "—"}
        subPrefix="Canje "
        subPrefixClass="hidden 2xl:inline"
      />
      <TickerDivider />
      <TickerItem
        label="A3500"
        title={`Dólar Mayorista Com. A 3500 (${formatDateAR(fxA3500Date)}) · Brecha MEP ${fx.brechaMepPct !== null ? formatPct(fx.brechaMepPct, 2, true) : "—"}`}
        stale={isFxStale}
        dateLabel={formatDateAR(fxA3500Date).slice(0, 5)}
        value={`$${formatNumberAR(fxA3500Value, 2)}`}
        sub={fx.brechaMepPct !== null ? formatPct(fx.brechaMepPct, 1, true) : "—"}
        subPrefix="Brecha "
        subPrefixClass="hidden 2xl:inline"
      />
      <TickerDivider />
      <TickerItem
        label="TAMAR"
        title={`TAMAR TNA BCRA (${formatDateAR(tamarDate)})`}
        stale={isTamarStale}
        dateLabel={formatDateAR(tamarDate).slice(0, 5)}
        value={formatPct(tamarValue, 2)}
        sub="TNA"
        subClass="hidden 2xl:inline"
      />
      <TickerDivider />
      <TickerItem
        label={`Cauc. ${caucionDays}d`}
        title={
          caucionDays === 1 && caucion?.d7Tna != null
            ? `Caución 1 día (${CAUCION_SOURCE_LABEL[caucion.source]}) · 7 días ${formatPct(caucion.d7Tna, 2)}`
            : `Caución ${caucionDays} día${caucionDays === 1 ? "" : "s"} (${caucion ? CAUCION_SOURCE_LABEL[caucion.source] : "sin dato"})${caucionDays === 1 ? "" : ". Sin cotización a 1 día"}`
        }
        value={caucion?.d1Tna != null ? formatPct(caucion.d1Tna, 2) : "—"}
        sub={
          caucionDays === 1 && caucion?.d7Tna != null
            ? `7d ${formatPct(caucion.d7Tna, 1)}`
            : caucion && caucion.source !== "estimated"
              ? "Live"
              : "Est."
        }
        subClass="hidden xl:inline"
      />
      <TickerDivider />
      <TickerItem
        label="CER"
        title={`Coeficiente de Estabilización de Referencia BCRA (${formatDateAR(cerDate)})`}
        stale={isCerStale}
        dateLabel={formatDateAR(cerDate).slice(0, 5)}
        value={formatNumberAR(cerValue, 2)}
        sub="BCRA"
        subClass="hidden 2xl:inline"
      />
      <TickerDivider />
      <TickerItem
        label="EMBI"
        title={[
          embiIsPublished
            ? "Riesgo país publicado (EMBI, ArgentinaDatos): un dato por día."
            : "Sin dato publicado: se muestra la estimación en vivo.",
          countryRisk
            ? `En vivo ${countryRisk.bps} pb: Z-spread semestral de los Globales en cable, ponderado por valor de mercado. ${countryRisk.members
                .map((m) => `${m.ticker} ${m.zSpreadBps} pb (${Math.round(m.weightPct)}%)`)
                .join(", ")}.`
            : null,
        ]
          .filter(Boolean)
          .join(" ")}
        value={embiBps != null ? `${Math.round(embiBps)} pb` : "—"}
        sub={embiIsPublished ? (countryRisk ? `en vivo ${countryRisk.bps}` : "publicado") : "en vivo"}
      />
      <TickerDivider />
      <TickerItem
        label="ARG/NY"
        title={`Spread mediana Ley Argentina vs Ley Nueva York (${usdUnitText})`}
        value={
          medianLegislationSpreadBps !== null
            ? `${medianLegislationSpreadBps > 0 ? "+" : ""}${Math.round(medianLegislationSpreadBps)} pb`
            : "—"
        }
        sub={usdUnitText}
        subClass="hidden 2xl:inline"
      />
      {feedMeta && (
        <>
          <TickerDivider />
          <FeedStatusBadge meta={feedMeta} />
        </>
      )}
      {degradedCurves.length > 0 && (
        <>
          <TickerDivider />
          <span
            title={degradedCurves.map((c) => `${c.label}: ${c.detail}`).join("\n")}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--signal-warn)]"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--signal-warn)]" />
            Curva degradada (poca liquidez)
          </span>
        </>
      )}
    </section>
  );
}

const CAUCION_SOURCE_LABEL: Record<CaucionRates["source"], string> = {
  iol: "IOL",
  argentinadatos: "ArgentinaDatos",
  estimated: "estimada desde TAMAR",
};

const FEED_SOURCE_LABEL: Record<PriceSourceId, string> = {
  PRIMARY: "Primary",
  IOL: "IOL",
  DATA912: "Data912",
  BYMA: "BYMA",
  STALE_CACHE: "Caché",
};

const CIRCUIT_LABEL = {
  CLOSED: "operativo",
  OPEN: "en pausa",
  HALF_OPEN: "probando",
} as const;

function feedStatusTooltip(meta: PriceFeedMeta): string {
  const lines: string[] = [];
  if (meta.degraded && meta.degradedReason) lines.push(meta.degradedReason);
  lines.push(
    `Fuente principal: ${FEED_SOURCE_LABEL[meta.primarySource]} · cobertura ${formatNumberAR(meta.coveragePct, 1)}% del catálogo`
  );
  for (const p of meta.providers) {
    const parts = [
      `${FEED_SOURCE_LABEL[p.source]}: ${p.ok ? "ok" : "sin datos"} (${CIRCUIT_LABEL[p.state]})`,
      `${formatNumberAR(p.tickerCount, 0)} especies`,
    ];
    if (typeof p.latencyMs === "number") parts.push(`${formatNumberAR(p.latencyMs, 0)} ms`);
    if (p.error) parts.push(p.error);
    lines.push(parts.join(" · "));
  }
  return lines.join("\n");
}

/** Fuente de precios y cobertura del catálogo; ámbar si el feed está degradado. */
function FeedStatusBadge({ meta }: { meta: PriceFeedMeta }) {
  const tone = meta.degraded
    ? "border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]"
    : "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]";
  const dot = meta.degraded ? "bg-[var(--signal-warn)]" : "bg-[var(--signal-pos)]";
  return (
    <span
      title={feedStatusTooltip(meta)}
      aria-label={`Feed de precios: ${FEED_SOURCE_LABEL[meta.primarySource]}, cobertura ${formatNumberAR(meta.coveragePct, 0)}%${meta.degraded ? ", degradado" : ""}`}
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] font-semibold ${tone}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      {FEED_SOURCE_LABEL[meta.primarySource]}
      <span className="font-mono tabular-nums">{formatNumberAR(meta.coveragePct, 0)}%</span>
    </span>
  );
}

function TickerDivider() {
  return <span className="mx-2 h-4 w-px shrink-0 bg-[var(--border-hairline)]" />;
}

function TickerItem({
  label,
  value,
  sub,
  subPrefix,
  subPrefixClass = "",
  subClass = "",
  subTone = "muted",
  stale = false,
  dateLabel,
  title,
}: {
  label: string;
  value: string;
  sub: string;
  subPrefix?: string;
  subPrefixClass?: string;
  subClass?: string;
  subTone?: "pos" | "neg" | "muted";
  stale?: boolean;
  dateLabel?: string;
  title?: string;
}) {
  const toneClass =
    subTone === "pos"
      ? "text-[var(--signal-pos)]"
      : subTone === "neg"
        ? "text-[var(--signal-neg)]"
        : "text-[var(--ink-muted)]";

  return (
    <div
      title={title}
      className="flex shrink-0 items-baseline gap-1 py-2 whitespace-nowrap"
    >
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.05em] text-[var(--ink-muted)]">
        {stale && (
          <span
            title={dateLabel ? `Último dato publicado: ${dateLabel}` : "Dato previo"}
            className="h-1.5 w-1.5 rounded-full bg-[var(--signal-warn)]"
          />
        )}
        {label}
      </span>
      <span className="font-mono text-[11px] font-bold tabular-nums text-[var(--ink-primary)]">
        {value}
      </span>
      <span className={`font-mono text-[10px] tabular-nums ${toneClass} ${subClass}`}>
        {subPrefix && <span className={subPrefixClass}>{subPrefix}</span>}
        {sub}
      </span>
    </div>
  );
}

const HEATMAP_SOV_ORDER = [
  "AL30",
  "GD30",
  "AL35",
  "GD35",
  "AE38",
  "GD38",
  "AO27",
  "AO28",
  "GD41",
  "GD46",
];

function tileTone(pct: number | null | undefined): string {
  if (
    pct === null ||
    pct === undefined ||
    !Number.isFinite(pct) ||
    Math.abs(pct) < 0.05
  ) {
    return "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]";
  }
  if (pct >= 1.5) return "border-emerald-400 bg-emerald-100/90 text-emerald-950";
  if (pct > 0) return "border-emerald-200 bg-emerald-50/80 text-emerald-900";
  if (pct <= -1.5) return "border-rose-400 bg-rose-100/90 text-rose-950";
  return "border-rose-200 bg-rose-50/80 text-rose-900";
}

interface DailyHeatmapPanelProps {
  valuations: BondValuation[];
  usdYieldConvention: UsdYieldConvention;
  arsYieldMetric: ArsYieldMetric;
  onOpenDetail: (ticker: string) => void;
  defaultOpen?: boolean;
}

/**
 * Heatmap táctico diario (exclusivo de Monitoreo, colapsado por defecto).
 */
function DailyHeatmapPanelImpl({
  valuations,
  usdYieldConvention,
  arsYieldMetric,
  onOpenDetail,
  defaultOpen = false,
}: DailyHeatmapPanelProps) {
  const [heatmapOpen, setHeatmapOpen] = useState(defaultOpen);
  const [selectedTicker, setSelectedTicker] = useState<string>("AL30");

  const byTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const sovTiles = HEATMAP_SOV_ORDER.map((tk) => byTicker.get(tk)).filter(
    (v): v is BondValuation => v !== undefined
  );
  const fixedTiles = valuations
    .filter((v) => v.bond.type === "FIXED" && v.bond.cashflows.length === 1)
    .sort((a, b) => a.daysToMaturity - b.daysToMaturity)
    .slice(0, 10);

  const activeBond =
    byTicker.get(selectedTicker) ?? sovTiles[0] ?? fixedTiles[0] ?? null;

  const displayYieldFor = (v: BondValuation) =>
    displayYieldForBond(v, usdYieldConvention, arsYieldMetric);

  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[var(--shadow-card)]">
      <button
        id="toggle-daily-heatmap"
        type="button"
        aria-expanded={heatmapOpen}
        onClick={() => setHeatmapOpen((p) => !p)}
        className="flex w-full items-center justify-between px-4 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)] cursor-pointer"
      >
        <span>Heatmap táctico diario · Soberanos USD y LECAP / BONCAP</span>
        {heatmapOpen ? (
          <ChevronUp className="h-3.5 w-3.5" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5" />
        )}
      </button>

      {heatmapOpen && (
        <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-hairline)] px-4 py-3 lg:grid-cols-12">
          <div className="space-y-2.5 lg:col-span-9">
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                Soberanos en dólares · {usdYieldLabel(usdYieldConvention)}
              </div>
              <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
                {sovTiles.map((v) => {
                  const y = displayYieldFor(v);
                  const pct = v.quote?.pctChange ?? null;
                  const active = activeBond?.bond.ticker === v.bond.ticker;
                  return (
                    <button
                      key={v.bond.ticker}
                      type="button"
                      onClick={() => setSelectedTicker(v.bond.ticker)}
                      className={`rounded-lg border px-2 py-1.5 text-left transition-all cursor-pointer ${tileTone(pct)} ${
                        active
                          ? "ring-2 ring-[var(--brand-accent)] ring-offset-1"
                          : "hover:brightness-95"
                      }`}
                    >
                      <div className="font-mono text-[11px] font-bold leading-tight">
                        {v.bond.ticker}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] tabular-nums opacity-85">
                        {y.value !== null ? `${formatNumberAR(y.value, 1)}%` : "—"}
                      </div>
                      <div className="font-mono text-[10px] font-semibold tabular-nums">
                        {pct !== null ? formatPct(pct, 1, true) : "—"}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                LECAP y BONCAP ({ARS_METRIC_LABEL[arsYieldMetric]})
              </div>
              <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
                {fixedTiles.map((v) => {
                  const pct = v.quote?.pctChange ?? null;
                  const active = activeBond?.bond.ticker === v.bond.ticker;
                  return (
                    <button
                      key={v.bond.ticker}
                      type="button"
                      onClick={() => setSelectedTicker(v.bond.ticker)}
                      className={`rounded-lg border px-2 py-1.5 text-left transition-all cursor-pointer ${tileTone(pct)} ${
                        active
                          ? "ring-2 ring-[var(--brand-accent)] ring-offset-1"
                          : "hover:brightness-95"
                      }`}
                    >
                      <div className="font-mono text-[11px] font-bold leading-tight">
                        {v.bond.ticker}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] tabular-nums opacity-85">
                        {displayYieldFor(v).value !== null
                          ? `${formatNumberAR(displayYieldFor(v).value!, arsYieldMetric === "tem" ? 2 : 1)}%`
                          : `${v.daysToMaturity}d`}
                      </div>
                      <div className="font-mono text-[10px] font-semibold tabular-nums">
                        {pct !== null
                          ? formatPct(pct, 2, true)
                          : `${v.daysToMaturity}d`}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {activeBond && (
            <div className="flex flex-col justify-between rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3 lg:col-span-3">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-mono text-sm font-bold text-[var(--ink-primary)]">
                      {activeBond.quoteTicker}
                    </span>
                    <span className="ml-1.5 text-[11px] text-[var(--ink-muted)]">
                      {activeBond.bond.law
                        ? `Ley ${activeBond.bond.law}`
                        : activeBond.bond.subType}
                    </span>
                  </div>
                  {activeBond.quote?.pctChange != null && (
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                        activeBond.quote.pctChange >= 0
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-rose-100 text-rose-800"
                      }`}
                    >
                      {formatPct(activeBond.quote.pctChange, 2, true)}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 truncate text-[11px] text-[var(--ink-muted)]">
                  {activeBond.bond.name}
                </div>

                <div className="mt-2.5 flex items-baseline gap-2">
                  <span className="font-mono text-xl font-bold tabular-nums text-[var(--ink-primary)]">
                    {displayYieldFor(activeBond).value !== null
                      ? formatPct(displayYieldFor(activeBond).value, 2)
                      : "—"}
                  </span>
                  <span className="text-[11px] font-medium text-[var(--ink-muted)]">
                    {displayYieldFor(activeBond).label}
                  </span>
                </div>

                <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] text-[var(--ink-secondary)]">
                  <span>
                    MD:{" "}
                    <strong className="font-mono text-[var(--ink-primary)]">
                      {activeBond.modifiedDuration !== null
                        ? `${formatNumberAR(activeBond.modifiedDuration, 2)}a`
                        : "—"}
                    </strong>
                  </span>
                  <span>
                    Par.:{" "}
                    <strong className="font-mono text-[var(--ink-primary)]">
                      {activeBond.parityPct !== null
                        ? formatPct(activeBond.parityPct, 1)
                        : "—"}
                    </strong>
                  </span>
                  <span>
                    Long:{" "}
                    <strong
                      className={`font-mono ${
                        activeBond.isExecutableArbitrage
                          ? "text-[var(--signal-pos)]"
                          : "text-[var(--ink-primary)]"
                      }`}
                    >
                      {formatPct(activeBond.longEdgePct, 2, true)}
                    </strong>
                  </span>
                  <span>
                    Vol.:{" "}
                    <strong className="font-mono text-[var(--ink-primary)]">
                      {formatCompactVolume(activeBond.tradedVolumeMoney)}
                    </strong>
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => onOpenDetail(activeBond.bond.ticker)}
                className="mt-2.5 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1.5 text-xs font-semibold text-[var(--brand-accent)] transition-colors hover:bg-[var(--brand-soft)] cursor-pointer"
              >
                <span>Abrir detalle</span>
                <span className="font-mono text-[10px] text-[var(--ink-muted)]">
                  {formatMoney(activeBond.marketPrice, activeBond.displayCurrency)}
                </span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Memoizado: no se re-renderiza cuando cambian partes de la app que no le llegan por props. */
export const MarketPulseBar = memo(MarketPulseBarImpl);
export const DailyHeatmapPanel = memo(DailyHeatmapPanelImpl);
