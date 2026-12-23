"use client";

import { DataTable, EmptyChart, Figures, MacroCard } from "@/components/macro/parts";
import { HowItWorks } from "@/components/macro/TrendBlock";
import { REGRESSION_WEEKS } from "@/engine/macro/riskSplit";
import { formatNumberAR } from "@/lib/format";
import { formatDayMonth, signedText } from "@/lib/macro/formatMacro";
import { useRiskSplit } from "@/lib/macro/useRiskSplit";

const TITLE = "Riesgo país: parte global y parte propia";
const points = (value: number) => signedText(value, 0);

export function RiskSplitCard({ className }: { className?: string }) {
  const { data, isLoading } = useRiskSplit();
  const split = data?.split ?? null;
  if (!split) {
    return (
      <MacroCard id="macro-riesgo-partes" title={TITLE} note="Contra el spread de bonos emergentes de alto rendimiento." issue={data?.error ?? null} className={className}>
        <EmptyChart text={isLoading ? "Cargando…" : "Falta el spread emergente o el riesgo país para separar las partes."} />
      </MacroCard>
    );
  }
  const { asOf, beta, tStat, r2, isStable, periods } = split;
  return (
    <MacroCard
      id="macro-riesgo-partes"
      title={TITLE}
      note={`Cuánto del cambio acompaña a los bonos emergentes de alto rendimiento, en puntos básicos, al ${formatDayMonth(asOf)}. Cuenta propia con el EMBI y un índice de ICE BofA, por FRED.`}
      issue={data?.error}
      className={className}
    >
      <Figures
        items={[
          { label: "Sensibilidad", value: formatNumberAR(beta, 2), hint: "puntos por cada punto emergente" },
          { label: "R²", value: formatNumberAR(r2, 2), hint: `t de ${formatNumberAR(tStat, 1)}, ${REGRESSION_WEEKS} semanas` },
        ]}
      />
      {isStable ? (
        <DataTable
          caption="Cambio del riesgo país separado en parte global y parte propia, en puntos básicos"
          rows={periods}
          rowKey={(p) => String(p.weeks)}
          columns={[
            { key: "periodo", header: "Período", align: "left", className: "whitespace-nowrap", cell: (p) => `${p.weeks} semanas` },
            { key: "cambio", header: "Cambio", cell: (p) => points(p.change) },
            { key: "global", header: "Global", cell: (p) => points(p.global) },
            { key: "propio", header: "Propio", cell: (p) => points(p.own) },
          ]}
        />
      ) : (
        <EmptyChart text="Sin relación estable: en el último año el riesgo país casi no se movió con los emergentes, y separarlo no diría nada." />
      )}
      <HowItWorks>
        Global: la sensibilidad por el cambio del spread emergente. Propio: el resto. La sensibilidad sale de los cambios semanales del último año y
        cambia con el tiempo.
      </HowItWorks>
    </MacroCard>
  );
}
