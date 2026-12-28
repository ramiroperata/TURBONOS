"use client";

import type { ReactNode } from "react";
import type { CapitalStructure } from "@/engine/equity/capitalStructure";
import { buildFreeCashFlow, buildRoic, FREE_CASH_FLOW_GAPS, hasFreeCashFlow, ROIC_GAPS, type FreeCashFlow } from "@/engine/equity/freeCashFlow";
import { fundamentalYearBefore, type CompanyAccounts } from "@/engine/equity/fundamentals";
import { equityClaims } from "@/engine/equity/reverseDcf";
import { yearBefore } from "@/engine/issuerCredit";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import type { EquityModel } from "@/types/equityData";
import { AfterPaint } from "../../AfterPaint";
import { CardNote, DataTable, MacroCard, MAIN_COLOR } from "../../macro/parts";
import { HowItWorks, plainTick, TrendBlock } from "../../macro/TrendBlock";
import { amountUnit, closeMonthText, moneyText, NO_DATA, type AmountUnit } from "./companyFormat";
import { SourceLink } from "./companyParts";

interface CashFlowProps {
  data: CompanyAccounts;
  model: EquityModel;
  className?: string;
}

interface Row {
  key: string;
  label: string;
  hint?: string;
  now: string;
  before: string;
  isStrong?: boolean;
}

/** Un cierre contra el de un año antes, con el motivo o la cuenta debajo de cada nombre. */
function YearTable({ data, caption, rows }: { data: CompanyAccounts; caption: string; rows: readonly Row[] }) {
  const closeISO = data.latest!.closeISO;
  return (
    <DataTable
      caption={caption}
      rows={rows}
      rowKey={(r) => r.key}
      columns={[
        {
          key: "renglon",
          header: "12 meses a",
          align: "left",
          cell: (r) => (
            <>
              <span className={r.isStrong ? "font-semibold" : undefined}>{r.label}</span>
              {r.hint && <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{r.hint}</span>}
            </>
          ),
        },
        { key: "ahora", header: closeMonthText(closeISO), className: "whitespace-nowrap", cell: (r) => <span className={r.isStrong ? "font-semibold" : undefined}>{r.now}</span> },
        { key: "antes", header: closeMonthText(fundamentalYearBefore(data)?.closeISO ?? yearBefore(closeISO)), className: "whitespace-nowrap", cell: (r) => r.before },
      ]}
    />
  );
}

const Plain = ({ children }: { children: ReactNode }) => <p className="text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{children}</p>;

const pctText = (value: number | null | undefined) => (value == null ? NO_DATA : formatPct(value, 1));
/** Lo que se resta va con el signo a la vista. */
const minusText = (value: number | null | undefined, unit: AmountUnit) => (value == null ? NO_DATA : value === 0 ? unit.text(0) : unit.text(-value));

/** Con menos cierres no se ve una evolución. */
const MIN_BARS = 4;

