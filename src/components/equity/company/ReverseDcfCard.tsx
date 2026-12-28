"use client";

import { useState } from "react";
import type { CapitalStructure } from "@/engine/equity/capitalStructure";
import { FREE_CASH_FLOW_GAPS, buildFreeCashFlow, hasFreeCashFlow } from "@/engine/equity/freeCashFlow";
import { yearGrowthPct, type CompanyAccounts } from "@/engine/equity/fundamentals";
import { equityClaims, impliedGrowth, impliedGrowthGrid, isValidTerms, MAX_GROWTH_PCT, MIN_GROWTH_PCT, startingTerms, type DcfTerms, type ImpliedGrowth } from "@/engine/equity/reverseDcf";
import { formatDateAR, formatPct } from "@/lib/format";
import type { EquityModel } from "@/types/equityData";
import { CardNote, DataTable, Figures, MacroCard } from "../../macro/parts";
import { HowItWorks } from "../../macro/TrendBlock";
import { NumericInput } from "../../NumericInput";
import { amountUnit, moneyText, NO_DATA, priceNote } from "./companyFormat";

const growthText = (growth: ImpliedGrowth | null): string =>
  growth === null ? "—" : growth.kind === "valor" ? formatPct(growth.growthPct, 1) : growth.kind === "mas" ? `más de ${formatPct(MAX_GROWTH_PCT, 0)}` : `menos de ${formatPct(MIN_GROWTH_PCT, 0)}`;

function Field({ id, label, hint, ...input }: { id: string; label: string; hint: string } & Pick<Parameters<typeof NumericInput>[0], "value" | "onChange" | "min" | "max" | "decimals" | "suffix" | "allowEmpty" | "thousands" | "placeholder">) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-[0.8125rem] text-[var(--ink-secondary)]">
        {label}
      </label>
      <div className="my-1">
        <NumericInput id={id} comma {...input} className={`py-1.5 pl-2 text-sm ${input.suffix ? "pr-7" : "pr-2"}`} />
      </div>
      <p className="text-xs leading-snug text-[var(--ink-secondary)]">{hint}</p>
    </div>
  );
}

