"use client";

import { useState } from "react";
import { DataTable, EmptyChart, Figures, MacroCard, Segmented, SignedNumber } from "@/components/macro/parts";
import { HowItWorks } from "@/components/macro/TrendBlock";
import { readBaseFactors, type BaseFactorKey, type BasePeriod } from "@/engine/macro/baseFactors";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatMacroValue, formatMonthName } from "@/lib/macro/formatMacro";

const TITLE = "Pesos que emite el BCRA al comprar dólares";
const FACTORS: ReadonlyArray<{ key: BaseFactorKey; label: string; detail: string }> = [
  { key: "compras", label: "Compras de dólares", detail: "Al sector privado" },
  { key: "divisasTesoro", label: "Dólares vendidos al Tesoro", detail: "El Tesoro paga con pesos" },
  { key: "pesosTesoro", label: "Pesos del Tesoro", detail: "Depósitos, adelantos y utilidades" },
  { key: "otras", label: "REPO, títulos y otras", detail: "Lo que resta para llegar al total" },
];

const inBillions = (value: number) => value / 1e6;

export function BaseFactorsCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const [period, setPeriod] = useState<BasePeriod>("año");
  const reading = readBaseFactors(series, period);
  const until = series["base-factores"].at(-1)?.[0];
  const controls = until ? (
    <Segmented
      label="Período de los factores de la base"
      value={period}
      onChange={setPeriod}
      options={[
        { value: "mes", label: formatMonthName(until).replace(/^./, (c) => c.toUpperCase()) },
        { value: "año", label: until.slice(0, 4) },
        { value: "12 meses", label: "12 meses" },
      ]}
    />
  ) : undefined;
  if (!reading) {
    return (
      <MacroCard id="macro-factores" title={TITLE} note="Factores de la base monetaria del BCRA." issue={issue} className={className} controls={controls}>
        <EmptyChart text="Faltan datos del BCRA para este período." />
      </MacroCard>
    );
  }
  const { from, parts, total, keptPct } = reading;
  const ofPurchases = (value: number) => (parts.compras > 0 ? `${formatNumberAR((value / parts.compras) * 100, 0)}%` : "—");
  return (
    <MacroCard
      id="macro-factores"
      title={TITLE}
      note={`Qué movió la base monetaria del ${formatDateAR(from)} al ${formatDateAR(reading.until)}, en billones de pesos. BCRA, series 46 a 51.`}
      issue={issue}
      className={className}
      controls={controls}
    >
      <Figures
        items={[
          { label: "Emitidos por compras", value: formatMacroValue(parts.compras, "ARS_M") },
          { label: "Aumento de la base", value: formatMacroValue(total, "ARS_M") },
          { label: "Quedó en la base", value: keptPct === null ? "sin dato" : `${formatNumberAR(keptPct, 0)}%`, hint: "de lo emitido por compras" },
        ]}
      />
      <DataTable
        caption="Factores que movieron la base monetaria, en billones de pesos"
        rows={[...FACTORS.map((f) => ({ ...f, value: parts[f.key] })), { key: "total" as const, label: "Cambio de la base", detail: "", value: total }]}
        rowKey={(r) => r.key}
        columns={[
          {
            key: "factor",
            header: "Factor",
            align: "left",
            cell: (r) => (
              <span className={r.key === "total" ? "font-semibold" : undefined}>
                {r.label}
                {r.detail && <span className="block text-xs text-[var(--ink-secondary)]">{r.detail}</span>}
              </span>
            ),
          },
          { key: "monto", header: "Billones", cell: (r) => <SignedNumber value={inBillions(r.value)} decimals={2} /> },
          { key: "parte", header: "De lo emitido", cell: (r) => ofPurchases(r.value) },
        ]}
      />
      <HowItWorks>
        Un número negativo saca pesos de la calle. Los pesos del Tesoro van juntos porque las utilidades que le gira el BCRA vuelven casi enteras como
        depósito.
      </HowItWorks>
    </MacroCard>
  );
}