/** Del flujo operativo a la caja que queda después de invertir. */
export function FreeCashFlowCard({ data, model, structure, className }: CashFlowProps & { structure: CapitalStructure | null }) {
  const { latest } = data;
  if (!latest || !hasFreeCashFlow(model)) return null;
  const report = buildFreeCashFlow(data, model);
  const title = "Inversión y flujo de caja libre";
  if (!report) {
    return (
      <MacroCard id="ficha-flujo-libre" title={title} note="No se calcula para esta empresa." className={className}>
        <Plain>{data.issuer.noFreeCashFlow}</Plain>
      </MacroCard>
    );
  }
  const { now, yearBefore: before, history } = report;
  const amounts = [now, before].flatMap((f) => (f ? [f.operatingCashFlow, f.capex, f.interestInFinancing, f.value, f.stockCompensation] : []));
  const unit = amountUnit(latest.base, latest.base === "ARS" ? data.ipcMonth : null, amounts);
  const both = (read: (f: FreeCashFlow) => string) => ({ now: read(now), before: before ? read(before) : NO_DATA });
  const hasInterest = [now, before].some((f) => f && f.interestInFinancing !== 0);
  const hasStock = [now, before].some((f) => f && !!f.stockCompensation);
  const claims = structure && equityClaims(structure);
  const rows: Row[] = [
    { key: "operativo", label: "Flujo operativo", ...both((f) => unit.text(f.operatingCashFlow)) },
    { key: "inversion", label: "− Inversión", hint: "compra de bienes de uso e intangibles", ...both((f) => minusText(f.capex, unit)) },
    ...(hasInterest ? [{ key: "intereses", label: "− Intereses pagados", hint: "la empresa los pone en financiación, no en el flujo operativo", ...both((f) => minusText(f.interestInFinancing, unit)) }] : []),
    { key: "libre", label: "= Flujo de caja libre", hint: now.gap ? FREE_CASH_FLOW_GAPS[now.gap] : undefined, isStrong: true, ...both((f) => unit.text(f.value)) },
    { key: "inversion-ventas", label: "Inversión / ventas", ...both((f) => pctText(f.capexToSalesPct)) },
    { key: "libre-ventas", label: "Flujo libre / ventas", ...both((f) => pctText(f.marginPct)) },
    ...(claims && now.value !== null
      ? [{ key: "rendimiento", label: "Flujo libre / valor de mercado", hint: "con el precio de hoy; el valor suma la parte de los socios y las preferidas", now: pctText((now.value / claims) * 100), before: "—" }]
      : []),
    ...(hasStock ? [{ key: "acciones", label: "Pagos con acciones", hint: "no salen de la caja: el flujo libre no los resta", ...both((f) => unit.text(f.stockCompensation)) }] : []),
  ];
  const hasChart = history.length >= MIN_BARS;
  return (
    <MacroCard
      id="ficha-flujo-libre"
      title={title}
      note={
        <>
          En {unit.label}. <SourceLink href={latest.filing.url}>Balance al {formatDateAR(latest.closeISO)}</SourceLink>
        </>
      }
      className={className}
    >
      <div className={`grid gap-x-8 gap-y-5 ${hasChart ? "@4xl:grid-cols-2" : ""}`}>
        <div className="min-w-0">
          <YearTable data={data} caption="Del flujo operativo al flujo de caja libre, contra un año antes" rows={rows} />
          <HowItWorks>
            Es la caja que deja el negocio después de invertir: con eso paga deuda, dividendos y recompras. Un flujo libre negativo puede ser una empresa que invierte para crecer. No cuenta la compra de otras
            empresas; sí la de equipos para alquilar y la de licencias, como las de telefonía. Con normas internacionales, los alquileres se pagan en financiación y tampoco se restan.
            {model === "inmobiliaria" && " La inversión incluye la de las propiedades que alquila o vende."}
          </HowItWorks>
        </div>
        {hasChart && (
          <AfterPaint fallback={<div className="min-h-64" />}>
            <div className="flex min-w-0 flex-col">
              <h4 className="mb-2 text-[0.8125rem] font-medium text-[var(--ink-primary)]">
                Flujo libre, 12 meses a cada cierre <span className="font-normal text-[var(--ink-secondary)]">({unit.short})</span>
              </h4>
              <TrendBlock
                rows={history.map((p) => ({ date: p.closeISO, values: { libre: unit.scale(p.value) } }))}
                series={[{ key: "libre", label: "Flujo de caja libre", color: MAIN_COLOR, mark: "bar" }]}
                frequency="M"
                dateLabel={closeMonthText}
                dateTick={closeMonthText}
                summary={`Flujo de caja libre de los últimos 12 meses en cada cierre, en ${unit.label}.`}
                caption={`Flujo de caja libre de 12 meses, en ${unit.label}`}
                format={(v) => formatNumberAR(v, Math.abs(v) >= 1000 ? 0 : 1)}
                tick={plainTick}
                height="min-h-56"
              />
            </div>
          </AfterPaint>
        )}
      </div>
    </MacroCard>
  );
}

/** Cuánto gana el negocio sobre toda la plata que usa, propia y prestada. */
export function RoicCard({ data, model, className }: CashFlowProps) {
  const roic = buildRoic(data, model);
  if (!roic || !data.latest) return null;
  const { now, yearBefore: before } = roic;
  const { base } = data.latest;
  const rows: Row[] = [
    { key: "roic", label: base === "ARS" ? "ROIC real" : "ROIC", hint: now.gap ? ROIC_GAPS[now.gap] : "resultado operativo menos impuestos ÷ capital invertido promedio", now: pctText(now.roicPct), before: pctText(before?.roicPct), isStrong: true },
    { key: "antes-impuestos", label: "Antes de impuestos", now: pctText(now.preTaxPct), before: pctText(before?.preTaxPct) },
    { key: "impuesto", label: "Tasa de impuesto", hint: "la del balance: impuesto ÷ resultado antes de impuestos", now: pctText(now.taxRatePct), before: pctText(before?.taxRatePct) },
    { key: "capital", label: "Capital invertido promedio", hint: "patrimonio + deuda − caja e inversiones corrientes", now: moneyText(now.investedCapital, base), before: moneyText(before?.investedCapital ?? null, base) },
  ];
  return (
    <MacroCard id="ficha-roic" title="Rendimiento del capital invertido" note={`Con el balance al ${formatDateAR(now.closeISO)} y el de un año antes.`} className={className}>
      <YearTable data={data} caption="Rendimiento del capital invertido contra un año antes" rows={rows} />
      {data.latest.associates != null && <CardNote>El capital no cuenta sus participaciones en empresas que no controla, a valor del último balance.</CardNote>}
      <HowItWorks>
        A diferencia del ROE, no depende de cuánta deuda tiene: mide el negocio. {base === "ARS" && "Es real: los balances ya descuentan la inflación, y no se compara con uno nominal. "}
        {model === "inmobiliaria" && "El resultado operativo incluye el cambio de valor de campos e inmuebles, que no es caja. "}
        El de un año antes necesita también el balance de dos años antes.
      </HowItWorks>
    </MacroCard>
  );
}
