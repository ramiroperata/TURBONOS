"use client";

import { memo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  RotateCcw,
  Share2,
  SlidersHorizontal,
  TrendingUp,
  Upload,
} from "lucide-react";
import type {
  DiscountCurveMode,
  DiscountTermStructureSummary,
  LiveFxSnapshot,
  MarketDevalSource,
  MarketImpliedCurvesMeta,
  OverridesByTicker,
  RemDefaults,
  ScenarioAssumptions,
} from "@/types/turbonos";
import {
  DEFAULT_LONG_END_SPREAD_BPS,
  DEFAULT_TARGET_REAL_RATE_PCT,
  computeAverageTamar,
  computeCumulative12mDeval,
  computeCumulative12mInflation,
  countGlobalDifferences,
  tnaToTea,
  type RemStaleness,
} from "@/engine/dcfEngine";
import { SCENARIO_PRESETS, applyScenarioPreset } from "@/engine/scenarioPresets";
import {
  encodeScenarioToUrlParam,
  exportScenarioJson,
  importScenarioJson,
} from "@/lib/scenarioShare";
import { formatDateAR, formatMonthLabel, formatNumberAR, formatPct } from "@/lib/format";
import { SCENARIO_LIMITS, clampScenarioValue } from "@/lib/scenarioLimits";
import { cerSeriesLastPublishedDate } from "@/engine/cerProjection";
import { RemCutBadge } from "./RemCutBadge";
import { NumericInput } from "./NumericInput";
import { MacroCurveChart } from "./Charts";
import { SEGMENT_ON } from "./segmented";

interface GlobalScenarioPanelProps {
  /** Referencia activa: curva de mercado en vivo cuando `market_curve`, o REM BCRA en `flat`/`fisher_real`. */
  rem: RemDefaults;
  /** Referencia REM BCRA original (usada para Presets de Mesa y tooltips comparativos). */
  rawRem?: RemDefaults;
  globalScenario: ScenarioAssumptions;
  defaultDiscountMode?: DiscountCurveMode;
  marketImpliedMeta?: MarketImpliedCurvesMeta;
  liveFx?: LiveFxSnapshot;
  overridesByTicker?: OverridesByTicker;
  discountCurveSummary?: DiscountTermStructureSummary;
  catalogCount?: number;
  /** Antigüedad del relevamiento REM (sobre el REM crudo, antes del ancla macro). */
  remStaleness?: RemStaleness;
  onUpdateGlobal: (next: ScenarioAssumptions) => void;
  onSwitchDiscountMode?: (mode: DiscountCurveMode) => void;
  onSwitchMarketDevalSource?: (source: MarketDevalSource) => void;
  onRestoreRem: () => void;
  onImportScenario?: (
    nextGlobal: ScenarioAssumptions,
    nextOverrides: OverridesByTicker
  ) => void;
}

const EPS = 1e-6;
const LONG_END_SPREAD_STEP_BPS = 25;
const CER_ANCHORED_HELP =
  "Con serie diaria del BCRA, cada fecha publicada usa el dato oficial y las futuras se proyectan desde el último dato con la inflación del escenario. El CER spot no mueve las valuaciones: para cambiarlas, editá la inflación.";

const EMPTY_FX: LiveFxSnapshot = {
  mep: null,
  ccl: null,
  canjePct: null,
  brechaMepPct: null,
  brechaCclPct: null,
  mepPctChange: null,
  cclPctChange: null,
  sourceTicker: null,
};

