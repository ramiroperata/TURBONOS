"use client";

import { useState, type ReactNode } from "react";
import { pct, rateName, rateText } from "@/components/futures/futuresParts";
import { CardNote, Figures } from "@/components/macro/parts";
import { NumericInput } from "@/components/NumericInput";
import { Overlay, OverlayClose } from "@/components/Overlay";
import type { RateMetric } from "@/engine/futures/board";
import type { SyntheticBoardRow } from "@/engine/futures/syntheticBoard";
import { computeSyntheticTradeSizing } from "@/engine/syntheticsEngine";
import { formatDateAR, formatMoney, formatNumberAR } from "@/lib/format";

const usd = (value: number) => formatMoney(value, "USD", false, 0);
const ars = (value: number, showSign = false) => formatMoney(value, "ARS", showSign, 0);

/** Cuánto comprar y cuántos contratos hacen falta para un monto. */
export function SyntheticsTradeDrawer({
  item,
  metric,
  unitLabel,
  directLabel,
  commissionBps,
  marginPct,
  onChangeMarginPct,
  collateralTnaPct,
  isMarginInBonds,
  onClose,
  onOpenBondDetail,
}: {
  item: SyntheticBoardRow | null;
  metric: RateMetric;
  /** En qué unidad cotiza el bono. */
  unitLabel: string;
  directLabel: string;
  commissionBps: number;
  marginPct: number;
  onChangeMarginPct: (value: number) => void;
  collateralTnaPct: number;
  isMarginInBonds: boolean;
  onClose: () => void;
  onOpenBondDetail: (ticker: string) => void;
}) {
  const [investmentArs, setInvestmentArs] = useState(10_000_000);
  if (!item) return null;

  const { row, net, direct } = item;
  const sizing = computeSyntheticTradeSizing({ row, investmentArs, marginPct, commissionBps, collateralTnaPct });
  const isFixed = row.mode === "SYNTHETIC_FIXED";
  const rate = rateName(metric);
  const contract = row.futureSymbol.replace("DLR/", "");

  return (
    <Overlay kind="drawer" id="synthetics-trade-drawer" labelledBy="synth-drawer-title" onClose={onClose} widthClass="max-w-xl">
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-4">
        <div className="min-w-0">
          <h2 id="synth-drawer-title" className="text-lg font-semibold text-[var(--ink-primary)]">
            {row.bondTicker} con futuro {contract}
          </h2>
          <p className="mt-0.5 text-[0.8125rem] text-[var(--ink-secondary)]">
            {row.bondName}. Vence el {formatDateAR(row.maturityDate)}, {row.days} días desde la liquidación.
          </p>
        </div>
        <OverlayClose id="btn-close-synth-drawer" label="Cerrar" />
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <Figures
          items={[
            { label: `Sintético, ${rate} neta`, value: rateText(net, metric) },
            { label: directLabel, value: rateText(direct, metric), hint: direct ? row.benchmarkLabel : "Sin un bono a un plazo parecido" },
          ]}
        />

        <div className="flex flex-wrap gap-4">
          <Field id="synth-calc-investment" label="Monto a invertir, en pesos" width="w-44">
            <NumericInput id="synth-calc-investment" value={investmentArs} min={10_000} max={100_000_000_000} decimals={0} comma thousands onChange={(v) => v !== undefined && setInvestmentArs(v)} className="min-h-9 px-2" />
          </Field>
          <Field id="synth-calc-margin" label="Garantía" width="w-24">
            <NumericInput id="synth-calc-margin" value={marginPct} min={0} max={100} decimals={2} comma suffix="%" onChange={(v) => v !== undefined && onChangeMarginPct(v)} className="min-h-9 px-2" />
          </Field>
        </div>

        <Lines
          title={`Comprar ${sizing.bondTicker}`}
          lines={[
            ["Nominales", <span key="vn" id="synth-calc-bond-vn">{formatNumberAR(Math.floor(sizing.bondNominalVN), 0)}</span>],
            [`Precio ${unitLabel}`, formatNumberAR(sizing.bondPriceDisplay, 2)],
            ["Desembolso", ars(sizing.bondInvestmentArs)],
          ]}
        />
        <Lines
          title={`${sizing.futureDirection === "SELL" ? "Vender" : "Comprar"} futuro ${contract}`}
          lines={[
            ["Contratos de US$ 1.000", <span key="n" id="synth-calc-contracts">{formatNumberAR(sizing.roundedContracts, 0)}</span>],
            ["Cuenta exacta", formatNumberAR(sizing.exactContracts, 2)],
            [row.isInterpolated ? "Precio llevado a la fecha" : "Precio", formatNumberAR(sizing.futurePrice, 2)],
            ["Dólares cubiertos", usd(sizing.coveredUsd)],
            [sizing.residualUsd >= 0 ? "Sin cubrir" : "Cubierto de más", <span key="r" id="synth-calc-residual">{usd(Math.abs(sizing.residualUsd))}</span>],
          ]}
        />
        <Lines
          title="Caja"
          lines={[
            [`Garantía, ${pct(sizing.marginPct, 1)} del contrato`, <span key="g" id="synth-calc-margin-ars">{ars(sizing.estimatedMarginArs)}</span>],
            ["Comisiones de las dos patas", ars(sizing.estimatedFeesArs)],
            ...(sizing.collateralCostArs > 0 ? ([[`Lo que deja de rendir la garantía, al ${pct(collateralTnaPct, 1)}`, ars(sizing.collateralCostArs)]] as const) : []),
            [isFixed ? "Cobro al vencimiento" : "Cobro de la letra", ars(sizing.projectedFinalPayoffArs)],
            isFixed
              ? ["Resultado neto", ars(sizing.projectedProfitArs, true)]
              : ["Resultado neto, en dólares A3500", sizing.projectedProfitUsd === null ? "sin dato" : formatMoney(sizing.projectedProfitUsd, "USD", true, 0)],
          ]}
        />

        <div>
          {row.mismatchDays !== 0 && (
            <CardNote>
              {contract} vence el {formatDateAR(row.futureMaturityDate)}, {Math.abs(row.mismatchDays)} días {row.mismatchDays > 0 ? "después" : "antes"} de{" "}
              {row.fxFixDate ? `que el bono fije su dólar, el ${formatDateAR(row.fxFixDate)}` : "que venza la letra"}: en esos días {row.mismatchDays > 0 ? "el futuro queda abierto solo" : "el dólar queda sin cubrir"}.
            </CardNote>
          )}
          {isFixed && sizing.residualFxRiskArsPer10Pct > 0 && (
            <CardNote>
              Por el redondeo a contratos enteros, si el dólar termina 10% lejos del futuro, el resultado cambia en {ars(sizing.residualFxRiskArsPer10Pct)}.
            </CardNote>
          )}
          <CardNote>
            {isMarginInBonds
              ? "Garantía en títulos: hace falta más valor que el exigido, según el aforo de cada bono, que acá no se calcula."
              : "Garantía en efectivo: no sale del monto a invertir, hay que tenerla aparte."}{" "}
            Las diferencias diarias del futuro se pagan en efectivo.
          </CardNote>
        </div>

        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenBondDetail(row.bondTicker);
          }}
          className="min-h-9 w-full cursor-pointer rounded-lg border border-[var(--border-hairline)] text-[0.8125rem] font-medium text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
        >
          Abrir la ficha de {row.bondTicker}
        </button>
      </div>
    </Overlay>
  );
}

function Field({ id, label, width, children }: { id: string; label: string; width: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="text-xs text-[var(--ink-secondary)]">
        {label}
      </label>
      <div className={`mt-1 ${width}`}>{children}</div>
    </div>
  );
}

function Lines({ title, lines }: { title: string; lines: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <section>
      <h3 className="border-b border-[var(--border-strong)] pb-1.5 text-[0.8125rem] font-semibold text-[var(--ink-primary)]">{title}</h3>
      <dl className="divide-y divide-[var(--border-hairline)] text-[0.8125rem]">
        {lines.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 py-1.5">
            <dt className="text-[var(--ink-secondary)]">{label}</dt>
            <dd className="text-right font-mono tabular-nums text-[var(--ink-primary)]">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
