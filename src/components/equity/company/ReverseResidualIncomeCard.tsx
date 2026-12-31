"use client";

import { useState } from "react";
import { returnOnEquityPct } from "@/engine/equity/bankMetrics";
import type { CapitalStructure } from "@/engine/equity/capitalStructure";
import type { CompanyAccounts } from "@/engine/equity/fundamentals";
import {
  hasResidualIncome,
  impliedRoe,
  impliedRoeGrid,
  isValidRimTerms,
  MAX_ROE_PCT,
  MIN_ROE_PCT,
  startingRimTerms,
  type ImpliedRoe,
  type RimTerms,
} from "@/engine/equity/reverseResidualIncome";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import type { EquityModel } from "@/types/equityData";
import { DataTable, Figures, MacroCard } from "../../macro/parts";
import { HowItWorks } from "../../macro/TrendBlock";
import { NumericInput } from "../../NumericInput";
import { moneyText, NO_DATA, priceNote } from "./companyFormat";

const roeText = (roe: ImpliedRoe | null): string =>
  roe === null ? "—" : roe.kind === "valor" ? formatPct(roe.roePct, 1) : roe.kind === "mas" ? `más de ${formatPct(MAX_ROE_PCT, 0)}` : `menos de ${formatPct(MIN_ROE_PCT, 0)}`;

const signedPp = (value: number): string => {
  const rounded = Number(value.toFixed(1));
  if (rounded === 0) return "0,0 pp";
  return `${rounded > 0 ? "+" : "−"}${formatNumberAR(Math.abs(rounded), 1)} pp`;
};

function Field({
  id,
  label,
  hint,
  ...input
}: { id: string; label: string; hint: string } & Pick<Parameters<typeof NumericInput>[0], "value" | "onChange" | "min" | "max" | "decimals" | "suffix">) {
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

/** Qué ROE sostenido hace que el patrimonio más el ingreso residual descontado igualen el valor de mercado. */
export function ReverseResidualIncomeCard({
  structure,
  accounts,
  model,
  isLocal,
  className,
}: {
  structure: CapitalStructure;
  accounts: CompanyAccounts;
  model: EquityModel;
  isLocal: boolean;
  className?: string;
}) {
  const { base, closeISO, marketCap } = structure;
  const start = startingRimTerms(base, isLocal);
  const [terms, setTerms] = useState<RimTerms>(() => startingRimTerms(base, isLocal));
  if (!hasResidualIncome(model)) return null;

  const bookEquity = accounts.latest?.equityOwners ?? null;
  const currentRoe = returnOnEquityPct(accounts);
  const implied = impliedRoe(marketCap, bookEquity, terms);
  const grid = impliedRoeGrid(marketCap, bookEquity, terms);
  const isReal = base === "ARS";
  const real = isReal ? " real" : "";
  const isChanged = (Object.keys(start) as Array<keyof RimTerms>).some((key) => terms[key] !== start[key]);

  const missing =
    marketCap === null
      ? "Falta el valor de mercado: sin precio no hay nada que explicar."
      : bookEquity === null
        ? "Falta el patrimonio atribuible a los accionistas en el último balance."
        : bookEquity <= 0
          ? `El patrimonio atribuible a los accionistas no es positivo (${moneyText(bookEquity, base)}): no se puede aplicar el modelo de ingreso residual.`
          : !isValidRimTerms(terms)
            ? "La tasa de descuento tiene que superar por al menos un punto al crecimiento final."
            : null;

  const set = (key: keyof RimTerms) => (next: number | undefined) => next !== undefined && setTerms((old) => ({ ...old, [key]: next }));

  return (
    <MacroCard
      id="ficha-ingreso-residual"
      title="Qué ROE supone el precio"
      note={`Ingreso residual inverso. ${priceNote(structure)} y patrimonio al ${formatDateAR(closeISO)}. ${isReal ? "Todo real, por encima de la inflación." : "En dólares, con inflación."}`}
      controls={
        isChanged && (
          <button
            type="button"
            onClick={() => setTerms(start)}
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
            <Field id="rim-tasa" label={`Tasa de descuento${real}`} hint="lo que le pedís por año al capital propio" value={terms.discountPct} onChange={set("discountPct")} min={1} max={60} decimals={2} suffix="%" />
            <Field id="rim-final" label={`Crecimiento final${real}`} hint={`tope por año, después del año ${terms.years}`} value={terms.terminalPct} onChange={set("terminalPct")} min={0} max={20} decimals={2} suffix="%" />
            <Field id="rim-anios" label="Años de reinversión" hint="etapa explícita antes de la perpetuidad" value={terms.years} onChange={(v) => set("years")(v === undefined ? v : Math.round(v))} min={1} max={30} decimals={0} />
            <Field id="rim-reparto" label="Reparto de ganancias" hint="dividendos y recompras sobre el resultado" value={terms.payoutPct} onChange={(v) => set("payoutPct")(v === undefined ? v : Math.round(v))} min={0} max={100} decimals={0} suffix="%" />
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
                  { label: `ROE${real} que supone`, value: roeText(implied), hint: `sostenido sobre el patrimonio` },
                  ...(implied?.kind === "valor"
                    ? [
                        { label: "Spread sobre la tasa", value: signedPp(implied.excessSpreadPct), hint: "ROE implícito menos tasa de descuento" },
                        { label: "Valor que viene después", value: formatPct(implied.terminalSharePct, 0), hint: `posterior al año ${terms.years}` },
                      ]
                    : []),
                  { label: `ROE${real}, últimos 12 meses`, value: currentRoe === null ? NO_DATA : formatPct(currentRoe, 1), hint: "ganancia sobre patrimonio promedio" },
                ]}
              />
              <DataTable
                caption="ROE que supone el precio según la tasa de descuento y el crecimiento final"
                rows={grid.rows}
                rowKey={(r) => String(r.discountPct)}
                columns={[
                  { key: "tasa", header: "Tasa \\ final", align: "left", cell: (r) => formatPct(r.discountPct, 1) },
                  ...grid.terminals.map((terminal, i) => ({
                    key: `final-${i}`,
                    header: terminal < 0 ? "—" : formatPct(terminal, 1),
                    className: "whitespace-nowrap",
                    cell: (r: (typeof grid.rows)[number]) => (
                      <span className={i === 2 && r.discountPct === terms.discountPct ? "font-semibold underline decoration-[var(--border-strong)] underline-offset-4" : undefined}>{roeText(r.cells[i])}</span>
                    ),
                  })),
                ]}
              />
            </>
          )}
        </div>
      </div>
      <HowItWorks>
        En un banco o una aseguradora los depósitos y la caja son parte del negocio, por lo que no se usa flujo libre sino ingreso residual: busca qué ROE sostenido hace que el patrimonio de los accionistas ({moneyText(bookEquity, base)}) más el exceso de ganancia sobre la tasa de descuento igualen el valor de mercado ({moneyText(marketCap, base)}). Con P/B de 1,00x el ROE que supone es exactamente la tasa de descuento.
        {" "}El crecimiento final queda acotado al crecimiento orgánico retenido: (1 − reparto) × ROE. No estima cuánto vale la empresa ni si el precio se va a cumplir.
        {isReal && " El patrimonio y el ROE van en términos reales, por encima de la inflación."}
        {" "}Las filas de la tabla mueven la tasa de a un punto, y las columnas, el crecimiento final de a medio.
      </HowItWorks>
    </MacroCard>
  );
}