function GlobalScenarioPanelImpl({
  rem,
  rawRem,
  globalScenario,
  defaultDiscountMode = "flat",
  marketImpliedMeta,
  liveFx = EMPTY_FX,
  overridesByTicker = {},
  discountCurveSummary,
  catalogCount = 74,
  onUpdateGlobal,
  onSwitchDiscountMode,
  onSwitchMarketDevalSource,
  onRestoreRem,
  onImportScenario,
  remStaleness,
}: GlobalScenarioPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const remForPresets = rawRem ?? rem;
  const activeMode: DiscountCurveMode =
    globalScenario.discountCurveMode ?? defaultDiscountMode;
  const activeDevalSource: MarketDevalSource =
    globalScenario.marketDevalSource ?? "dl";
  const diffCount = countGlobalDifferences(
    globalScenario,
    rem,
    defaultDiscountMode
  );
  const isModified = diffCount > 0;
  const inf12m = computeCumulative12mInflation(globalScenario.monthly);
  const deval12m = computeCumulative12mDeval(globalScenario.monthly);
  const avgTamar = computeAverageTamar(globalScenario.monthly);
  const discountTEA = tnaToTea(globalScenario.discountRateTNA);
  const targetRealRate =
    globalScenario.targetRealRatePct ?? DEFAULT_TARGET_REAL_RATE_PCT;
  const cerAnchoredUntil = cerSeriesLastPublishedDate(rem);
  // Se muestra la prima efectiva; el escenario guarda el ajuste sobre la de mercado.
  const marketLongEndSpread =
    discountCurveSummary?.marketLongEndSpreadBps ?? DEFAULT_LONG_END_SPREAD_BPS;
  const longEndSpreadOffset = marketLongEndSpread - DEFAULT_LONG_END_SPREAD_BPS;
  const longEndSpread =
    (globalScenario.longEndSpreadBps ?? DEFAULT_LONG_END_SPREAD_BPS) + longEndSpreadOffset;
  const farSpread = discountCurveSummary?.longEndFarSpreadBps ?? null;
  const farFrom = discountCurveSummary?.longEndFarFrom ?? null;
  const updateLongEndSpread = (val: number) => {
    const next = clampScenarioValue("longEndSpreadBps", val - longEndSpreadOffset, { integer: true });
    if (next === null) return;
    onUpdateGlobal({ ...globalScenario, longEndSpreadBps: next });
  };

  const liveBrechaPct =
    liveFx.brechaMepPct !== null && Number.isFinite(liveFx.brechaMepPct)
      ? liveFx.brechaMepPct
      : 5.0;

  const impliedFisher12mTea =
    ((1 + inf12m / 100) * (1 + targetRealRate / 100) - 1) * 100;

  const remMonthlyMap = new Map(rem.monthly.map((m) => [m.month, m]));
  const rawRemMonthlyMap = new Map(remForPresets.monthly.map((m) => [m.month, m]));

  const updateMonthField = (
    month: string,
    field: "inflationMonthlyPct" | "tamarTNA" | "devalMonthlyPct",
    nextVal: number | undefined
  ) => {
    if (nextVal === undefined) return;
    onUpdateGlobal({
      ...globalScenario,
      monthly: globalScenario.monthly.map((pt) =>
        pt.month === month ? { ...pt, [field]: nextVal } : pt
      ),
    });
  };

  const applyShift = (
    field: "inflationMonthlyPct" | "tamarTNA" | "devalMonthlyPct",
    delta: number,
    min: number,
    max: number
  ) => {
    const clamp = (v: number) =>
      Math.min(max, Math.max(min, Math.round((v + delta) * 100) / 100));
    onUpdateGlobal({
      ...globalScenario,
      monthly: globalScenario.monthly.map((pt) => ({
        ...pt,
        [field]: clamp(pt[field]),
      })),
      longTerm: {
        ...globalScenario.longTerm,
        [field]: clamp(globalScenario.longTerm[field]),
      },
    });
  };

  const handleShareUrl = async () => {
    try {
      const encoded = encodeScenarioToUrlParam(
        globalScenario,
        rem,
        overridesByTicker,
        defaultDiscountMode
      );
      const url = new URL(window.location.href);
      url.searchParams.set("sc", encoded);
      // Este enlace es del escenario: los supuestos de Macro no van sin que nadie lo pida.
      url.hash = "";
      await navigator.clipboard.writeText(url.toString());
      setCopiedUrl(true);
      setShareFeedback({ tone: "ok", text: "Enlace copiado al portapapeles." });
      window.setTimeout(() => setCopiedUrl(false), 2500);
    } catch {
      setShareFeedback({
        tone: "error",
        text: "No se pudo copiar el enlace automáticamente.",
      });
    }
  };

  const handleExportJson = () => {
    const json = exportScenarioJson(
      globalScenario,
      rem,
      overridesByTicker,
      defaultDiscountMode
    );
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `turbonos-escenario-${rem.asOfDate}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setShareFeedback({ tone: "ok", text: "Escenario exportado como JSON." });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const res = importScenarioJson(text, remForPresets, defaultDiscountMode);
      if (!res.ok) {
        setShareFeedback({ tone: "error", text: res.error });
        return;
      }
      if (onImportScenario) {
        onImportScenario(res.globalScenario, res.overridesByTicker);
      } else {
        onUpdateGlobal(res.globalScenario);
      }
      setShareFeedback({
        tone: "ok",
        text: `Escenario "${file.name}" importado correctamente.`,
      });
    } catch {
      setShareFeedback({
        tone: "error",
        text: "Error leyendo el archivo JSON seleccionado.",
      });
    }
  };

  return (
    <section
      aria-label="Editor del Escenario Global"
      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[var(--shadow-card)]"
    >
      {/* Barra superior colapsable */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 sm:px-5">
        <button
          id="toggle-global-scenario"
          type="button"
          onClick={() => setIsOpen((prev) => !prev)}
          aria-expanded={isOpen}
          className="group flex flex-1 items-center gap-3 text-left focus:outline-none cursor-pointer"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] transition-colors group-hover:text-[var(--brand-accent)]">
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </span>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xs font-bold uppercase tracking-[0.06em] text-[var(--ink-primary)]">
                Escenario Global
              </h2>
              {activeMode === "market_curve" && (
                <span className="inline-flex items-center rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[0.6875rem] font-semibold text-[var(--ink-primary)]">
                  Curva de Mercado (en vivo)
                </span>
              )}
              {activeMode === "fisher_real" && (
                <span className="inline-flex items-center rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[0.6875rem] font-semibold text-[var(--ink-primary)]">
                  Real Fisher {formatPct(targetRealRate, 1)}
                </span>
              )}
              {isModified ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[0.6875rem] font-semibold text-[var(--brand-accent)]">
                  Global · {diffCount} {diffCount === 1 ? "cambio" : "cambios"}
                </span>
              ) : activeMode === "market_curve" &&
                marketImpliedMeta?.hasLiveMarketData ? (
                <span className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-muted)] px-2 py-0.5 text-[0.6875rem] font-medium text-[var(--ink-secondary)]">
                  IPC · TAMAR ·{" "}
                  {marketImpliedMeta.devalSourceUsed === "rofex"
                    ? "ROFEX"
                    : marketImpliedMeta.devalSourceUsed === "dl"
                      ? "DL"
                      : "REM"}
                </span>
              ) : (
                <span className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-muted)] px-2 py-0.5 text-[0.6875rem] font-medium text-[var(--ink-secondary)]">
                  {rem.referenceLabel}
                </span>
              )}
              {remStaleness && (
                <RemCutBadge surveyDate={remStaleness.surveyDate} ageDays={remStaleness.ageDays} monthsFilledWithLongTerm={remStaleness.monthsFilledWithLongTerm} />
              )}
            </div>

            {/* Resumen compacto visible incluso colapsado */}
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ink-muted)]">
              <span>
                {activeMode === "market_curve" ? (
                  <>
                    Desc.{" "}
                    <strong className="font-mono font-semibold text-[var(--ink-primary)]">
                      LECAPs + TAMAR
                    </strong>
                  </>
                ) : activeMode === "fisher_real" ? (
                  <>
                    Nominal 12m{" "}
                    <strong className="font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                      {formatPct(impliedFisher12mTea, 1)} TEA
                    </strong>
                  </>
                ) : (
                  <>
                    Desc. ARS{" "}
                    <strong className="font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                      {formatPct(globalScenario.discountRateTNA, 1)} TNA
                    </strong>{" "}
                    <span className="font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                      ({formatPct(discountTEA, 1)} TEA)
                    </span>
                  </>
                )}
              </span>
              <span className="text-[var(--ink-muted)]">|</span>
              <span>
                IPC 12m{" "}
                <strong className="font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                  {formatPct(inf12m, 1)}
                </strong>
              </span>
              <span className="text-[var(--ink-muted)]">|</span>
              <span>
                TAMAR prom.{" "}
                <strong className="font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                  {formatPct(avgTamar, 1)}
                </strong>
              </span>
              <span className="text-[var(--ink-muted)]">|</span>
              <span>
                Deval 12m{" "}
                <strong className="font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                  {formatPct(deval12m, 1)}
                </strong>
              </span>
              {globalScenario.mepBrechaTarget12mPct !== undefined && (
                <>
                  <span className="text-[var(--ink-muted)]">|</span>
                  <span>
                    Brecha 12m{" "}
                    <strong className="font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                      {formatPct(globalScenario.mepBrechaTarget12mPct, 1)}
                    </strong>
                  </span>
                </>
              )}
            </div>
          </div>
        </button>

        <div className="flex items-center gap-2">
          <button
            id="btn-restore-rem"
            type="button"
            onClick={onRestoreRem}
            disabled={!isModified}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
              isModified
                ? "border-[var(--border-strong)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                : "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)] cursor-not-allowed"
            }`}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {activeMode === "market_curve" ? "Restaurar Mercado" : "Restaurar REM"}
          </button>

          <button
            type="button"
            onClick={() => setIsOpen((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] cursor-pointer"
          >
            {isOpen ? (
              <>
                Ocultar
                <ChevronUp className="h-3.5 w-3.5" />
              </>
            ) : (
              <>
                Editar curvas
                <ChevronDown className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        </div>
      </div>

      {/* Cuerpo expandible */}
      {isOpen && (
        <div className="border-t border-[var(--border-hairline)] px-4 py-4 sm:px-5 space-y-4">
          {/* Presets de mesa + Compartir / Exportar / Importar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                Presets de Mesa:
              </span>
              {SCENARIO_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  id={`preset-${preset.id}`}
                  type="button"
                  title={preset.shortDescription}
                  onClick={() => {
                    onUpdateGlobal(
                      applyScenarioPreset(preset.id, remForPresets, liveFx)
                    );
                    setShareFeedback({
                      tone: "ok",
                      text: `Preset "${preset.label}" aplicado.`,
                    });
                  }}
                  className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1 text-[0.6875rem] font-semibold text-[var(--ink-secondary)] transition-colors hover:border-[var(--brand-accent)]/40 hover:bg-[var(--surface-hover)] hover:text-[var(--brand-accent)] cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                id="btn-share-scenario-url"
                type="button"
                onClick={() => void handleShareUrl()}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1 text-[0.6875rem] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                {copiedUrl ? (
                  <>
                    <Check className="h-3 w-3 text-[var(--signal-pos)]" />
                    Copiado
                  </>
                ) : (
                  <>
                    <Share2 className="h-3 w-3" />
                    Compartir URL
                  </>
                )}
              </button>
              <button
                id="btn-export-scenario-json"
                type="button"
                onClick={handleExportJson}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1 text-[0.6875rem] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                <Download className="h-3 w-3" />
                Exportar JSON
              </button>
              <button
                id="btn-import-scenario-json"
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1 text-[0.6875rem] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                <Upload className="h-3 w-3" />
                Importar JSON
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => void handleImportFile(e)}
              />
            </div>
          </div>

          {shareFeedback && (
            <div
              className={`rounded-md px-3 py-1.5 text-xs ${
                shareFeedback.tone === "ok"
                  ? "bg-[var(--signal-pos-soft)] text-[var(--signal-pos)] border border-[var(--border-strong)]"
                  : "bg-[var(--signal-neg-soft)] text-[var(--signal-neg)] border border-[var(--border-strong)]"
              }`}
            >
              {shareFeedback.text}
            </div>
          )}

          {/* Selector de Estructura de Descuento */}
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                Estructura Temporal de Tasas de Descuento
              </div>
              <div
                className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-0.5 text-[0.6875rem]"
                role="group"
                aria-label="Modo de curva de descuento"
              >
                {(
                  [
                    { key: "market_curve" as const, label: "Curva de Mercado" },
                    { key: "flat" as const, label: "Tasa Flat" },
                    { key: "fisher_real" as const, label: "Real Fisher" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.key}
                    id={`discount-mode-${m.key}`}
                    type="button"
                    onClick={() => {
                      if (onSwitchDiscountMode) {
                        onSwitchDiscountMode(m.key);
                      } else {
                        onUpdateGlobal({
                          ...globalScenario,
                          discountCurveMode: m.key,
                        });
                      }
                    }}
                    className={`rounded px-2.5 py-1 font-semibold transition-colors cursor-pointer ${
                      activeMode === m.key
                        ? SEGMENT_ON
                        : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-muted)]">
              <span>
                {activeMode === "flat" &&
                  "Descuenta todos los flujos ARS y USD con una tasa única editable sobre sendero REM."}
                {activeMode === "market_curve" &&
                  "Deriva IPC (CER vs Fija), TAMAR (bonos TAMAR) y Devaluación para los 12 meses + largo plazo; descuenta con esa misma calibración: tasa fija y TAMAR con la curva nominal, CER y dólar linked contra su propia curva."}
                {activeMode === "fisher_real" &&
                  "Valor Absoluto: construye r_nom(t) desde tu IPC mensual y una tasa real objetivo (Ecuación de Fisher)."}
              </span>
              {discountCurveSummary && (
                <span className="rounded bg-[var(--surface-panel)] px-2 py-0.5 font-mono text-[0.625rem] font-semibold text-[var(--ink-secondary)] ring-1 ring-[var(--border-hairline)]">
                  {discountCurveSummary.summaryLabel}
                </span>
              )}
            </div>

            {activeMode === "market_curve" && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2">
                <div className="flex flex-wrap items-center gap-1.5 text-[0.6875rem]">
                  <span className="font-semibold text-[var(--ink-secondary)]">
                    Deval. implícita:
                  </span>
                  <div
                    className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-0.5"
                    role="group"
                    aria-label="Fuente de devaluación implícita"
                  >
                    {(
                      [
                        { key: "dl" as const, label: "Bonos DL" },
                        { key: "rofex" as const, label: "Futuros ROFEX" },
                      ] as const
                    ).map((src) => (
                      <button
                        key={src.key}
                        id={`market-deval-${src.key}`}
                        type="button"
                        onClick={() => {
                          if (onSwitchMarketDevalSource) {
                            onSwitchMarketDevalSource(src.key);
                          } else {
                            onUpdateGlobal({
                              ...globalScenario,
                              marketDevalSource: src.key,
                            });
                          }
                        }}
                        className={`rounded px-2 py-0.5 font-semibold transition-colors cursor-pointer ${
                          activeDevalSource === src.key
                            ? SEGMENT_ON
                            : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                        }`}
                      >
                        {src.label}
                      </button>
                    ))}
                  </div>
                </div>

                {marketImpliedMeta && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[0.625rem] font-mono">
                    <span className="rounded border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[var(--ink-primary)]">
                      IPC:{" "}
                      {marketImpliedMeta.inflationSourceUsed === "cer_vs_fixed"
                        ? `${marketImpliedMeta.cerCount} CER vs ${marketImpliedMeta.fixedCount} Fija`
                        : "REM fallback"}
                    </span>
                    <span className="rounded border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[var(--brand-accent)]">
                      TAMAR:{" "}
                      {marketImpliedMeta.tamarSourceUsed === "tamar_bonds"
                        ? `${marketImpliedMeta.tamarCount} bonos TAMAR`
                        : marketImpliedMeta.tamarSourceUsed === "fixed_proxy"
                          ? "Proxy Fija"
                          : "REM fallback"}
                    </span>
                    <span className="rounded border border-[var(--border-strong)] bg-[var(--signal-warn-soft)] px-1.5 py-0.5 text-[var(--signal-warn)]">
                      Deval:{" "}
                      {marketImpliedMeta.devalSourceUsed === "dl"
                        ? `${marketImpliedMeta.dlCount} bonos DL`
                        : marketImpliedMeta.devalSourceUsed === "rofex"
                          ? `${marketImpliedMeta.rofexCount} futuros DLR`
                          : "REM fallback"}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Parámetros generales */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
            {activeMode === "flat" && (
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
                <div className="flex items-center justify-between gap-1">
                  <label
                    htmlFor="global-discount-tna"
                    className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                  >
                    Desc. ARS (TNA)
                  </label>
                  <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                    REM {formatNumberAR(rem.defaultDiscountRateTNA, 1)}%
                  </span>
                </div>
                <div className="mt-1.5">
                  <NumericInput
                    id="global-discount-tna"
                    value={globalScenario.discountRateTNA}
                    onChange={(val) => {
                      if (val !== undefined) {
                        onUpdateGlobal({ ...globalScenario, discountRateTNA: val });
                      }
                    }}
                    min={0}
                    max={300}
                    suffix="%"
                    highlighted={
                      Math.abs(
                        globalScenario.discountRateTNA - rem.defaultDiscountRateTNA
                      ) > EPS
                    }
                    className="px-2.5 py-1.5 text-sm font-semibold"
                  />
                </div>
                <p className="mt-1 font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                  TEA: {formatPct(discountTEA)}
                </p>
              </div>
            )}

            {activeMode === "market_curve" && (
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
                <div className="flex items-center justify-between gap-1">
                  <label
                    htmlFor="global-long-end-spread-bps"
                    className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]"
                  >
                    Prima empalme largo (pb)
                  </label>
                  <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                    {discountCurveSummary?.marketLongEndSpreadBps != null ? "mercado" : "def."}{" "}
                    {formatNumberAR(marketLongEndSpread, 0)} pb
                  </span>
                </div>
                <div className="mt-1.5 flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Bajar 25 pb"
                    onClick={() => updateLongEndSpread(longEndSpread - LONG_END_SPREAD_STEP_BPS)}
                    className="cursor-pointer rounded-md border border-[var(--border-hairline)] px-2 py-1.5 font-mono text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-panel)]"
                  >
                    −
                  </button>
                  <NumericInput
                    id="global-long-end-spread-bps"
                    value={longEndSpread}
                    decimals={0}
                    onChange={(val) => {
                      if (val !== undefined) updateLongEndSpread(val);
                    }}
                    min={SCENARIO_LIMITS.longEndSpreadBps[0] + longEndSpreadOffset}
                    max={SCENARIO_LIMITS.longEndSpreadBps[1] + longEndSpreadOffset}
                    highlighted={Math.abs(longEndSpread - marketLongEndSpread) > EPS}
                    className="px-2.5 py-1.5 text-sm font-semibold"
                  />
                  <button
                    type="button"
                    aria-label="Subir 25 pb"
                    onClick={() => updateLongEndSpread(longEndSpread + LONG_END_SPREAD_STEP_BPS)}
                    className="cursor-pointer rounded-md border border-[var(--border-hairline)] px-2 py-1.5 font-mono text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-panel)]"
                  >
                    +
                  </button>
                </div>
                <p className="mt-1 text-[0.625rem] text-[var(--ink-muted)]">
                  TAMAR fwd + prima desde{" "}
                  {discountCurveSummary?.lastLiquidMarketTicker ?? "el último nodo líquido"}
                  {discountCurveSummary?.extrapolationStartDays
                    ? ` (${formatNumberAR(discountCurveSummary.extrapolationStartDays, 0)} d)`
                    : ""}
                  {farSpread !== null && farFrom !== null
                    ? `; ${formatNumberAR(farSpread, 0)} pb desde el ${formatDateAR(farFrom)}`
                    : ""}
                  {discountCurveSummary?.longEndAnchorTickers?.length
                    ? `. Calibrada con ${discountCurveSummary.longEndAnchorTickers.join(", ")}: definen este tramo, así que casi no muestran upside propio.`
                    : ""}
                </p>
              </div>
            )}

            {activeMode === "fisher_real" && (
              <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-3">
                <div className="flex items-center justify-between gap-1">
                  <label
                    htmlFor="global-target-real-rate"
                    className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]"
                  >
                    Tasa Real Obj.
                  </label>
                  <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                    {DEFAULT_TARGET_REAL_RATE_PCT.toFixed(1)}%
                  </span>
                </div>
                <div className="mt-1.5">
                  <NumericInput
                    id="global-target-real-rate"
                    value={targetRealRate}
                    decimals={2}
                    onChange={(val) => {
                      if (val !== undefined) {
                        onUpdateGlobal({
                          ...globalScenario,
                          targetRealRatePct: val,
                        });
                      }
                    }}
                    min={-10}
                    max={40}
                    suffix="%"
                    highlighted={
                      Math.abs(targetRealRate - DEFAULT_TARGET_REAL_RATE_PCT) > EPS
                    }
                    className="px-2.5 py-1.5 text-sm font-semibold"
                  />
                </div>
                <p className="mt-1 font-mono text-[0.625rem] text-[var(--ink-primary)]">
                  12m: {formatPct(impliedFisher12mTea, 1)} TEA
                </p>
              </div>
            )}

            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
              <div className="flex items-center justify-between gap-1">
                <label
                  htmlFor="global-discount-usd"
                  className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                >
                  Desc. USD (TEA)
                </label>
                <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                  REM {formatNumberAR(rem.defaultDiscountRateUSD, 1)}%
                </span>
              </div>
              <div className="mt-1.5">
                <NumericInput
                  id="global-discount-usd"
                  value={globalScenario.discountRateUSD}
                  onChange={(val) => {
                    if (val !== undefined) {
                      onUpdateGlobal({ ...globalScenario, discountRateUSD: val });
                    }
                  }}
                  min={0}
                  max={100}
                  suffix="%"
                  highlighted={
                    Math.abs(
                      globalScenario.discountRateUSD - rem.defaultDiscountRateUSD
                    ) > EPS
                  }
                  className="px-2.5 py-1.5 text-sm font-semibold"
                />
              </div>
              <p className="mt-1 text-[0.625rem] text-[var(--ink-muted)]">
                {activeMode === "market_curve"
                  ? "Fallback USD si falta data"
                  : "Bonos Hard Dollar"}
              </p>
            </div>

            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
              <div className="flex items-center justify-between gap-1">
                <label
                  htmlFor="global-cer-current"
                  className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]"
                >
                  CER Vigente
                </label>
                <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                  {formatNumberAR(rem.cerCurrent, 2)}
                </span>
              </div>
              {cerAnchoredUntil ? (
                <>
                  <div
                    id="global-cer-current"
                    title={CER_ANCHORED_HELP}
                    aria-readonly="true"
                    className="mt-1.5 flex items-center justify-between rounded-md border border-[var(--border-hairline)] px-2.5 py-1.5 font-mono text-sm font-semibold tabular-nums text-[var(--ink-secondary)]"
                  >
                    {formatNumberAR(rem.cerCurrent, 2)}
                    <span className="rounded border border-[var(--border-strong)] px-1 font-sans text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                      BCRA
                    </span>
                  </div>
                  <p className="mt-1 text-[0.625rem] text-[var(--ink-muted)]" title={CER_ANCHORED_HELP}>
                    Anclado a la serie BCRA hasta {formatDateAR(cerAnchoredUntil)}: se proyecta desde
                    ahí con tu inflación (escalón 16→15).
                  </p>
                  {Math.abs(globalScenario.cerCurrent - rem.cerCurrent) > EPS && (
                    <button
                      type="button"
                      onClick={() => onUpdateGlobal({ ...globalScenario, cerCurrent: rem.cerCurrent })}
                      className="mt-1 cursor-pointer text-[0.625rem] font-semibold text-[var(--signal-warn)] underline-offset-2 hover:underline"
                    >
                      Hay un CER spot guardado sin efecto: quitarlo
                    </button>
                  )}
                </>
              ) : (
                <>
                  <div className="mt-1.5">
                    <NumericInput
                      id="global-cer-current"
                      value={globalScenario.cerCurrent}
                      onChange={(val) => {
                        if (val !== undefined && val > 0) {
                          onUpdateGlobal({ ...globalScenario, cerCurrent: val });
                        }
                      }}
                      min={1}
                      highlighted={
                        Math.abs(globalScenario.cerCurrent - rem.cerCurrent) > EPS
                      }
                      className="px-2.5 py-1.5 text-sm font-semibold"
                    />
                  </div>
                  <p className="mt-1 text-[0.625rem] text-[var(--ink-muted)]">
                    Sin serie BCRA: ancla de la proyección CER
                  </p>
                </>
              )}
            </div>

            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
              <div className="flex items-center justify-between gap-1">
                <label
                  htmlFor="global-fx-a3500"
                  className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                >
                  TC A3500
                </label>
                <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                  ${formatNumberAR(rem.fxA3500Current, 0)}
                </span>
              </div>
              <div className="mt-1.5">
                <NumericInput
                  id="global-fx-a3500"
                  value={globalScenario.fxA3500Current}
                  onChange={(val) => {
                    if (val !== undefined && val > 0) {
                      onUpdateGlobal({ ...globalScenario, fxA3500Current: val });
                    }
                  }}
                  min={1}
                  highlighted={
                    Math.abs(globalScenario.fxA3500Current - rem.fxA3500Current) >
                    EPS
                  }
                  className="px-2.5 py-1.5 text-sm font-semibold"
                />
              </div>
              <p className="mt-1 text-[0.625rem] text-[var(--ink-muted)]">
                DL y Dual TAMAR/DL
              </p>
            </div>

            {/* Brecha MEP 12m */}
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
              <div className="flex items-center justify-between gap-1">
                <label
                  htmlFor="global-brecha-12m"
                  className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                >
                  Brecha 12m
                </label>
                <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                  Hoy {formatPct(liveBrechaPct, 1)}
                </span>
              </div>
              <div className="mt-1.5">
                <NumericInput
                  id="global-brecha-12m"
                  value={globalScenario.mepBrechaTarget12mPct}
                  placeholder={liveBrechaPct.toFixed(1)}
                  allowEmpty
                  min={-10}
                  max={200}
                  suffix="%"
                  highlighted={globalScenario.mepBrechaTarget12mPct !== undefined}
                  onChange={(val) =>
                    onUpdateGlobal({
                      ...globalScenario,
                      mepBrechaTarget12mPct: val,
                    })
                  }
                  className="px-2.5 py-1.5 text-sm font-semibold"
                />
              </div>
              <p className="mt-1 text-[0.625rem] text-[var(--ink-muted)]">
                Carry MEP / CCL
              </p>
            </div>

            {/* Largo plazo compacto */}
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
              <div className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                Largo Plazo (&gt;12m)
              </div>
              <div className="mt-1.5 space-y-1.5">
                <div className="grid grid-cols-[1fr_4.5rem] items-center gap-2">
                  <label
                    htmlFor="global-lt-inflation"
                    className="text-[0.6875rem] text-[var(--ink-muted)]"
                  >
                    IPC %
                  </label>
                  <NumericInput
                    id="global-lt-inflation"
                    value={globalScenario.longTerm.inflationMonthlyPct}
                    onChange={(val) => {
                      if (val !== undefined) {
                        onUpdateGlobal({
                          ...globalScenario,
                          longTerm: {
                            ...globalScenario.longTerm,
                            inflationMonthlyPct: val,
                          },
                        });
                      }
                    }}
                    min={-5}
                    max={50}
                    highlighted={
                      Math.abs(
                        globalScenario.longTerm.inflationMonthlyPct -
                          rem.longTerm.inflationMonthlyPct
                      ) > EPS
                    }
                    className="px-1.5 py-1 text-right text-xs font-semibold"
                  />
                </div>
                <div className="grid grid-cols-[1fr_4.5rem] items-center gap-2">
                  <label
                    htmlFor="global-lt-tamar"
                    className="text-[0.6875rem] text-[var(--ink-muted)]"
                  >
                    TAMAR
                  </label>
                  <NumericInput
                    id="global-lt-tamar"
                    value={globalScenario.longTerm.tamarTNA}
                    onChange={(val) => {
                      if (val !== undefined) {
                        onUpdateGlobal({
                          ...globalScenario,
                          longTerm: { ...globalScenario.longTerm, tamarTNA: val },
                        });
                      }
                    }}
                    min={0}
                    max={300}
                    highlighted={
                      Math.abs(
                        globalScenario.longTerm.tamarTNA - rem.longTerm.tamarTNA
                      ) > EPS
                    }
                    className="px-1.5 py-1 text-right text-xs font-semibold"
                  />
                </div>
                <div className="grid grid-cols-[1fr_4.5rem] items-center gap-2">
                  <label
                    htmlFor="global-lt-deval"
                    className="text-[0.6875rem] text-[var(--ink-muted)]"
                  >
                    Deval %
                  </label>
                  <NumericInput
                    id="global-lt-deval"
                    value={globalScenario.longTerm.devalMonthlyPct}
                    onChange={(val) => {
                      if (val !== undefined) {
                        onUpdateGlobal({
                          ...globalScenario,
                          longTerm: {
                            ...globalScenario.longTerm,
                            devalMonthlyPct: val,
                          },
                        });
                      }
                    }}
                    min={-5}
                    max={50}
                    highlighted={
                      Math.abs(
                        globalScenario.longTerm.devalMonthlyPct -
                          rem.longTerm.devalMonthlyPct
                      ) > EPS
                    }
                    className="px-1.5 py-1 text-right text-xs font-semibold"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Atajos de shift paralelo */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3.5 py-2.5">
            <span className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Atajos de Shift Paralelo
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2 py-1 text-xs">
                <span className="mr-1 font-medium text-[var(--ink-primary)]">IPC</span>
                <button
                  id="btn-shift-inf-down"
                  type="button"
                  onClick={() => applyShift("inflationMonthlyPct", -0.5, -5, 50)}
                  className="rounded border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[0.6875rem] font-semibold text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  -0,5%
                </button>
                <button
                  id="btn-shift-inf-up"
                  type="button"
                  onClick={() => applyShift("inflationMonthlyPct", 0.5, -5, 50)}
                  className="rounded border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[0.6875rem] font-semibold text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  +0,5%
                </button>
              </div>

              <div className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2 py-1 text-xs">
                <span className="mr-1 font-medium text-[var(--brand-accent)]">TAMAR</span>
                <button
                  id="btn-shift-tamar-down"
                  type="button"
                  onClick={() => applyShift("tamarTNA", -2.0, 0, 300)}
                  className="rounded border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[0.6875rem] font-semibold text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--brand-accent)] cursor-pointer"
                >
                  -200 bps
                </button>
                <button
                  id="btn-shift-tamar-up"
                  type="button"
                  onClick={() => applyShift("tamarTNA", 2.0, 0, 300)}
                  className="rounded border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[0.6875rem] font-semibold text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--brand-accent)] cursor-pointer"
                >
                  +200 bps
                </button>
              </div>

              <div className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2 py-1 text-xs">
                <span className="mr-1 font-medium text-[var(--signal-warn)]">Deval. A3500</span>
                <button
                  id="btn-shift-deval-down"
                  type="button"
                  onClick={() => applyShift("devalMonthlyPct", -0.5, -5, 50)}
                  className="rounded border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[0.6875rem] font-semibold text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--signal-warn)] cursor-pointer"
                >
                  -0,5%
                </button>
                <button
                  id="btn-shift-deval-up"
                  type="button"
                  onClick={() => applyShift("devalMonthlyPct", 0.5, -5, 50)}
                  className="rounded border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[0.6875rem] font-semibold text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--signal-warn)] cursor-pointer"
                >
                  +0,5%
                </button>
              </div>
            </div>
          </div>

          {/* Gráfico interactivo de curva macro (Recharts) */}
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <TrendingUp className="h-3.5 w-3.5 text-[var(--brand-accent)]" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                  Curva Macro Proyectada (12 meses)
                </h3>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[0.6875rem] text-[var(--ink-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-xs border border-[var(--data-series-3)] bg-[var(--data-series-3)]/30" />
                  IPC mens. (%)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 border-t-2 border-dashed border-[var(--data-series-2)]" />
                  Deval. A3500 (%)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 bg-[var(--brand-accent)]" />
                  TAMAR (TNA %)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 border-t-2 border-dotted border-[var(--ink-muted)]" />
                  Desc. ARS {formatPct(globalScenario.discountRateTNA, 1)}
                </span>
              </div>
            </div>
            <MacroCurveChart
              monthly={globalScenario.monthly}
              discountRateTNA={globalScenario.discountRateTNA}
            />
          </div>

          {/* Grilla mensual de 12 meses */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                Sendero Mensual Proyectado (12 meses)
              </h3>
              <span className="text-[0.6875rem] text-[var(--ink-muted)]">
                Cualquier edición recalcula los {catalogCount} bonos en tiempo real y se guarda en este navegador
              </span>
            </div>

            <div className="macro-scroll overflow-x-auto rounded-lg border border-[var(--border-hairline)]">
              <table className="w-full min-w-[57.5rem] border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)]">
                    <th className="sticky left-0 z-10 w-36 border-r border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3 py-2 text-left text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                      Variable
                    </th>
                    {globalScenario.monthly.map((pt) => (
                      <th
                        key={pt.month}
                        className="px-1.5 py-2 text-center font-mono text-[0.6875rem] font-semibold text-[var(--ink-secondary)]"
                      >
                        {formatMonthLabel(pt.month)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] bg-[var(--surface-panel)]">
                  <tr>
                    <td className="sticky left-0 z-10 border-r border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2.5 font-medium text-[var(--ink-secondary)]">
                      Inflación mens. (%)
                    </td>
                    {globalScenario.monthly.map((pt) => {
                      const remPt = remMonthlyMap.get(pt.month);
                      const rawPt = rawRemMonthlyMap.get(pt.month);
                      const isDiff =
                        remPt !== undefined &&
                        Math.abs(pt.inflationMonthlyPct - remPt.inflationMonthlyPct) >
                          EPS;
                      return (
                        <td key={pt.month} className="px-1 py-2">
                          <NumericInput
                            id={`global-inf-${pt.month}`}
                            value={pt.inflationMonthlyPct}
                            onChange={(val) =>
                              updateMonthField(pt.month, "inflationMonthlyPct", val)
                            }
                            min={-5}
                            max={50}
                            highlighted={isDiff}
                            ariaLabel={`Inflación ${formatMonthLabel(pt.month)}`}
                            title={
                              activeMode === "market_curve" && remPt
                                ? `Mercado implícito: ${remPt.inflationMonthlyPct.toFixed(2)}%${rawPt ? ` (REM: ${rawPt.inflationMonthlyPct.toFixed(1)}%)` : ""}`
                                : remPt
                                  ? `REM base: ${remPt.inflationMonthlyPct.toFixed(1)}%`
                                  : undefined
                            }
                            className="px-1.5 py-1 text-center text-xs"
                          />
                        </td>
                      );
                    })}
                  </tr>

                  <tr>
                    <td className="sticky left-0 z-10 border-r border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2.5 font-medium text-[var(--ink-secondary)]">
                      TAMAR (TNA %)
                    </td>
                    {globalScenario.monthly.map((pt) => {
                      const remPt = remMonthlyMap.get(pt.month);
                      const rawPt = rawRemMonthlyMap.get(pt.month);
                      const isDiff =
                        remPt !== undefined &&
                        Math.abs(pt.tamarTNA - remPt.tamarTNA) > EPS;
                      return (
                        <td key={pt.month} className="px-1 py-2">
                          <NumericInput
                            id={`global-tamar-${pt.month}`}
                            value={pt.tamarTNA}
                            onChange={(val) =>
                              updateMonthField(pt.month, "tamarTNA", val)
                            }
                            min={0}
                            max={300}
                            highlighted={isDiff}
                            ariaLabel={`TAMAR ${formatMonthLabel(pt.month)}`}
                            title={
                              activeMode === "market_curve" && remPt
                                ? `Mercado implícito: ${remPt.tamarTNA.toFixed(1)}% TNA${rawPt ? ` (REM: ${rawPt.tamarTNA.toFixed(1)}%)` : ""}`
                                : remPt
                                  ? `REM base: ${remPt.tamarTNA.toFixed(2)}% TNA`
                                  : undefined
                            }
                            className="px-1.5 py-1 text-center text-xs"
                          />
                        </td>
                      );
                    })}
                  </tr>

                  <tr>
                    <td className="sticky left-0 z-10 border-r border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2.5 font-medium text-[var(--ink-secondary)]">
                      Deval. A3500 (%)
                    </td>
                    {globalScenario.monthly.map((pt) => {
                      const remPt = remMonthlyMap.get(pt.month);
                      const rawPt = rawRemMonthlyMap.get(pt.month);
                      const isDiff =
                        remPt !== undefined &&
                        Math.abs(pt.devalMonthlyPct - remPt.devalMonthlyPct) > EPS;
                      return (
                        <td key={pt.month} className="px-1 py-2">
                          <NumericInput
                            id={`global-deval-${pt.month}`}
                            value={pt.devalMonthlyPct}
                            onChange={(val) =>
                              updateMonthField(pt.month, "devalMonthlyPct", val)
                            }
                            min={-5}
                            max={50}
                            highlighted={isDiff}
                            ariaLabel={`Devaluación A3500 ${formatMonthLabel(pt.month)}`}
                            title={
                              activeMode === "market_curve" && remPt
                                ? `Mercado implícito (${activeDevalSource === "rofex" ? "ROFEX" : "DL"}): ${remPt.devalMonthlyPct.toFixed(2)}%${rawPt ? ` (REM: ${rawPt.devalMonthlyPct.toFixed(1)}%)` : ""}`
                                : remPt
                                  ? `REM base: ${remPt.devalMonthlyPct.toFixed(1)}%`
                                  : undefined
                            }
                            className="px-1.5 py-1 text-center text-xs"
                          />
                        </td>
                      );
                    })}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/** Memoizado: no se re-renderiza cuando cambian partes de la app que no le llegan por props. */
export const GlobalScenarioPanel = memo(GlobalScenarioPanelImpl);
