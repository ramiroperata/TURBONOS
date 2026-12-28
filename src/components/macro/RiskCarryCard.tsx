"use client";

import { DataTable, EmptyChart, Figures, MacroCard } from "@/components/macro/parts";
import { HowItWorks } from "@/components/macro/TrendBlock";
import { VOLATILITY_SESSIONS, type RiskCarryReading, type RiskCarryRow } from "@/engine/macro/riskCarry";
import { formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroValue, NBSP } from "@/lib/macro/formatMacro";

const TITLE = "Carry ajustado por riesgo";
const pct = (value: number | null) => (value === null ? "—" : `${formatNumberAR(value, 1)}%`);
const pesos = (value: number) => formatNumberAR(value, 0);
const WIDE_ONLY = "hidden @2xl:table-cell";

export function RiskCarryCard({
  reading,
  priceDate,
  issue,
  className,
}: {
  reading: RiskCarryReading | null;
  /** Rueda de los precios de los bonos. */
  priceDate: string;
  issue: string | null;
  className?: string;
}) {
  if (!reading || reading.rows.length === 0) {
    return (
      <MacroCard id="macro-carry" title={TITLE} note="Lecaps y Boncaps a la punta vendedora." issue={issue} className={className}>
        <EmptyChart text={reading ? "No hay puntas vendedoras de Lecaps ni Boncaps." : "Falta el dólar oficial del BCRA."} />
      </MacroCard>
    );
  }
  const { spot, volatilityPct, treasury, rows } = reading;
  return (
    <MacroCard
      id="macro-carry"
      title={TITLE}
      note={`Lecaps y Boncaps comprando a la punta vendedora del ${formatDayMonth(priceDate)}.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: "Dólar oficial", value: formatMacroValue(spot[1], "ARS_PER_USD"), hint: `A3500 del ${formatDayMonth(spot[0])}` },
          { label: "Volatilidad del dólar", value: volatilityPct === null ? "sin dato" : pct(volatilityPct), hint: `Anual, con ${VOLATILITY_SESSIONS} ruedas` },
          {
            label: "Tesoro de EE.UU., 6 meses",
            value: treasury ? pct(treasury.pct) : "sin dato",
            ...(treasury ? { hint: `${treasury.isReference ? "Guardada, del" : "Al"} ${formatDayMonth(treasury.asOf)}` } : {}),
          },
        ]}
      />
      <DataTable
        caption="Carry de cada Lecap y Boncap contra el riesgo del dólar"
        rows={rows}
        rowKey={(r) => r.ticker}
        columns={[
          {
            key: "bono",
            header: "Bono",
            align: "left",
            cell: (r: RiskCarryRow) => (
              <>
                {r.ticker}
                <span className="block text-xs text-[var(--ink-secondary)]">
                  {r.isPut ? `put ${formatDayMonth(r.endDate)}` : formatDayMonth(r.endDate)}/{r.endDate.slice(2, 4)}
                </span>
              </>
            ),
          },
          { key: "tea", header: "TEA", cell: (r) => pct(r.teaPct) },
          {
            key: "equilibrio",
            header: "Oficial de equilibrio",
            cell: (r) => (
              <>
                {pesos(r.breakevenFx)}
                <span className="block text-xs text-[var(--ink-secondary)]">+{pct(r.breakevenPct)}</span>
              </>
            ),
          },
          {
            key: "techo",
            header: "Techo de la banda",
            className: WIDE_ONLY,
            cell: (r) =>
              r.ceiling ? (
                <>
                  {pesos(r.ceiling.value)}
                  {r.ceiling.projected && <span className="block text-xs text-[var(--ink-secondary)]">estimado</span>}
                </>
              ) : (
                "—"
              ),
          },
          { key: "cubierta", header: `Cubierta,${NBSP}en${NBSP}USD`, className: WIDE_ONLY, cell: (r) => pct(r.coveredTeaPct) },
          { key: "riesgo", header: "Por riesgo", cell: (r) => (r.perRisk === null ? "—" : formatNumberAR(r.perRisk, 1)) },
        ]}
      />
      <HowItWorks>
        Por riesgo: puntos de tasa por encima del Tesoro de EE.UU. por cada punto de volatilidad del dólar. La volatilidad mira para atrás: no
        anticipa un cambio de régimen. Oficial de equilibrio: con ese dólar oficial al final, el bono rinde lo mismo que quedarse en dólares.
        <span className="hidden @2xl:inline">
          {" "}
          Cubierta: tasa en dólares si además se compra el futuro que vence con el bono, a su precio de ajuste mientras no haya
          puntas, sin comisiones ni garantías; va sin dato cuando el bono
          paga en más de una fecha o vence después del último contrato.
        </span>
      </HowItWorks>
    </MacroCard>
  );
}
