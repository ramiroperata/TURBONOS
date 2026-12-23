"use client";

import { DataTable, EmptyChart, MacroCard, MAIN_COLOR, REFERENCE_COLOR, SignedNumber } from "@/components/macro/parts";
import { HowItWorks, plainTick, TrendBlock } from "@/components/macro/TrendBlock";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildAccumulation, listRetention } from "@/engine/macro/retention";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";

const TITLE = "Cuánto queda de lo que compra el BCRA";

export function RetentionCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const rows = listRetention(series);
  if (rows.length === 0) {
    return (
      <MacroCard id="macro-retencion" title={TITLE} note="BCRA, series 1 y 78 a 82." issue={issue} className={className}>
        <EmptyChart text="Faltan datos del BCRA para hacer la cuenta." />
      </MacroCard>
    );
  }
  const accumulated = buildAccumulation(series);
  const last = accumulated.at(-1);
  return (
    <MacroCard
      id="macro-retencion"
      title={TITLE}
      note={`Aumento de las reservas brutas por cada 100 dólares comprados, al ${formatDayMonth(rows[0].bridge.closing[0])}. Millones de dólares. BCRA, series 1 y 78 a 82.`}
      issue={issue}
      className={className}
    >
      <DataTable
        caption="Compras del BCRA y aumento de las reservas brutas por período"
        rows={rows}
        rowKey={(r) => r.label}
        columns={[
          { key: "periodo", header: "Período", align: "left", className: "whitespace-nowrap", cell: (r) => r.label },
          { key: "compras", header: "Compras", cell: (r) => <SignedNumber value={r.bridge.parts.compras} /> },
          { key: "reservas", header: "Reservas", cell: (r) => <SignedNumber value={r.bridge.change} /> },
          { key: "queda", header: "Quedó", cell: (r) => (r.pct === null ? "—" : `${formatNumberAR(r.pct, 0)}%`) },
        ]}
      />
      {last && accumulated.length > 1 && (
        <div className="mt-4 flex min-w-0 flex-1 flex-col">
          <TrendBlock
            rows={accumulated.map((r) => ({ date: r.date, values: { compras: r.bought, reservas: r.reserves } }))}
            series={[
              { key: "compras", label: "Compras", color: MAIN_COLOR },
              { key: "reservas", label: "Reservas", color: REFERENCE_COLOR },
            ]}
            frequency="D"
            caption="Compras del BCRA y cambio de las reservas brutas, acumulados en 12 meses, en millones de dólares"
            summary={`Acumulado desde el ${formatDateAR(accumulated[0].date)}: el BCRA compró ${formatNumberAR(last.bought, 0)} millones y las reservas cambiaron ${formatNumberAR(last.reserves, 0)} millones.`}
            format={(v) => formatNumberAR(v, 0)}
            tick={plainTick}
            pad={500}
            height="min-h-48"
          />
        </div>
      )}
      <HowItWorks>
        La diferencia son pagos a organismos y del sector público, encajes de los bancos y cambios en el precio del oro y las monedas. El puente de
        reservas la muestra renglón por renglón. Pasa de 100 si entraron dólares por otra vía. El gráfico acumula 12 meses.
      </HowItWorks>
    </MacroCard>
  );
}
