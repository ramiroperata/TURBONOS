"use client";

import type { BankIndicators, BankMonth } from "@/lib/equity/bankIndicators";
import { formatMonthLabel, formatPct } from "@/lib/format";
import { AfterPaint } from "../../AfterPaint";
import { DataTable, MacroCard, MAIN_COLOR, REFERENCE_COLOR } from "../../macro/parts";
import { HowItWorks, pctTick, TrendBlock } from "../../macro/TrendBlock";
import { monthYear, NO_DATA } from "./companyFormat";
import { SourceLink } from "./companyParts";

type Field = Exclude<keyof BankMonth, "month">;
const ROWS: ReadonlyArray<{ key: Field; label: string; hint?: string; decimals: number }> = [
  { key: "irregularPct", label: "Mora del sector privado", hint: "situación 3 a 5, sobre el total de préstamos", decimals: 1 },
  { key: "irregularConsumerPct", label: "Mora de consumo", decimals: 1 },
  { key: "irregularCommercialPct", label: "Mora comercial", decimals: 1 },
  { key: "coveragePct", label: "Previsiones / mora", hint: "cuánto de la mora está previsionado", decimals: 0 },
  { key: "roePct", label: "ROE del banco", decimals: 1 },
  { key: "roaPct", label: "ROA del banco", decimals: 1 },
];
const BCRA_PAGE = "https://www.bcra.gob.ar/entidades-financieras-indicadores-economicos/";

const cell = (month: BankMonth | null, key: Field, decimals: number) => (month?.[key] == null ? NO_DATA : formatPct(month[key], decimals));

/** Mora y rentabilidad según el BCRA. Son del banco: la sociedad que cotiza puede tener otras empresas adentro. */
export function BankCard({ bank, className }: { bank: BankIndicators; className?: string }) {
  const { name, latest, yearBefore, system, months, systemMonths } = bank;
  const system13 = new Map(systemMonths.map((m) => [m.month, m.irregularPct]));
  return (
    <MacroCard
      id="ficha-banco"
      title="Mora y rentabilidad del banco"
      note={
        <>
          {name}, {monthYear(latest.month)}. Fuente: <SourceLink href={BCRA_PAGE}>BCRA</SourceLink>
        </>
      }
      className={className}
    >
      <div className="grid gap-x-8 gap-y-5 @4xl:grid-cols-2">
        <div className="min-w-0">
          <DataTable
            caption={`Indicadores de ${name} contra un año antes y contra el sistema`}
            rows={ROWS}
            rowKey={(r) => r.key}
            columns={[
              {
                key: "indicador",
                header: "Indicador",
                align: "left",
                cell: (r) => (
                  <>
                    {r.label}
                    {r.hint && <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{r.hint}</span>}
                  </>
                ),
              },
              { key: "ahora", header: formatMonthLabel(latest.month), className: "whitespace-nowrap", cell: (r) => <span className="font-semibold">{cell(latest, r.key, r.decimals)}</span> },
              { key: "antes", header: yearBefore ? formatMonthLabel(yearBefore.month) : "Un año antes", className: "whitespace-nowrap", cell: (r) => cell(yearBefore, r.key, r.decimals) },
              { key: "sistema", header: "Sistema", className: "whitespace-nowrap", cell: (r) => cell(system, r.key, r.decimals) },
            ]}
          />
          <HowItWorks>El ROE y el ROA del BCRA son del banco solo y no coinciden con los de la sociedad que cotiza. Sistema: el mismo mes.</HowItWorks>
        </div>
        <AfterPaint fallback={<div className="min-h-72" />}>
          <div className="flex min-w-0 flex-col">
            <h4 className="mb-2 text-[0.8125rem] font-medium text-[var(--ink-primary)]">Mora del sector privado</h4>
            <TrendBlock
              rows={months.map((m) => ({ date: `${m.month}-01`, values: { banco: m.irregularPct, sistema: system13.get(m.month) ?? null } }))}
              series={[
                { key: "banco", label: "Este banco", color: MAIN_COLOR },
                { key: "sistema", label: "Sistema", color: REFERENCE_COLOR },
              ]}
              frequency="M"
              dateTick={(date) => formatMonthLabel(date.slice(0, 7))}
              summary={`Mora de ${name} y del sistema en los últimos 13 meses.`}
              caption="Mora del sector privado, en % de los préstamos"
              format={(v) => formatPct(v, 1)}
              tick={pctTick}
              min={0}
              height="min-h-56"
            />
          </div>
        </AfterPaint>
      </div>
    </MacroCard>
  );
}
