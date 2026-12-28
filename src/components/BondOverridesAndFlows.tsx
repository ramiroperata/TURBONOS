"use client";

import { useMemo, useState } from "react";
import { addMonths, format, parseISO } from "date-fns";
import {
  CalendarClock,
  CheckCircle2,
  Info,
  Layers,
  RotateCcw,
  Scale,
  ShieldCheck,
} from "lucide-react";
import type {
  BondValuation,
  DualOptionVolConfig,
  ProjectedCashFlow,
  ScenarioAssumptions,
  TickerOverride,
} from "@/types/turbonos";
import { pruneTickerOverride, tnaToTea } from "@/engine/dcfEngine";
import {
  DEFAULT_DUAL_VOL_CONFIG,
  computeEmbeddedPutAnalysis,
  priceDualOptionMargrabe,
} from "@/engine/optionsEngine";
import { atPutHorizon } from "@/engine/putHorizon";
import {
  formatDateAR,
  formatMoney,
  formatMonthLabel,
  formatNumberAR,
  formatPct,
} from "@/lib/format";
import { NumericInput } from "./NumericInput";

/** Auditoría CER del flujo: fecha de referencia (pago − lag hábil), índice y origen. */
function CerFlowAudit({ flow }: { flow: ProjectedCashFlow }) {
  if (!flow.cerRefDate || flow.cerValue === undefined) return null;
  const published = flow.cerSource === "BCRA_PUBLISHED";
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.625rem] text-[var(--ink-muted)]">
      <span title="Fecha de referencia del CER: pago menos 10 días hábiles">
        Ref. CER {formatDateAR(flow.cerRefDate)}
      </span>
      <span className="tabular-nums text-[var(--ink-secondary)]">
        {formatNumberAR(flow.cerValue, 4)}
      </span>
      <span
        title={
          published
            ? "Dato publicado por el BCRA (serie diaria)"
            : "Proyección oficial: escalón 16→15 con la inflación del mes anterior del escenario"
        }
        className={`rounded border px-1 py-px font-sans font-semibold ${
          published
            ? "border-[var(--border-strong)] text-[var(--ink-secondary)]"
            : "border-[var(--border-hairline)] text-[var(--ink-muted)]"
        }`}
      >
        {published ? "BCRA" : "Proy. 16→15"}
      </span>
    </div>
  );
}
import { BondFlowsChart } from "./Charts";
import { ModelTransparencyStrip } from "./ModelTransparencyStrip";

interface BondOverridesAndFlowsProps {
  valuation: BondValuation;
  globalScenario: ScenarioAssumptions;
  tickerOverride: TickerOverride | undefined;
  onUpdateOverride: (ticker: string, nextOverride: TickerOverride | undefined) => void;
  onClearOverride?: (ticker: string) => void;
  showClearButton?: boolean;
}

