"use client";

import { nextBalance } from "@/engine/calendar/balanceDeadline";
import { balanceChanges, type BalanceChange } from "@/engine/equity/balanceChanges";
import { fundamentalYearBefore } from "@/engine/equity/fundamentals";
import { nextEvents, type DueBalance, type NextEvent } from "@/engine/equity/nextEvents";
import type { CompanyData } from "@/lib/equity/companyData";
import { formatDateAR, formatPct } from "@/lib/format";
import { EmptyChart, MacroCard } from "../../macro/parts";
import { HowItWorks } from "../../macro/TrendBlock";
import { RetryNotice } from "../equityParts";
import { closeMonthText, moneyText, timesText } from "./companyFormat";
import { SourceLink } from "./companyParts";
import { ChangeText } from "./ResultsCard";
import type { CompanyView } from "./useCompanyView";

/** El balance que falta presentar, con el plazo de la CNV o de la SEC. */
export function dueBalanceOf(data: CompanyData | null): DueBalance | null {
  if (data?.us) return data.us.nextBalance;
  const credit = data?.credit;
  return credit?.latest ? nextBalance(credit.latest.closeISO, credit.issuer.fiscalYearEndMonth) : null;
}

const eventText = ({ kind, date, closeISO, isLate, isEstimated }: NextEvent) => {
  if (kind === "ex") return `El ${formatDateAR(date)} empieza a operar sin el dividendo.`;
  if (kind === "payment") return `El ${formatDateAR(date)} paga un dividendo.`;
  const [balance, office] = [`balance al ${formatDateAR(closeISO!)}`, isEstimated ? "la SEC" : "la CNV"];
  if (isLate) return `El plazo de ${office} para el ${balance} venció el ${formatDateAR(date)} y todavía no está cargado acá.`;
  return isEstimated ? `El plazo de ${office} para el balance que cierra cerca del ${formatDateAR(closeISO!)} vence alrededor del ${formatDateAR(date)}.` : `El plazo de ${office} para el ${balance} vence el ${formatDateAR(date)}. La empresa puede presentarlo antes.`;
};

/** Lo próximo que se sabe, con la fuente si es un aviso. */
export function NextEventLines({ data, sessionISO, max = 2, title }: { data: CompanyData | null; sessionISO: string; max?: number; title?: string }) {
  const events = nextEvents({ sessionISO, notices: data?.dividends?.notices ?? [], balance: dueBalanceOf(data) }).slice(0, max);
  if (events.length === 0) return null;
  return (
    <>
      {title && <h4 className="mt-3 text-[0.8125rem] font-medium text-[var(--ink-secondary)]">{title}</h4>}
      {events.map((e) => (
        <p key={`${e.kind}-${e.date}`} className="mt-1 text-pretty text-[0.8125rem] leading-snug text-[var(--ink-primary)]">
          {eventText(e)} {e.url && <SourceLink href={e.url}>Aviso</SourceLink>}
        </p>
      ))}
    </>
  );
}

/** Qué cambió en el último balance, contra un año antes, y qué viene. */
export function BalanceChangesCard({ view, sessionISO, className }: { view: CompanyView; sessionISO: string; className?: string }) {
  const { accounts, company, model } = view;
  const latest = accounts?.latest ?? null;
  const title = "Qué cambió en el último balance";
  if (!accounts || !latest) {
    return (
      <MacroCard id="ficha-cambios" title={title} note="Contra un año antes." className={className}>
        {company.status === "error" ? <RetryNotice text="No llegaron los balances." onRetry={company.refresh} /> : <EmptyChart text="Cargando los balances…" />}
      </MacroCard>
    );
  }
  const rows = balanceChanges(accounts, model);
  const before = fundamentalYearBefore(accounts);
  const text = (value: number | null, { unit }: BalanceChange) => (value === null ? "sin dato" : unit === "amount" ? moneyText(value, latest.base) : unit === "times" ? timesText(value) : formatPct(value, 1));
  return (
    <MacroCard
      id="ficha-cambios"
      title={title}
      note={
        <>
          12 meses a {closeMonthText(latest.closeISO)}
          {before && ` contra 12 meses a ${closeMonthText(before.closeISO)}`}
          {latest.base === "ARS" ? ", sin la inflación" : ", en dólares"}. <SourceLink href={latest.filing.url}>Balance al {formatDateAR(latest.closeISO)}</SourceLink>
        </>
      }
      className={className}
    >
      {rows.length === 0 ? (
        <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
          {accounts.points.some((p) => p.base !== latest.base) ? "La empresa cambió la moneda de sus cuentas: no se compara con el año anterior." : company.data?.us?.foreign
              ? "Yahoo no trae los 12 meses de un año antes. La comparación por ejercicio está en Resultados y caja, en los estados anuales."
              : "Falta el balance de un año antes para comparar."}
        </p>
      ) : (
        <ul className="divide-y divide-[var(--border-hairline)]">
          {rows.map((r) => (
            <li key={r.key} className="flex items-baseline justify-between gap-3 py-2 text-[0.8125rem]">
              <span className="min-w-0 text-[var(--ink-primary)]">
                {r.label}
                <span className="block text-xs tabular-nums text-[var(--ink-secondary)]">
                  {text(r.before, r)} → {text(r.now, r)}
                </span>
              </span>
              <span className="shrink-0 text-right font-mono tabular-nums">
                <ChangeText change={r.change} isNeutral={r.key === "netDebt"} />
              </span>
            </li>
          ))}
        </ul>
      )}
      <NextEventLines data={company.data} sessionISO={sessionISO} title="Lo que viene" />
      {rows.some((r) => r.key === "netDebt") && <HowItWorks>La deuda neta es el saldo al cierre: deuda financiera menos caja e inversiones corrientes.</HowItWorks>}
    </MacroCard>
  );
}
