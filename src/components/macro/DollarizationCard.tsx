"use client";

import { EmptyChart, Figures, MacroCard, MAIN_COLOR, REFERENCE_COLOR } from "@/components/macro/parts";
import { HowItWorks, plainTick, TrendBlock } from "@/components/macro/TrendBlock";
import { buildDollarization } from "@/engine/macro/dollarization";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMacroValue, formatMonthName } from "@/lib/macro/formatMacro";

const TITLE = "Cobertura de la dolarización privada";
const times = (value: number | null) => (value === null ? "sin dato" : `${formatNumberAR(value, 2)} veces`);

export function DollarizationCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const months = buildDollarization(series);
  const last = months.at(-1);
  if (!last || months.length < 2) {
    return (
      <MacroCard id="macro-dolarizacion" title={TITLE} note="Balance cambiario del BCRA." issue={issue} className={className}>
        <EmptyChart text="Falta el balance cambiario del BCRA." />
      </MacroCard>
    );
  }
  const month = formatMonthName(last.date);
  return (
    <MacroCard
      id="macro-dolarizacion"
      title={TITLE}
      note={`Dólares que entraron por cada dólar que compró el sector privado. Balance cambiario del BCRA, hasta ${month}.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: "En 12 meses", value: times(last.coverage12) },
          { label: "En 6 meses", value: times(last.coverage6) },
          {
            label: last.purchases >= 0 ? `Compras de ${month}` : `Ventas de ${month}`,
            value: formatMacroValue(Math.abs(last.purchases), "USD_M"),
            ...(last.pctOfM2 === null ? {} : { hint: `${formatNumberAR(Math.abs(last.pctOfM2), 1)}% del M2 transaccional` }),
          },
        ]}
      />
      <TrendBlock
        rows={months.map((m) => ({ date: m.date, values: { entro: m.inflows, compro: m.purchases } }))}
        series={[
          { key: "entro", label: "Entró", color: REFERENCE_COLOR, mark: "bar" },
          { key: "compro", label: "Compró el sector privado", color: MAIN_COLOR, mark: "bar" },
        ]}
        frequency="M"
        caption="Dólares que entraron y dólares que compró el sector privado, por mes, en millones"
        summary={`Dólares que entraron y que compró el sector privado por mes desde ${formatMonthLabel(months[0].date.slice(0, 7))}, en millones. En ${month}: ${formatNumberAR(last.inflows, 0)} y ${formatNumberAR(last.purchases, 0)}.`}
        format={(v) => formatNumberAR(v, 0)}
        tick={plainTick}
      />
      <HowItWorks>
        En millones de dólares. Entró: cuenta corriente, inversión directa y deuda privada. Compró: billetes y transferencias al exterior sin fines
        específicos, netas de ventas. No cuenta la inversión de cartera, que suele entrar y salir en el mismo mes. Desde abril de 2025, cuando se
        levantó el cepo para las personas.
      </HowItWorks>
    </MacroCard>
  );
}