/** Qué crecimiento del flujo libre hace falta para que el precio de hoy cierre. Los supuestos los pone quien mira. */
export function ReverseDcfCard({ structure, accounts, model, isLocal, className }: { structure: CapitalStructure; accounts: CompanyAccounts; model: EquityModel; isLocal: boolean; className?: string }) {
  const { base, ipcMonth, closeISO } = structure;
  const start = startingTerms(base, isLocal);
  const [terms, setTerms] = useState<DcfTerms>(start);
  /** Flujo de partida cargado a mano, en millones. undefined: va el de los últimos 12 meses. */
  const [ownFlow, setOwnFlow] = useState<number | undefined>(undefined);
  if (!hasFreeCashFlow(model)) return null;

  const title = "Qué crecimiento supone el precio";
  const report = buildFreeCashFlow(accounts, model);
  if (!report) {
    return (
      <MacroCard id="ficha-dcf-inverso" title={title} note="No se calcula para esta empresa." className={className}>
        <p className="text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{accounts.issuer.noFreeCashFlow}</p>
      </MacroCard>
    );
  }
  const { now } = report;
  const value = equityClaims(structure);
  const flow = ownFlow ?? now.value;
  const unit = amountUnit(base, ipcMonth, [now.value ?? now.operatingCashFlow, ownFlow ?? null]);
  const toMillions = 1 / unit.scale(1);
  const isReal = base === "ARS";
  const implied = impliedGrowth(value, flow, terms);
  const grid = impliedGrowthGrid(value, flow, terms);
  const salesGrowth = yearGrowthPct(accounts, "revenue");
  const isChanged = ownFlow !== undefined || (Object.keys(start) as Array<keyof DcfTerms>).some((key) => terms[key] !== start[key]);
  const missing =
    value === null
      ? "Falta el valor de mercado: sin precio no hay nada que explicar."
      : flow === null
        ? `${FREE_CASH_FLOW_GAPS[now.gap!]} Podés cargar un flujo de partida.`
        : flow <= 0
          ? `El flujo libre de los últimos 12 meses es negativo (${moneyText(flow, base)}): ningún crecimiento lo convierte en el precio de hoy. Podés cargar el flujo de un año normal.`
          : !isValidTerms(terms)
            ? "La tasa de descuento tiene que superar por al menos un punto al crecimiento final."
            : null;
  const set = (key: keyof DcfTerms) => (next: number | undefined) => next !== undefined && setTerms((old) => ({ ...old, [key]: next }));
  const real = isReal ? " real" : "";
  return (
    <MacroCard
      id="ficha-dcf-inverso"
      title={title}
      note={`DCF inverso. ${priceNote(structure)} y flujo libre de 12 meses al ${formatDateAR(closeISO)}. ${isReal ? "Todo real, por encima de la inflación." : "En dólares, con inflación."}`}
      controls={
        isChanged && (
          <button
            type="button"
            onClick={() => {
              setTerms(start);
              setOwnFlow(undefined);
            }}
            className="inline-flex min-h-8 cursor-pointer items-center text-[0.8125rem] text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
          >
            Volver al inicio
          </button>
        )
      }
      className={className}
    >
      <div className="grid gap-x-8 gap-y-5 @4xl:grid-cols-2">
        <div className="min-w-0">
          <div className="mb-4 grid grid-cols-2 gap-x-4 gap-y-3">
            <Field id="dcf-tasa" label={`Tasa de descuento${real}`} hint="lo que le pedís por año a la acción" value={terms.discountPct} onChange={set("discountPct")} min={1} max={60} decimals={2} suffix="%" />
            <Field id="dcf-final" label={`Crecimiento final${real}`} hint={`por año, después del año ${terms.years}`} value={terms.terminalPct} onChange={set("terminalPct")} min={-10} max={20} decimals={2} suffix="%" />
            <Field id="dcf-anios" label="Años de crecimiento" hint="los que dura el que se busca" value={terms.years} onChange={(v) => set("years")(v === undefined ? v : Math.round(v))} min={1} max={30} decimals={0} />
            <Field
              id="dcf-flujo"
              label={`Flujo de partida, ${unit.short}`}
              hint={ownFlow === undefined ? "flujo libre de los últimos 12 meses" : "cargado por vos"}
              value={flow === null ? undefined : unit.scale(flow)}
              onChange={(v) => setOwnFlow(v === undefined ? undefined : v * toMillions)}
              decimals={unit.scale(Math.abs(flow ?? 0)) >= 1000 ? 0 : 2}
              thousands
              allowEmpty
              placeholder={NO_DATA}
            />
          </div>
          <p className="text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">Los supuestos son un punto de partida, no un dato: cambialos por los tuyos.</p>
        </div>
        <div className="min-w-0" aria-live="polite">
          {missing ? (
            <p className="text-[0.8125rem] leading-snug text-[var(--ink-primary)]">{missing}</p>
          ) : (
            <>
              <Figures
                items={[
                  { label: `Crecimiento${real} que supone`, value: growthText(implied), hint: `por año, durante ${terms.years} ${terms.years === 1 ? "año" : "años"}` },
                  ...(implied?.kind === "valor" ? [{ label: "Valor que viene después", value: formatPct(implied.terminalSharePct, 0), hint: `del total, posterior al año ${terms.years}` }] : []),
                  { label: `Ventas, último año${real}`, value: salesGrowth === null ? NO_DATA : formatPct(salesGrowth, 1), hint: "12 meses contra los 12 anteriores" },
                ]}
              />
              <DataTable
                caption="Crecimiento que supone el precio según la tasa de descuento y el crecimiento final"
                rows={grid.rows}
                rowKey={(r) => String(r.discountPct)}
                columns={[
                  { key: "tasa", header: "Tasa \\ final", align: "left", cell: (r) => formatPct(r.discountPct, 1) },
                  ...grid.terminals.map((terminal, i) => ({
                    key: `final-${i}`,
                    header: formatPct(terminal, 1),
                    className: "whitespace-nowrap",
                    cell: (r: (typeof grid.rows)[number]) => <span className={i === 2 && r.discountPct === terms.discountPct ? "font-semibold underline decoration-[var(--border-strong)] underline-offset-4" : undefined}>{growthText(r.cells[i])}</span>,
                  })),
                ]}
              />
            </>
          )}
        </div>
      </div>
      {now.stockCompensation !== null && now.value !== null && now.value > 0 && now.stockCompensation > now.value * 0.1 && (
        <CardNote>El flujo libre no resta {moneyText(now.stockCompensation, base)} de pagos con acciones: si los contás como un gasto, el crecimiento que supone el precio es mayor.</CardNote>
      )}
      <HowItWorks>
        Busca el crecimiento anual del flujo libre que hace que los flujos futuros, descontados, sumen el valor de mercado ({moneyText(value, base)}, con la parte de los socios de las controladas y las
        preferidas). No dice si se va a cumplir ni cuánto vale la empresa. Es sensible al flujo de partida: un año con mucha inversión o con cobros extraordinarios cambia la respuesta.
        {isReal && " El flujo va en pesos del último IPC publicado y el precio es el de hoy."}
        {" "}Las filas de la tabla mueven la tasa de a un punto, y las columnas, el crecimiento final de a medio.
      </HowItWorks>
    </MacroCard>
  );
}
