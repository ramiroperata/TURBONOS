"use client";

import { useState } from "react";
import type { ResultChange, ResultRow } from "@/engine/equity/companyResults";
import { companyResults, trailingSeries } from "@/engine/equity/companyResults";
import { fundamentalYearBefore, type CompanyAccounts, type FlowKey } from "@/engine/equity/fundamentals";
import { yearBefore } from "@/engine/issuerCredit";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import type { EquityModel } from "@/types/equityData";
import { AfterPaint } from "../../AfterPaint";
import { CardNote, DataTable, MacroCard, MAIN_COLOR, Segmented, SignedNumber } from "../../macro/parts";
import { HowItWorks, plainTick, TrendBlock } from "../../macro/TrendBlock";
import { amountUnit, closeMonthText, monthYear, NO_DATA, timesText, type AmountUnit } from "./companyFormat";
import { SourceLink } from "./companyParts";

/** `isNeutral`: que suba no es ni bueno ni malo, y el color lo diría. */
export function ChangeText({ change, isNeutral = false }: { change: ResultChange; isNeutral?: boolean }) {
  if (!change) return <>—</>;
  if (change.kind === "sign") return <span className="font-sans text-xs text-[var(--ink-secondary)]">{change.text}</span>;
  if (change.kind === "veces") return <>× {formatNumberAR(change.value, 0)}</>;
  const suffix = change.kind === "points" ? " pp" : "%";
  if (isNeutral) return <>{change.value > 0 ? "+" : ""}{formatNumberAR(change.value, 1)}{suffix}</>;
  return <SignedNumber value={change.value} decimals={1} suffix={suffix} />;
}

const valueText = (value: number | null, { unit }: ResultRow, amounts: AmountUnit) =>
  value === null ? NO_DATA : unit === "amount" ? amounts.text(value) : unit === "times" ? timesText(value) : formatPct(value, 1);

/** Los totales de 12 meses en cada trimestre: se ve si la empresa crece sin el salto de cada estación. */
function Evolution({ data, model, ipcMonth }: { data: CompanyAccounts; model: EquityModel; ipcMonth: string | null }) {
  const [chosen, setChosen] = useState<FlowKey | null>(null);
  const series = trailingSeries(data, model);
  const shown = series.find((s) => s.key === chosen) ?? series[0];
  const base = data.latest!.base;
  if (!shown) {
    return <p className="text-[0.8125rem] text-[var(--ink-secondary)]">Todavía no hay tres trimestres seguidos en la misma moneda para dibujar la evolución.</p>;
  }
  const unit = amountUnit(base, ipcMonth, shown.points.map((p) => p.value));
  return (
    <div className="flex min-w-0 flex-col">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-[0.8125rem] font-medium text-[var(--ink-primary)]">
          {shown.label}, 12 meses a cada cierre <span className="font-normal text-[var(--ink-secondary)]">({unit.short})</span>
        </h4>
        {series.length > 1 && (
          <Segmented label="Qué se dibuja" options={series.map((s) => ({ value: s.key, label: SHORT[s.key] }))} value={shown.key} onChange={setChosen} />
        )}
      </div>
      <TrendBlock
        rows={shown.points.map((p) => ({ date: p.closeISO, values: { valor: p.value === null ? null : unit.scale(p.value) } }))}
        series={[{ key: "valor", label: shown.label, color: MAIN_COLOR, mark: "bar" }]}
        frequency="M"
        dateLabel={closeMonthText}
        dateTick={closeMonthText}
        summary={`${shown.label} de los últimos 12 meses en cada cierre trimestral, en ${unit.label}.`}
        caption={`${shown.label} de 12 meses, en ${unit.label}`}
        format={(v) => formatNumberAR(v, Math.abs(v) >= 1000 ? 0 : 1)}
        tick={plainTick}
        height="min-h-56"
      />
      {shown.points.some((p) => p.value === null) && <CardNote>Sin barra: falta algún balance para sumar los cuatro trimestres.</CardNote>}
    </div>
  );
}

const SHORT: Record<FlowKey, string> = { revenue: "Ventas", ebitda: "EBITDA", operatingResult: "Operativo", netIncomeOwners: "Resultado", operatingCashFlow: "Flujo" };

export function ResultsCard({
  data,
  model,
  isConverted = false,
  className,
}: {
  data: CompanyAccounts;
  model: EquityModel;
  /** La empresa lleva sus cuentas en otra moneda y acá van pasadas a dólares. */
  isConverted?: boolean;
  className?: string;
}) {
  const { latest } = data;
  if (!latest) return null;
  const rows = companyResults(data, model);
  const ipcMonth = latest.base === "ARS" ? data.ipcMonth : null;
  const unit = amountUnit(latest.base, ipcMonth, rows.flatMap((r) => (r.unit === "amount" ? [r.now, r.before] : [])));
  const before = fundamentalYearBefore(data);
  return (
    <MacroCard
      id="ficha-resultados"
      title="Resultados de 12 meses"
      note={
        <>
          {latest.base === "ARS"
            ? `En ${unit.label}: las variaciones son reales, sin la inflación.`
            : isConverted
              ? `En ${unit.label}, al dólar promedio de cada período.`
              : `En ${unit.label}, la moneda en la que la empresa lleva sus cuentas.`}{" "}
          <SourceLink href={latest.filing.url}>Balance al {formatDateAR(latest.closeISO)}</SourceLink>
        </>
      }
      className={className}
    >
      <div className="grid gap-x-8 gap-y-5 @4xl:grid-cols-2">
        <div className="min-w-0">
          <DataTable
            caption="Resultados de los últimos 12 meses contra un año antes"
            rows={rows}
            rowKey={(r) => r.key}
            columns={[
              { key: "renglon", header: "12 meses a", align: "left", cell: (r) => r.label },
              { key: "ahora", header: closeMonthText(latest.closeISO), className: "whitespace-nowrap", cell: (r) => <span className="font-semibold">{valueText(r.now, r, unit)}</span> },
              { key: "antes", header: closeMonthText(before?.closeISO ?? yearBefore(latest.closeISO)), className: "whitespace-nowrap", cell: (r) => valueText(r.before, r, unit) },
              { key: "cambio", header: "Variación", cell: (r) => <ChangeText change={r.change} /> },
            ]}
          />
          <HowItWorks>
            {!before && latest.base === "USD" && data.points.some((p) => p.base === "ARS")
              ? "La empresa pasó a llevar sus cuentas en dólares: los balances anteriores, en pesos, no se comparan. "
              : ""}
            {model === "inmobiliaria" && "El EBITDA y el resultado incluyen el cambio de valor de campos e inmuebles, que no es caja. "}
            {model === "banco"
              ? "ROE y ROA son de la sociedad que cotiza, sobre el patrimonio y el activo promedio de los 12 meses."
              : "Cada total suma los últimos cuatro trimestres. ROE: resultado de los accionistas sobre su patrimonio promedio."}
            {ipcMonth ? ` Todo está llevado con el IPC a pesos de ${monthYear(ipcMonth)}: son números reales.` : ""}
          </HowItWorks>
        </div>
        <AfterPaint fallback={<div className="min-h-72" />}>
          <Evolution data={data} model={model} ipcMonth={ipcMonth} />
        </AfterPaint>
      </div>
    </MacroCard>
  );
}
