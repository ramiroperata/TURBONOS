"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Calculator,
  ExternalLink,
  ShieldCheck,
} from "lucide-react";
import type { SyntheticOpportunityRow } from "@/types/turbonos";
import { computeSyntheticTradeSizing } from "@/engine/syntheticsEngine";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { NumericInput } from "./NumericInput";
import { Overlay, OverlayClose } from "./Overlay";
import { OPTION_ON } from "./segmented";

interface SyntheticsTradeDrawerProps {
  row: SyntheticOpportunityRow | null;
  commissionBps: number;
  marginPct: number;
  onChangeMarginPct: (v: number) => void;
  collateralTnaPct: number;
  onClose: () => void;
  onOpenBondDetail: (ticker: string) => void;
}

const INVESTMENT_PRESETS = [
  { label: "$1M", value: 1_000_000 },
  { label: "$10M", value: 10_000_000 },
  { label: "$50M", value: 50_000_000 },
];

export function SyntheticsTradeDrawer({
  row,
  commissionBps,
  marginPct,
  onChangeMarginPct,
  collateralTnaPct,
  onClose,
  onOpenBondDetail,
}: SyntheticsTradeDrawerProps) {
  const [investmentArs, setInvestmentArs] = useState<number>(10_000_000);

  const sizing = useMemo(() => {
    if (!row) return null;
    return computeSyntheticTradeSizing({
      row,
      investmentArs,
      marginPct,
      commissionBps,
      collateralTnaPct,
    });
  }, [row, investmentArs, marginPct, commissionBps, collateralTnaPct]);

  if (!row || !sizing) return null;

  const isModeA = row.mode === "SYNTHETIC_FIXED";
  const isPositiveSpread = (row.spreadBps ?? 0) > 0;
  const hasBasisMismatch = row.mismatchDays !== 0;

  return (
    <Overlay
      kind="drawer"
      id="synthetics-trade-drawer"
      label={`Calculadora de armado ${row.bondTicker}`}
      onClose={onClose}
      widthClass="max-w-xl"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded bg-[var(--brand-soft)] px-2 py-0.5 text-[0.625rem] font-bold uppercase tracking-wider text-[var(--brand-accent)]">
              <Calculator className="h-3 w-3" />
              {isModeA ? "Sintético Tasa Fija" : "Sintético Dollar-Linked"}
            </span>
            <h2 className="font-mono text-lg font-bold text-[var(--ink-primary)]">
              {row.bondTicker} + {row.futureSymbol}
            </h2>
          </div>
          <p className="mt-1 text-xs text-[var(--ink-muted)]">
            {row.bondName} · Vto. {formatDateAR(row.maturityDate)} ({row.days} d desde T+1)
          </p>
        </div>

        <OverlayClose id="btn-close-synth-drawer" label="Cerrar calculadora" />
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {/* Resumen tasa y spread */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
            <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Tasa Neta (TEA)
            </div>
            <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-[var(--ink-primary)]">
              {formatPct(row.teaNetPct, 2)}
            </div>
            <div className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
              TEM {formatPct(row.temNetPct, 2)}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
            <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Benchmark
            </div>
            <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-[var(--ink-primary)]">
              {row.benchmarkTeaPct === null ? "sin dato" : formatPct(row.benchmarkTeaPct, 2)}
            </div>
            <div className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
              {row.benchmarkLabel}
              {row.reinvestment && ` · vence ${formatDateAR(row.reinvestment.fromISO)}`}
            </div>
          </div>

          <div
            className={`rounded-lg border p-2.5 ${
              isPositiveSpread
                ? "border-[var(--border-strong)] bg-[var(--signal-pos-soft)]"
                : "border-[var(--border-hairline)] bg-[var(--surface-subtle)]"
            }`}
          >
            <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              {row.reinvestment ? "Para empatar" : "Spread Neto"}
            </div>
            <div
              className={`mt-0.5 font-mono text-base font-bold tabular-nums ${
                isPositiveSpread ? "text-[var(--signal-pos)]" : "text-[var(--ink-secondary)]"
              }`}
            >
              {row.spreadBps !== null
                ? `${row.spreadBps > 0 ? "+" : ""}${row.spreadBps} bps`
                : row.reinvestment
                  ? `${formatPct(row.reinvestment.temPct, 2)} TEM`
                  : "sin dato"}
            </div>
            <div className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
              {row.reinvestment ? `Reinvirtiendo ${row.benchmarkLabel} desde que vence` : `Com. ${commissionBps} bps`}
            </div>
          </div>
        </div>

        {hasBasisMismatch && (
          <div className="flex items-start gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--signal-warn-soft)] px-3 py-2 text-xs text-[var(--signal-warn)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--signal-warn)]" />
            <span>
              <strong>Riesgo de basis por descalce:</strong> el vencimiento del bono ({formatDateAR(row.maturityDate)}) difiere en{" "}
              <strong className="font-mono">
                {row.mismatchDays > 0 ? `+${row.mismatchDays}` : row.mismatchDays} días
              </strong>{" "}
              del contrato {row.futureSymbol} ({formatDateAR(row.futureMaturityDate)}).
            </span>
          </div>
        )}

        {/* Controles de monto y garantía */}
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3.5 sm:grid-cols-2">
          <div>
            <label
              htmlFor="synth-calc-investment"
              className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]"
            >
              Monto a invertir (ARS)
            </label>
            <div className="mt-1.5">
              <NumericInput
                id="synth-calc-investment"
                value={investmentArs}
                min={10_000}
                max={100_000_000_000}
                decimals={0}
                onChange={(val) => {
                  if (val !== undefined && val > 0) setInvestmentArs(val);
                }}
                className="px-2.5 py-1.5 text-sm font-semibold"
              />
            </div>
            <div className="mt-1.5 flex items-center gap-1">
              {INVESTMENT_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => setInvestmentArs(p.value)}
                  className={`rounded border px-2 py-0.5 font-mono text-[0.625rem] font-semibold transition-colors cursor-pointer ${
                    investmentArs === p.value
                      ? OPTION_ON
                      : "border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label
              htmlFor="synth-calc-margin"
              className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]"
            >
              Garantía A3 / ROFEX (%)
            </label>
            <div className="mt-1.5">
              <NumericInput
                id="synth-calc-margin"
                value={marginPct}
                min={1}
                max={100}
                suffix="%"
                onChange={(val) => {
                  if (val !== undefined && val >= 0 && val <= 100) onChangeMarginPct(val);
                }}
                className="px-2.5 py-1.5 text-sm font-semibold"
              />
            </div>
            <p className="mt-1.5 text-[0.625rem] text-[var(--ink-muted)]">
              % del nocional de futuros en USD.
            </p>
          </div>
        </div>

        {/* Dos patas de armado */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {/* Pata 1: Bono */}
          <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--signal-pos-soft)] p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1 text-[0.6875rem] font-bold uppercase tracking-wider text-[var(--signal-pos)]">
                <ArrowUpRight className="h-3.5 w-3.5" />
                Pata 1 · Comprar Bono
              </span>
              <span className="font-mono text-xs font-bold text-[var(--ink-primary)]">
                {sizing.bondTicker}
              </span>
            </div>

            <div>
              <div className="text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                Cantidad exacta de VN
              </div>
              <div
                id="synth-calc-bond-vn"
                className="font-mono text-xl font-bold tabular-nums text-[var(--ink-primary)]"
              >
                {formatNumberAR(Math.round(sizing.bondNominalVN), 0)} VN
              </div>
            </div>

            <div className="space-y-1 border-t border-[var(--border-strong)] pt-2 font-mono text-[0.6875rem] tabular-nums">
              <div className="flex justify-between text-[var(--ink-secondary)]">
                <span>Precio ({row.bondPriceField}):</span>
                <span className="font-semibold text-[var(--ink-primary)]">
                  ${formatNumberAR(sizing.bondPriceDisplay, 2)}
                </span>
              </div>
              <div className="flex justify-between text-[var(--ink-secondary)]">
                <span>Unidad:</span>
                <span>{sizing.bondPriceUnitLabel}</span>
              </div>
              <div className="flex justify-between text-[var(--ink-secondary)]">
                <span>Desembolso bono:</span>
                <span className="font-semibold text-[var(--ink-primary)]">
                  {formatMoney(sizing.bondInvestmentArs, "ARS")}
                </span>
              </div>
            </div>
          </div>

          {/* Pata 2: Futuro DLR */}
          <div
            className={`rounded-xl border p-3.5 space-y-2 ${
              sizing.futureDirection === "SELL"
                ? "border-[var(--border-strong)] bg-[var(--signal-neg-soft)]"
                : "border-[var(--border-strong)] bg-[var(--surface-subtle)]"
            }`}
          >
            <div className="flex items-center justify-between">
              <span
                className={`inline-flex items-center gap-1 text-[0.6875rem] font-bold uppercase tracking-wider ${
                  sizing.futureDirection === "SELL"
                    ? "text-[var(--signal-neg)]"
                    : "text-[var(--brand-accent)]"
                }`}
              >
                {sizing.futureDirection === "SELL" ? (
                  <ArrowDownRight className="h-3.5 w-3.5" />
                ) : (
                  <ArrowUpRight className="h-3.5 w-3.5" />
                )}
                Pata 2 · {sizing.futureDirection === "SELL" ? "Vender" : "Comprar"} DLR
              </span>
              <span className="font-mono text-xs font-bold text-[var(--ink-primary)]">
                {sizing.futureSymbol}
              </span>
            </div>

            <div>
              <div className="text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                Contratos (USD 1.000 c/u)
              </div>
              <div
                id="synth-calc-contracts"
                className="font-mono text-xl font-bold tabular-nums text-[var(--ink-primary)]"
              >
                {sizing.roundedContracts} contratos
              </div>
              <div className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                Exacto: {formatNumberAR(sizing.exactContracts, 2)} · Cobertura{" "}
                {formatPct(sizing.coveragePct, 1)}
              </div>
            </div>

            <div className="space-y-1 border-t border-[var(--border-hairline)] pt-2 font-mono text-[0.6875rem] tabular-nums">
              <div className="flex justify-between text-[var(--ink-secondary)]">
                <span>Precio futuro ({row.futurePriceField}):</span>
                <span className="font-semibold text-[var(--ink-primary)]">
                  ${formatNumberAR(sizing.futurePrice, 2)}
                </span>
              </div>
              <div className="flex justify-between text-[var(--ink-secondary)]">
                <span>Nocional cubierto:</span>
                <span className="font-semibold text-[var(--ink-primary)]">
                  US${formatNumberAR(sizing.coveredUsd, 0)}
                </span>
              </div>
              <div className="flex justify-between text-[var(--ink-secondary)]">
                <span>Residual sin cubrir:</span>
                <span
                  id="synth-calc-residual"
                  className={`font-semibold ${
                    Math.abs(sizing.residualUsd) >= 1
                      ? "text-[var(--signal-warn)]"
                      : "text-[var(--signal-pos)]"
                  }`}
                >
                  {sizing.residualUsd >= 0 ? "+" : "-"}US$
                  {formatNumberAR(Math.abs(sizing.residualUsd), 0)}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Garantía estimada A3 / ROFEX */}
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-primary)]">
              <ShieldCheck className="h-4 w-4 text-[var(--ink-secondary)]" />
              Garantía estimada A3 / ROFEX ({formatPct(sizing.marginPct, 1)})
            </span>
            <span
              id="synth-calc-margin-ars"
              className="font-mono text-base font-bold tabular-nums text-[var(--ink-primary)]"
            >
              {formatMoney(sizing.estimatedMarginArs, "ARS")}
            </span>
          </div>
          <p className="text-[0.6875rem] leading-relaxed text-[var(--ink-secondary)]">
            Esta garantía puede integrarse <strong>aforando el mismo bono {sizing.bondTicker} comprado</strong> en garantía ante Argentina Clearing / A3 (sujeto al porcentaje de aforo vigente de la especie), lo que permite armar el sintético sin inmovilizar ese efectivo adicional.
          </p>
        </div>

        {/* Resumen de caja al vencimiento */}
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 space-y-1.5 font-mono text-xs tabular-nums">
          <div className="flex justify-between text-[var(--ink-secondary)]">
            <span>Nocional futuros en ARS</span>
            <span className="font-semibold text-[var(--ink-primary)]">
              {formatMoney(sizing.futuresNotionalArs, "ARS")}
            </span>
          </div>
          <div className="flex justify-between text-[var(--ink-secondary)]">
            <span>Comisiones estimadas (ambas patas, {commissionBps} bps)</span>
            <span className="font-semibold text-[var(--ink-primary)]">
              {formatMoney(sizing.estimatedFeesArs, "ARS")}
            </span>
          </div>
          <div className="flex justify-between border-t border-[var(--border-hairline)] pt-1.5 text-[var(--ink-secondary)]">
            <span>
              {isModeA
                ? "Cobro final estimado (al precio futuro pactado)"
                : "Cobro en ARS (si A3500 = futuro pactado)"}
            </span>
            <span className="font-semibold text-[var(--ink-primary)]">
              {formatMoney(sizing.projectedFinalPayoffArs, "ARS")}
            </span>
          </div>
          {!isModeA && (
            <div className="flex justify-between text-[var(--brand-accent)] font-semibold">
              <span>Exposición USD A3500 asegurada</span>
              <span>
                US${formatNumberAR(sizing.coveredUsd, 0)} (exacto US$
                {formatNumberAR(sizing.exactContracts * sizing.contractSizeUsd, 0)})
              </span>
            </div>
          )}
          {sizing.collateralCostArs > 0 && (
            <div className="flex justify-between text-[var(--ink-secondary)]">
              <span>Costo de oportunidad de la garantía ({formatPct(collateralTnaPct, 1)} TNA)</span>
              <span className="font-semibold text-[var(--ink-primary)]">
                −{formatMoney(sizing.collateralCostArs, "ARS")}
              </span>
            </div>
          )}
          <div className="flex justify-between text-[var(--signal-pos)] font-bold">
            <span>
              {isModeA
                ? "Resultado neto estimado en ARS"
                : "Resultado neto ref. (si A3500 = futuro pactado)"}
            </span>
            <span>
              {formatMoney(sizing.projectedProfitArs, "ARS", true)}
            </span>
          </div>
          {!isModeA && sizing.projectedProfitUsd !== null && (
            <div className="flex justify-between text-[var(--brand-accent)] font-bold">
              <span>Resultado neto en USD (objetivo del sintético)</span>
              <span>
                {sizing.projectedProfitUsd >= 0 ? "+" : "−"}US$
                {formatNumberAR(Math.abs(sizing.projectedProfitUsd), 0)}
              </span>
            </div>
          )}
          {isModeA && sizing.residualFxRiskArsPer10Pct > 0 && (
            <p className="pt-1 font-sans text-[0.625rem] text-[var(--signal-warn)]">
              US${formatNumberAR(Math.abs(sizing.residualUsd), 0)} quedan sin cubrir por el redondeo de
              contratos: cada 10% de desvío del dólar mueve el resultado ±
              {formatMoney(sizing.residualFxRiskArsPer10Pct, "ARS")}.
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenBondDetail(row.bondTicker);
          }}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3 py-2 text-xs font-semibold text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          Abrir análisis DCF completo de {row.bondTicker}
        </button>
      </div>
    </Overlay>
  );
}