export function BondOverridesAndFlows({
  valuation,
  globalScenario,
  tickerOverride,
  onUpdateOverride,
  onClearOverride,
  showClearButton = false,
}: BondOverridesAndFlowsProps) {
  const [volConfig, setVolConfig] = useState<DualOptionVolConfig>(
    DEFAULT_DUAL_VOL_CONFIG
  );

  const { bond, displayCurrency } = valuation;
  const isCustom = valuation.source === "Custom";
  const isUsdBond = bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";
  const usesCer = bond.type === "CER" || bond.type === "DUAL_CER_TAMAR";
  const usesTamar =
    bond.type === "TAMAR" ||
    bond.type === "DUAL_CER_TAMAR" ||
    bond.type === "DUAL_TAMAR_DL";
  const usesFx = bond.type === "DOLLAR_LINKED" || bond.type === "DUAL_TAMAR_DL";

  const dualOption = useMemo(
    () => priceDualOptionMargrabe(valuation, volConfig),
    [valuation, volConfig]
  );
  const horizonView = atPutHorizon(valuation);
  const effectiveMd = horizonView.putHorizon ? horizonView.modifiedDuration : null;
  const embeddedPut = useMemo(
    () => computeEmbeddedPutAnalysis(valuation),
    [valuation]
  );

  const currentOverride: TickerOverride = tickerOverride ?? {};
  // Con curva de mercado la tasa que hereda el bono es la de su plazo, no la plana del escenario.
  const usesMarketCurve =
    valuation.discountCurveModeUsed !== undefined && valuation.discountCurveModeUsed !== "flat";
  const inheritedLabel = usesMarketCurve ? "Curva" : "Global";
  const inheritedDiscountUSD = usesMarketCurve ? valuation.effectiveDiscountRateTEA : globalScenario.discountRateUSD;
  const inheritedDiscountTNA = usesMarketCurve ? valuation.effectiveDiscountRateTNA : globalScenario.discountRateTNA;
  const globalMonthMap = new Map(globalScenario.monthly.map((m) => [m.month, m]));
  const editableMonths = valuation.relevantMonths.filter((m) =>
    globalMonthMap.has(m)
  );
  const usesLongTerm = valuation.relevantMonths.some(
    (m) => !globalMonthMap.has(m)
  );
  const lastMonthlyKey =
    globalScenario.monthly[globalScenario.monthly.length - 1]?.month;
  const longTermStartLabel = lastMonthlyKey
    ? formatMonthLabel(
        format(addMonths(parseISO(`${lastMonthlyKey}-01T12:00:00`), 1), "yyyy-MM")
      )
    : "LP";

  const patchOverride = (updater: (draft: TickerOverride) => TickerOverride) => {
    const updated = updater({
      ...currentOverride,
      monthlyOverrides: currentOverride.monthlyOverrides
        ? { ...currentOverride.monthlyOverrides }
        : undefined,
      longTerm: currentOverride.longTerm
        ? { ...currentOverride.longTerm }
        : undefined,
    });
    onUpdateOverride(bond.ticker, pruneTickerOverride(updated));
  };

  const setMonthlyOverrideField = (
    month: string,
    field: "inflationMonthlyPct" | "tamarTNA" | "devalMonthlyPct",
    val: number | undefined
  ) => {
    patchOverride((draft) => {
      const nextMonthly = { ...(draft.monthlyOverrides ?? {}) };
      const existing = { ...(nextMonthly[month] ?? {}) };
      if (val === undefined) {
        delete existing[field];
      } else {
        existing[field] = val;
      }
      if (Object.keys(existing).length === 0) {
        delete nextMonthly[month];
      } else {
        nextMonthly[month] = existing;
      }
      return { ...draft, monthlyOverrides: nextMonthly };
    });
  };

  return (
    <div className="space-y-5">
      {valuation.dualPayoff && (
        <div
          id="drawer-dual-payoff"
          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              <Scale className="h-3.5 w-3.5 text-[var(--brand-accent)]" />
              Payoff Dual · Mejor de 2 Opciones (max)
            </h3>
            <span className="rounded-md bg-[var(--surface-panel)] px-2 py-0.5 font-mono text-[0.6875rem] font-semibold tabular-nums text-[var(--ink-secondary)] ring-1 ring-[var(--border-hairline)]">
              Gana{" "}
              <strong className="text-[var(--brand-accent)]">
                {valuation.dualPayoff.winnerShortLabel}
              </strong>{" "}
              · +{formatPct(valuation.dualPayoff.advantagePct, 2)} (+
              {formatMoney(valuation.dualPayoff.advantagePV, displayCurrency)} VP)
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {(
              [
                { key: "A" as const, leg: valuation.dualPayoff.legA },
                { key: "B" as const, leg: valuation.dualPayoff.legB },
              ] as const
            ).map(({ key, leg }) => {
              const isWinner = valuation.dualPayoff?.winner === key;
              const winnerTone =
                leg.shortLabel === "CER"
                  ? "border-[var(--border-strong)] bg-[var(--surface-subtle)]"
                  : leg.shortLabel === "DL A3500"
                    ? "border-[var(--border-strong)] bg-[var(--signal-warn-soft)]"
                    : "border-[var(--border-strong)] bg-[var(--surface-subtle)]";
              const badgeTone =
                leg.shortLabel === "CER"
                  ? "bg-[var(--data-series-3)] text-[var(--signal-ink-on)]"
                  : leg.shortLabel === "DL A3500"
                    ? "bg-[var(--signal-warn)] text-[var(--signal-ink-on)]"
                    : "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]";

              return (
                <div
                  key={key}
                  id={`dual-leg-${key.toLowerCase()}`}
                  className={`rounded-lg border p-3 transition-colors ${
                    isWinner
                      ? winnerTone
                      : "border-[var(--border-hairline)] bg-[var(--surface-panel)] opacity-85"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--ink-primary)]">
                      {leg.title}
                    </span>
                    {isWinner ? (
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[0.625rem] font-bold ${badgeTone}`}
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        PAGA ESTA
                      </span>
                    ) : (
                      <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[0.625rem] font-medium text-[var(--ink-muted)]">
                        Respaldo
                      </span>
                    )}
                  </div>

                  <div className="mt-2 flex items-baseline justify-between gap-2">
                    <div>
                      <div className="text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                        Flujo al vto.
                      </div>
                      <div className="font-mono text-sm font-bold tabular-nums text-[var(--ink-primary)]">
                        {formatMoney(leg.nominalAmount, displayCurrency)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                        VP (T+1)
                      </div>
                      <div className="font-mono text-sm font-semibold tabular-nums text-[var(--ink-primary)]">
                        {formatMoney(leg.presentValue, displayCurrency)}
                      </div>
                    </div>
                  </div>

                  <p className="mt-2 border-t border-[var(--border-hairline)] pt-1.5 font-mono text-[0.625rem] leading-relaxed text-[var(--ink-secondary)]">
                    {leg.detail}
                  </p>
                </div>
              );
            })}
          </div>

          {dualOption && (
            <div
              id="dual-margrabe-panel"
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-panel)] p-3 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--brand-accent)]">
                  Opcionalidad Real (Margrabe · Valor Tiempo)
                </span>
                <button
                  type="button"
                  onClick={() => setVolConfig(DEFAULT_DUAL_VOL_CONFIG)}
                  className="text-[0.625rem] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline cursor-pointer"
                >
                  Restaurar vol.
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 font-mono tabular-nums">
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-1.5">
                  <div className="font-sans text-[0.625rem] text-[var(--ink-muted)]">
                    Valor Intrínseco
                  </div>
                  <div className="text-xs font-bold text-[var(--ink-primary)]">
                    {formatMoney(dualOption.intrinsicPV, displayCurrency)}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--border-strong)] bg-[var(--signal-pos-soft)] px-2.5 py-1.5">
                  <div className="font-sans text-[0.625rem] text-[var(--signal-pos)]">
                    Valor Tiempo (Opción)
                  </div>
                  <div className="text-xs font-bold text-[var(--signal-pos)]">
                    +{formatMoney(dualOption.timeValuePV, displayCurrency)} (
                    {formatPct(dualOption.timeValuePctOfIntrinsic, 1)})
                  </div>
                </div>
                <div className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2.5 py-1.5">
                  <div className="font-sans text-[0.625rem] text-[var(--brand-accent)]">
                    VP Total c/ Opción
                  </div>
                  <div className="text-xs font-bold text-[var(--brand-accent)]">
                    {formatMoney(dualOption.totalOptionPV, displayCurrency)}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-1.5">
                  <div className="font-sans text-[0.625rem] text-[var(--ink-muted)]">
                    Δ {dualOption.legALabel} / Δ {dualOption.legBLabel}
                  </div>
                  <div className="text-xs font-bold text-[var(--ink-primary)]">
                    {formatNumberAR(dualOption.deltaLegA, 2)} /{" "}
                    {formatNumberAR(dualOption.deltaLegB, 2)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 pt-1 text-[0.625rem]">
                <div>
                  <label className="block text-[var(--ink-muted)] mb-0.5">
                    σ {bond.type === "DUAL_CER_TAMAR" ? "CER" : "DL"} (%)
                  </label>
                  <NumericInput
                    value={
                      bond.type === "DUAL_CER_TAMAR"
                        ? volConfig.volCerPct
                        : volConfig.volDlPct
                    }
                    min={0}
                    max={100}
                    decimals={1}
                    suffix="%"
                    onChange={(val) => {
                      if (val === undefined) return;
                      setVolConfig((prev) =>
                        bond.type === "DUAL_CER_TAMAR"
                          ? { ...prev, volCerPct: val }
                          : { ...prev, volDlPct: val }
                      );
                    }}
                    className="px-2 py-1 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[var(--ink-muted)] mb-0.5">
                    σ TAMAR (%)
                  </label>
                  <NumericInput
                    value={volConfig.volTamarPct}
                    min={0}
                    max={100}
                    decimals={1}
                    suffix="%"
                    onChange={(val) => {
                      if (val !== undefined) {
                        setVolConfig((prev) => ({ ...prev, volTamarPct: val }));
                      }
                    }}
                    className="px-2 py-1 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[var(--ink-muted)] mb-0.5">
                    ρ Correlación
                  </label>
                  <NumericInput
                    value={
                      bond.type === "DUAL_CER_TAMAR"
                        ? volConfig.corrCerTamar
                        : volConfig.corrDlTamar
                    }
                    min={-0.95}
                    max={0.95}
                    decimals={2}
                    onChange={(val) => {
                      if (val === undefined) return;
                      setVolConfig((prev) =>
                        bond.type === "DUAL_CER_TAMAR"
                          ? { ...prev, corrCerTamar: val }
                          : { ...prev, corrDlTamar: val }
                      );
                    }}
                    className="px-2 py-1 text-xs"
                  />
                </div>
              </div>
              <p className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                Vol. spread σ = {formatPct(dualOption.spreadVolPct, 1)} · Prob. {dualOption.legALabel} gane ={" "}
                {formatPct(dualOption.probLegAWins * 100, 1)} · T ={" "}
                {formatNumberAR(dualOption.yearsToMaturity, 2)}a
              </p>
              {dualOption.transparency && <ModelTransparencyStrip transparency={dualOption.transparency} />}
            </div>
          )}
        </div>
      )}

      {embeddedPut && (
        <div
          id="embedded-put-panel"
          className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-4 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              <ShieldCheck className="h-4 w-4 text-[var(--ink-primary)]" />
              Opción PUT Embebida · {formatDateAR(embeddedPut.putPaymentDate)} (Strike{" "}
              {embeddedPut.strikePrice})
            </h3>
            <span
              className={`rounded px-2 py-0.5 font-mono text-[0.625rem] font-bold ${
                embeddedPut.isPutInTheMoney
                  ? "bg-[var(--data-series-3)] text-[var(--signal-ink-on)]"
                  : "bg-[var(--surface-panel)] text-[var(--ink-secondary)] ring-1 ring-[var(--border-hairline)]"
              }`}
            >
              {embeddedPut.isPutInTheMoney
                ? "EJERCER PUT (forward < strike)"
                : "MANTENER (forward ≥ strike)"}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5 font-mono tabular-nums">
            <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2.5 py-1.5">
              <div className="font-sans text-[0.625rem] text-[var(--ink-muted)]">YTM (al Vto.)</div>
              <div className="text-xs font-bold text-[var(--ink-primary)]">
                {formatPct(embeddedPut.ytmPct, 2)}
              </div>
              <div className="text-[0.625rem] text-[var(--ink-muted)]">
                MD {formatNumberAR(embeddedPut.mdToMaturity, 2)}a
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2.5 py-1.5">
              <div className="font-sans text-[0.625rem] text-[var(--ink-primary)]">YTP (al PUT)</div>
              <div className="text-xs font-bold text-[var(--ink-primary)]">
                {formatPct(embeddedPut.ytpPct, 2)}
              </div>
              <div className="text-[0.625rem] text-[var(--ink-muted)]">
                MD {formatNumberAR(embeddedPut.mdToPut, 2)}a
                {effectiveMd !== null && (
                  <span title="Duration efectiva: cuánto cambia el valor, con la opción, si se mueve la curva. Es la que usa Cartera.">
                    {" "}· efectiva {formatNumberAR(effectiveMd, 2)}a
                  </span>
                )}
              </div>
            </div>
            <div
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1.5 sm:col-span-2"
              title="El PUT es del tenedor: comprando hoy puede asegurarse el mayor de YTM e YTP"
            >
              <div className="font-sans text-[0.625rem] text-[var(--ink-muted)]">TIR asegurable (máx. YTM/YTP)</div>
              <div className="text-xs font-bold text-[var(--signal-pos)]">
                {formatPct(embeddedPut.ytbPct, 2)}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1.5">
              <div
                className="font-sans text-[0.625rem] text-[var(--ink-muted)]"
                title="Intrínseco forward + valor temporal (Black, vol. de tasa supuesta). Ya incluido en el VP."
              >
                Valor opción (en VP)
              </div>
              <div className="text-xs font-bold text-[var(--ink-primary)]">
                +{formatMoney(embeddedPut.putFloorValuePV, displayCurrency)}
              </div>
              <div className="text-[0.625rem] text-[var(--ink-muted)]">
                {embeddedPut.daysToPut}d
              </div>
            </div>
          </div>

          {embeddedPut.description && (
            <p className="text-[0.6875rem] text-[var(--ink-secondary)]">{embeddedPut.description}</p>
          )}
          {embeddedPut.transparency && <ModelTransparencyStrip transparency={embeddedPut.transparency} />}
        </div>
      )}

      {bond.notes && (
        <div className="flex items-start gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3 py-2.5 text-xs text-[var(--ink-secondary)]">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--brand-accent)]" />
          <span>{bond.notes}</span>
        </div>
      )}

      {/* Controles de Override por Ticker (Capa 3) */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              <Layers className="h-3.5 w-3.5 text-[var(--brand-accent)]" />
              Overrides Puntuales · {bond.ticker} (Capa 3)
            </h3>
            <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
              Dejá un campo vacío para heredar automáticamente del Escenario Global.
            </p>
          </div>
          {showClearButton && onClearOverride && (
            <button
              type="button"
              onClick={() => onClearOverride(bond.ticker)}
              disabled={!isCustom}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                isCustom
                  ? "border-[var(--border-strong)] bg-[var(--signal-warn-soft)] text-[var(--signal-warn)] hover:bg-[var(--surface-hover)] cursor-pointer"
                  : "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)] cursor-not-allowed"
              }`}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Limpiar override
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {isUsdBond ? (
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="override-discount-usd"
                  className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                >
                  Tasa Desc. USD (TEA)
                </label>
                <span className="font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                  {inheritedLabel} {formatNumberAR(inheritedDiscountUSD, 1)}%
                </span>
              </div>
              <div className="mt-1.5">
                <NumericInput
                  id="override-discount-usd"
                  value={currentOverride.discountRateUSD}
                  placeholder={`${formatNumberAR(inheritedDiscountUSD, 1)} (heredada)`}
                  allowEmpty
                  min={0}
                  max={100}
                  suffix="%"
                  highlighted={currentOverride.discountRateUSD !== undefined}
                  highlightTone="custom"
                  onChange={(val) =>
                    patchOverride((draft) => ({
                      ...draft,
                      discountRateUSD: val,
                    }))
                  }
                  className="px-2.5 py-1.5 text-sm"
                />
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="override-discount-tna"
                  className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                >
                  Tasa Descuento (TNA)
                </label>
                <span className="font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                  {inheritedLabel} {formatNumberAR(inheritedDiscountTNA, 1)}%
                </span>
              </div>
              <div className="mt-1.5">
                <NumericInput
                  id="override-discount-tna"
                  value={currentOverride.discountRateTNA}
                  placeholder={`${formatNumberAR(inheritedDiscountTNA, 1)} (heredada)`}
                  allowEmpty
                  min={0}
                  max={300}
                  suffix="%"
                  highlighted={currentOverride.discountRateTNA !== undefined}
                  highlightTone="custom"
                  onChange={(val) =>
                    patchOverride((draft) => ({
                      ...draft,
                      discountRateTNA: val,
                    }))
                  }
                  className="px-2.5 py-1.5 text-sm"
                />
              </div>
              <p className="mt-1 font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                Efectiva: {formatPct(valuation.effectiveDiscountRateTNA)} TNA (
                {formatPct(tnaToTea(valuation.effectiveDiscountRateTNA))} TEA)
              </p>
            </div>
          )}

          {usesCer && (
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="override-cer-current"
                  className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                >
                  CER Vigente (override)
                </label>
                <span className="font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                  Base {bond.cerBase ? formatNumberAR(bond.cerBase, 4) : "—"}
                </span>
              </div>
              {valuation.cerAnchoredUntil ? (
                <>
                  <p
                    className="mt-1.5 rounded-md border border-[var(--border-hairline)] px-2.5 py-1.5 text-[0.6875rem] text-[var(--ink-secondary)]"
                    title="Con serie diaria del BCRA, las fechas publicadas usan el dato oficial y las futuras se proyectan desde el último dato con la inflación. El CER spot no mueve la valuación."
                  >
                    Anclado a la serie BCRA hasta {formatDateAR(valuation.cerAnchoredUntil)}. Para mover
                    este bono, editá la inflación del escenario.
                  </p>
                  {currentOverride.cerCurrent !== undefined && (
                    <button
                      type="button"
                      onClick={() => patchOverride((draft) => ({ ...draft, cerCurrent: undefined }))}
                      className="mt-1 cursor-pointer text-[0.6875rem] font-semibold text-[var(--signal-warn)] underline-offset-2 hover:underline"
                    >
                      Override de CER guardado sin efecto: quitarlo
                    </button>
                  )}
                </>
              ) : (
                <>
                  <div className="mt-1.5">
                    <NumericInput
                      id="override-cer-current"
                      value={currentOverride.cerCurrent}
                      placeholder={`${globalScenario.cerCurrent.toFixed(2)} (heredado)`}
                      allowEmpty
                      min={1}
                      highlighted={currentOverride.cerCurrent !== undefined}
                      highlightTone="custom"
                      onChange={(val) =>
                        patchOverride((draft) => ({
                          ...draft,
                          cerCurrent: val,
                        }))
                      }
                      className="px-2.5 py-1.5 text-sm"
                    />
                  </div>
                  <p className="mt-1 font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                    Global: {formatNumberAR(globalScenario.cerCurrent, 4)}
                  </p>
                </>
              )}
            </div>
          )}

          {usesFx && (
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="override-fx-current"
                  className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                >
                  TC A3500 Vigente (override)
                </label>
                <span className="font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                  Global ${formatNumberAR(globalScenario.fxA3500Current, 2)}
                </span>
              </div>
              <div className="mt-1.5">
                <NumericInput
                  id="override-fx-current"
                  value={currentOverride.fxA3500Current}
                  placeholder={`${globalScenario.fxA3500Current.toFixed(2)} (heredado)`}
                  allowEmpty
                  min={1}
                  highlighted={currentOverride.fxA3500Current !== undefined}
                  highlightTone="custom"
                  onChange={(val) =>
                    patchOverride((draft) => ({
                      ...draft,
                      fxA3500Current: val,
                    }))
                  }
                  className="px-2.5 py-1.5 text-sm"
                />
              </div>
            </div>
          )}

          {usesTamar && (
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="override-spread-tna"
                  className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                >
                  Spread s/ TAMAR (TNA %)
                </label>
                <span className="font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                  Catálogo +{formatNumberAR((bond.spreadTNA ?? 0) * 100, 2)}%
                </span>
              </div>
              <div className="mt-1.5">
                <NumericInput
                  id="override-spread-tna"
                  value={currentOverride.spreadTNA}
                  placeholder={`${((bond.spreadTNA ?? 0) * 100).toFixed(2)} (catálogo)`}
                  allowEmpty
                  min={-20}
                  max={100}
                  suffix="%"
                  highlighted={currentOverride.spreadTNA !== undefined}
                  highlightTone="custom"
                  onChange={(val) =>
                    patchOverride((draft) => ({
                      ...draft,
                      spreadTNA: val,
                    }))
                  }
                  className="px-2.5 py-1.5 text-sm"
                />
              </div>
              {bond.historicalTamarAvgTNA !== undefined &&
              bond.historicalTamarObsDays !== undefined ? (
                <p className="mt-1 font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                  TAMAR hist. BCRA:{" "}
                  {formatNumberAR(bond.historicalTamarAvgTNA, 2)}% (
                  {bond.historicalTamarObsDays}d háb.
                  {bond.historicalTamarAsOf
                    ? ` al ${formatDateAR(bond.historicalTamarAsOf)}`
                    : ""}
                  )
                </p>
              ) : (
                bond.accruedValueAtAsOf !== undefined && (
                  <p className="mt-1 font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                    Factor deveng. base: {formatNumberAR(bond.accruedValueAtAsOf, 2)}
                  </p>
                )
              )}
            </div>
          )}

          {bond.type === "FIXED" && (
            <div className="flex flex-col justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3 text-xs text-[var(--ink-muted)]">
              <span className="font-semibold text-[var(--ink-secondary)]">
                Instrumento a Tasa Fija ARS
              </span>
              <span className="mt-1">
                Flujos nominales fijos según emisión. Solo la tasa de descuento modifica su Valor Presente.
              </span>
            </div>
          )}

          {isUsdBond && (
            <div className="flex flex-col justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3 text-xs text-[var(--ink-muted)]">
              <span className="font-semibold text-[var(--ink-secondary)]">
                {bond.type === "BOPREAL"
                  ? "BOPREAL BCRA (USD)"
                  : "Soberano Hard Dollar (USD)"}
              </span>
              <span className="mt-1">
                Flujos en dólares valuados contra {valuation.quoteTicker} usando la tasa de descuento USD (TEA).
              </span>
            </div>
          )}
        </div>

        {/* Overrides mensuales puntuales */}
        {editableMonths.length > 0 && (usesCer || usesTamar || usesFx) && (
          <div className="space-y-3">
            {usesCer && (
              <div>
                <span className="mb-1.5 block text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Override Inflación Mensual (%)
                </span>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                  {editableMonths.map((month) => {
                    const globalPt = globalMonthMap.get(month);
                    const customVal =
                      currentOverride.monthlyOverrides?.[month]
                        ?.inflationMonthlyPct;
                    return (
                      <div
                        key={`inf-${month}`}
                        className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-1.5"
                      >
                        <label
                          htmlFor={`drawer-inf-${month}`}
                          className="block font-mono text-[0.625rem] font-semibold text-[var(--ink-muted)]"
                        >
                          {formatMonthLabel(month)}
                        </label>
                        <div className="mt-1">
                          <NumericInput
                            id={`drawer-inf-${month}`}
                            value={customVal}
                            placeholder={globalPt?.inflationMonthlyPct.toFixed(1)}
                            allowEmpty
                            min={-5}
                            max={50}
                            highlighted={customVal !== undefined}
                            highlightTone="custom"
                            onChange={(val) =>
                              setMonthlyOverrideField(
                                month,
                                "inflationMonthlyPct",
                                val
                              )
                            }
                            className="px-1 py-0.5 text-center text-xs"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {usesTamar && (
              <div>
                <span className="mb-1.5 block text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Override TAMAR (TNA %)
                </span>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                  {editableMonths.map((month) => {
                    const globalPt = globalMonthMap.get(month);
                    const customVal =
                      currentOverride.monthlyOverrides?.[month]?.tamarTNA;
                    return (
                      <div
                        key={`tamar-${month}`}
                        className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-1.5"
                      >
                        <label
                          htmlFor={`drawer-tamar-${month}`}
                          className="block font-mono text-[0.625rem] font-semibold text-[var(--ink-muted)]"
                        >
                          {formatMonthLabel(month)}
                        </label>
                        <div className="mt-1">
                          <NumericInput
                            id={`drawer-tamar-${month}`}
                            value={customVal}
                            placeholder={globalPt?.tamarTNA.toFixed(1)}
                            allowEmpty
                            min={0}
                            max={300}
                            highlighted={customVal !== undefined}
                            highlightTone="custom"
                            onChange={(val) =>
                              setMonthlyOverrideField(month, "tamarTNA", val)
                            }
                            className="px-1 py-0.5 text-center text-xs"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {usesFx && (
              <div>
                <span className="mb-1.5 block text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Override Deval. A3500 Mensual (%)
                </span>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                  {editableMonths.map((month) => {
                    const globalPt = globalMonthMap.get(month);
                    const customVal =
                      currentOverride.monthlyOverrides?.[month]
                        ?.devalMonthlyPct;
                    return (
                      <div
                        key={`deval-${month}`}
                        className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-1.5"
                      >
                        <label
                          htmlFor={`drawer-deval-${month}`}
                          className="block font-mono text-[0.625rem] font-semibold text-[var(--ink-muted)]"
                        >
                          {formatMonthLabel(month)}
                        </label>
                        <div className="mt-1">
                          <NumericInput
                            id={`drawer-deval-${month}`}
                            value={customVal}
                            placeholder={globalPt?.devalMonthlyPct.toFixed(1)}
                            allowEmpty
                            min={-5}
                            max={50}
                            highlighted={customVal !== undefined}
                            highlightTone="custom"
                            onChange={(val) =>
                              setMonthlyOverrideField(
                                month,
                                "devalMonthlyPct",
                                val
                              )
                            }
                            className="px-1 py-0.5 text-center text-xs"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Overrides Largo Plazo (>12m) */}
        {usesLongTerm && (usesCer || usesTamar || usesFx) && (
          <div
            id="drawer-long-term-overrides"
            className="border-t border-[var(--border-hairline)] pt-3 space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                Override Largo Plazo (&gt;12m)
              </span>
              <span className="text-[0.6875rem] text-[var(--ink-muted)]">
                Aplica desde {longTermStartLabel} hasta el vencimiento
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {usesCer && (
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-2.5">
                  <div className="flex items-center justify-between gap-1">
                    <label
                      htmlFor="override-lt-inflation"
                      className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                    >
                      IPC LP (%/mes)
                    </label>
                    <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                      Global{" "}
                      {formatNumberAR(
                        globalScenario.longTerm.inflationMonthlyPct,
                        1
                      )}
                      %
                    </span>
                  </div>
                  <div className="mt-1">
                    <NumericInput
                      id="override-lt-inflation"
                      value={currentOverride.longTerm?.inflationMonthlyPct}
                      placeholder={`${globalScenario.longTerm.inflationMonthlyPct.toFixed(1)} (global)`}
                      allowEmpty
                      min={-5}
                      max={50}
                      suffix="%"
                      highlighted={
                        currentOverride.longTerm?.inflationMonthlyPct !==
                        undefined
                      }
                      highlightTone="custom"
                      onChange={(val) =>
                        patchOverride((draft) => {
                          const nextLt = { ...(draft.longTerm ?? {}) };
                          if (val === undefined) {
                            delete nextLt.inflationMonthlyPct;
                          } else {
                            nextLt.inflationMonthlyPct = val;
                          }
                          return { ...draft, longTerm: nextLt };
                        })
                      }
                      className="px-2 py-1 text-xs font-semibold"
                    />
                  </div>
                </div>
              )}

              {usesTamar && (
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-2.5">
                  <div className="flex items-center justify-between gap-1">
                    <label
                      htmlFor="override-lt-tamar"
                      className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                    >
                      TAMAR LP (TNA)
                    </label>
                    <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                      Global{" "}
                      {formatNumberAR(globalScenario.longTerm.tamarTNA, 1)}%
                    </span>
                  </div>
                  <div className="mt-1">
                    <NumericInput
                      id="override-lt-tamar"
                      value={currentOverride.longTerm?.tamarTNA}
                      placeholder={`${globalScenario.longTerm.tamarTNA.toFixed(1)} (global)`}
                      allowEmpty
                      min={0}
                      max={300}
                      suffix="%"
                      highlighted={
                        currentOverride.longTerm?.tamarTNA !== undefined
                      }
                      highlightTone="custom"
                      onChange={(val) =>
                        patchOverride((draft) => {
                          const nextLt = { ...(draft.longTerm ?? {}) };
                          if (val === undefined) {
                            delete nextLt.tamarTNA;
                          } else {
                            nextLt.tamarTNA = val;
                          }
                          return { ...draft, longTerm: nextLt };
                        })
                      }
                      className="px-2 py-1 text-xs font-semibold"
                    />
                  </div>
                </div>
              )}

              {usesFx && (
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-2.5">
                  <div className="flex items-center justify-between gap-1">
                    <label
                      htmlFor="override-lt-deval"
                      className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                    >
                      Deval A3500 LP
                    </label>
                    <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                      Global{" "}
                      {formatNumberAR(
                        globalScenario.longTerm.devalMonthlyPct,
                        1
                      )}
                      %
                    </span>
                  </div>
                  <div className="mt-1">
                    <NumericInput
                      id="override-lt-deval"
                      value={currentOverride.longTerm?.devalMonthlyPct}
                      placeholder={`${globalScenario.longTerm.devalMonthlyPct.toFixed(1)} (global)`}
                      allowEmpty
                      min={-5}
                      max={50}
                      suffix="%"
                      highlighted={
                        currentOverride.longTerm?.devalMonthlyPct !== undefined
                      }
                      highlightTone="custom"
                      onChange={(val) =>
                        patchOverride((draft) => {
                          const nextLt = { ...(draft.longTerm ?? {}) };
                          if (val === undefined) {
                            delete nextLt.devalMonthlyPct;
                          } else {
                            nextLt.devalMonthlyPct = val;
                          }
                          return { ...draft, longTerm: nextLt };
                        })
                      }
                      className="px-2 py-1 text-xs font-semibold"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Gráfico y tabla de Flujos Proyectados fecha por fecha */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
            <CalendarClock className="h-3.5 w-3.5 text-[var(--brand-accent)]" />
            Flujos Proyectados (fecha por fecha · {displayCurrency})
          </h3>
          <span className="font-mono text-[0.6875rem] text-[var(--ink-muted)]">
            T+1: {formatDateAR(valuation.settlementDate)}
          </span>
        </div>

        {valuation.projectedFlows.length > 0 && (
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
            <BondFlowsChart valuation={valuation} />
          </div>
        )}

        <div className="overflow-x-auto rounded-xl border border-[var(--border-hairline)]">
          <table className="w-full min-w-[33.75rem] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <th className="px-3 py-2.5">Fecha</th>
                <th className="px-3 py-2.5 text-right">Días (T+1)</th>
                <th className="px-3 py-2.5">Proyección</th>
                <th className="px-3 py-2.5 text-right">Flujo Proyectado</th>
                <th className="px-3 py-2.5 text-right">Factor Desc.</th>
                <th className="px-3 py-2.5 text-right">Valor Presente</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] bg-[var(--surface-panel)]">
              {(valuation.exCouponFlows ?? []).map((flow) => (
                <tr
                  key={`ex-${flow.date}-${flow.label}`}
                  className="bg-[var(--surface-subtle)] opacity-60"
                  title={`Registro ${flow.recordDate ? formatDateAR(flow.recordDate) : "—"}: la liquidación ${formatDateAR(valuation.settlementDate)} ya no cobra este flujo. Queda fuera del valor presente.`}
                >
                  <td className="px-3 py-3 align-top">
                    <div className="flex items-center gap-1.5 font-mono font-semibold text-[var(--ink-secondary)] line-through">
                      {formatDateAR(flow.date)}
                    </div>
                    <span className="mt-0.5 inline-flex rounded border border-[var(--border-strong)] px-1 py-0.5 font-mono text-[0.625rem] font-semibold text-[var(--ink-secondary)]">
                      Ex-cupón
                    </span>
                    <div className="mt-0.5 font-mono text-[0.625rem] text-[var(--ink-muted)]">
                      Registro {flow.recordDate ? formatDateAR(flow.recordDate) : "—"} · pago{" "}
                      {formatDateAR(flow.paymentDate ?? flow.date)}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-[var(--ink-muted)]">—</td>
                  <td className="px-3 py-3 align-top font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                    {flow.projectionDetail}
                    <CerFlowAudit flow={flow} />
                  </td>
                  <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-[var(--ink-secondary)]">
                    {formatMoney(flow.nominalAmount, displayCurrency)}
                  </td>
                  <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-[var(--ink-muted)]">—</td>
                  <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-[var(--ink-muted)]">
                    Excluido
                  </td>
                </tr>
              ))}
              {valuation.projectedFlows.map((flow) => (
                <tr key={`${flow.date}-${flow.label}`}>
                  <td className="px-3 py-3 align-top">
                    <div className="font-mono font-semibold text-[var(--ink-primary)]">
                      {formatDateAR(flow.date)}
                    </div>
                    {flow.paymentDate && flow.paymentDate !== flow.date && (
                      <div className="mt-0.5 font-mono text-[0.625rem] text-[var(--signal-warn)]">
                        Pago hábil: {formatDateAR(flow.paymentDate)}
                      </div>
                    )}
                    <div className="mt-0.5 text-[0.6875rem] text-[var(--ink-muted)]">
                      {flow.label}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-[var(--ink-secondary)]">
                    {flow.daysFromSettlement}
                  </td>
                  <td className="px-3 py-3 align-top font-mono text-[0.6875rem] text-[var(--ink-secondary)]">
                    {flow.projectionDetail}
                    <CerFlowAudit flow={flow} />
                  </td>
                  <td className="px-3 py-3 text-right align-top">
                    <div className="font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                      {formatMoney(flow.nominalAmount, displayCurrency)}
                    </div>
                    {flow.nominalPrincipal > 0.005 &&
                      flow.nominalCoupon > 0.005 && (
                        <div className="mt-0.5 whitespace-nowrap font-mono text-[0.625rem] tabular-nums text-[var(--ink-muted)]">
                          A {formatMoney(flow.nominalPrincipal, displayCurrency)} · C{" "}
                          {formatMoney(flow.nominalCoupon, displayCurrency)}
                        </div>
                      )}
                  </td>
                  <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-[var(--ink-muted)]">
                    {flow.discountFactor.toFixed(4)}
                  </td>
                  <td className="px-3 py-3 text-right align-top font-mono font-bold tabular-nums text-[var(--brand-accent)]">
                    {formatMoney(flow.presentValue, displayCurrency)}
                  </td>
                </tr>
              ))}

              {valuation.projectedFlows.length === 0 && (
                <tr>
                  <td
                    colSpan={6}
                    className="px-3 py-6 text-center text-[var(--ink-muted)]"
                  >
                    Sin flujos futuros posteriores a la fecha de liquidación T+1.
                  </td>
                </tr>
              )}
            </tbody>
            {valuation.projectedFlows.length > 0 && (
              <tfoot>
                <tr className="border-t border-[var(--border-hairline)] bg-[var(--surface-subtle)] font-semibold">
                  <td colSpan={3} className="px-3 py-2.5 text-[var(--ink-secondary)]">
                    Total proyectado
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--ink-primary)]">
                    {formatMoney(valuation.totalNominalFlow, displayCurrency)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-[var(--ink-muted)]">
                    —
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums text-[var(--ink-primary)]">
                    {formatMoney(valuation.presentValue, displayCurrency)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
