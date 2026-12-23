"use client";

import { EmptyChart, Figures, MacroCard, MAIN_COLOR, REFERENCE_COLOR } from "@/components/macro/parts";
import { HowItWorks, plainTick, TrendBlock } from "@/components/macro/TrendBlock";
import outstanding from "@/data/outstanding_usd.json";
import type { DebtCoverage } from "@/engine/macro/debtCoverage";
import { endOfMonthISO } from "@/engine/macro/months";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroValue, formatMonthName } from "@/lib/macro/formatMacro";

const TITLE = "Vencimientos en dólares y dólares del Tesoro";
const STOCK = outstanding._metadata.sources;
const usd = (value: number) => formatMacroValue(value, "USD_M");

export function DebtCoverageCard({ coverage, issue, className }: { coverage: DebtCoverage; issue: string | null; className?: string }) {
  const { months, cash, treasury, centralBank, heaviest } = coverage;
  if (treasury + centralBank === 0) {
    return (
      <MacroCard id="macro-vencimientos" title={TITLE} note="Bonos del catálogo de la app." issue={issue} className={className}>
        <EmptyChart text="No hay pagos en dólares en los próximos 12 meses." />
      </MacroCard>
    );
  }
  const covers = (due: number) => (cash ? { hint: `Los dólares del Tesoro cubren el ${formatNumberAR((cash[1] / due) * 100, 0)}%` } : {});
  return (
    <MacroCard
      id="macro-vencimientos"
      title={TITLE}
      note="Capital e intereses de los próximos 12 meses, en millones de dólares. Es la misma agenda de la vista Vencimientos."
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: "Dólares del Tesoro en el BCRA", value: cash ? usd(cash[1]) : "sin dato", ...(cash ? { hint: `Al ${formatDayMonth(cash[0])}` } : {}) },
          ...(heaviest ? [{ label: `Tesoro, hasta ${formatMonthName(heaviest.month)}`, value: usd(heaviest.treasuryToDate), ...covers(heaviest.treasuryToDate) }] : []),
          ...(treasury > 0 ? [{ label: "Tesoro, 12 meses", value: usd(treasury), ...covers(treasury) }] : []),
          ...(centralBank > 0 ? [{ label: "BOPREAL, 12 meses", value: usd(centralBank), hint: "Los paga el BCRA" }] : []),
        ]}
      />
      <TrendBlock
        rows={months.map((m) => ({ date: endOfMonthISO(m.month), values: { tesoro: m.treasury, bopreal: m.centralBank, acumulado: m.treasuryToDate } }))}
        series={[
          { key: "tesoro", label: "Tesoro", color: MAIN_COLOR, mark: "stack" },
          { key: "bopreal", label: "BOPREAL", color: REFERENCE_COLOR, mark: "stack" },
          { key: "acumulado", label: "Tesoro, acumulado" },
        ]}
        frequency="M"
        upcoming
        caption="Pagos en dólares por mes, en millones"
        summary={`Pagos en dólares por mes en los próximos 12 meses. ${months
          .filter((m) => m.treasury + m.centralBank > 0)
          .map((m) => `${formatMonthName(m.month)}: ${formatNumberAR(m.treasury + m.centralBank, 0)} millones`)
          .join(". ")}.`}
        format={(v) => formatNumberAR(v, 0)}
        tick={plainTick}
        reference={cash ? { value: cash[1], label: "Dólares del Tesoro hoy" } : undefined}
      />
      <HowItWorks>
        Montos en circulación: Secretaría de Finanzas al {formatDateAR(STOCK.tesoro.asOf)} y BCRA al {formatDateAR(STOCK.bopreal.asOf)}. Incluyen los bonos que tiene el propio sector público, así que el sector privado cobra menos que
        esto. No entran los pagos a organismos ni los de las provincias.
      </HowItWorks>
    </MacroCard>
  );
}
