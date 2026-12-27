"use client";

import type { ReactNode } from "react";
import { assumptionsAuthor } from "@/components/macro/AssumptionsBar";
import { shortDate } from "@/components/macro/ElectionPanel";
import { OVERVIEW_NUM, OVERVIEW_TH } from "@/components/macro/overviewParts";
import { useDeskAssumptions } from "@/components/macro/useDeskAssumptions";
import type { DeskAssumptions } from "@/engine/macro/deskAssumptions";
import type { AssumedTerm, Expected, SameTermRow, TermKind } from "@/engine/macro/sameTerm";
import { formatNumberAR } from "@/lib/format";
import { HowItWorks } from "@/components/macro/TrendBlock";

const rate = (value: number) => `${formatNumberAR(value, 2)}%`;
const pesos = (value: number) => formatNumberAR(value, 0);
const write = (expected: Expected | null, text: (value: number) => string) => expected && `${expected.estimated ? "≈" : ""}${text(expected.value)}`;

export interface TermWithAssumptions extends SameTermRow {
  desk: AssumedTerm;
}

/** Los mismos vencimientos con los supuestos de la mesa. null si ninguno de los que cargó entra en estos bonos. */
export function useAssumedTerms(rows: readonly SameTermRow[]): { assumptions: DeskAssumptions; rows: readonly TermWithAssumptions[] } | null {
  const { value } = useDeskAssumptions();
  if (!value) return null;
  const assumed = rows.map((row) => ({ ...row, desk: row.assume(value) }));
  return assumed.some((r) => r.desk.isOwn) ? { assumptions: value, rows: assumed } : null;
}

/** Los que tienen al menos un mes de la mesa y con qué compararse. En los demás todo saldría del REM. */
const isAnswered = ({ desk }: TermWithAssumptions) => desk.isOwn && (desk.pesos.cer !== null || desk.pesos.linked !== null);

export const assumedNote = (assumptions: DeskAssumptions) => `${assumptionsAuthor(assumptions)}.`;

const bondName = (row: SameTermRow, kind: TermKind) => {
  const bond = row[kind];
  return `${bond?.ticker ?? "Fija"}${bond?.thin ? "*" : ""}`;
};

const WIDE = "hidden @2xl:table-cell";
const TH = `${OVERVIEW_TH} pl-2.5 text-right align-bottom`;
const CELL = `${OVERVIEW_NUM} py-1.5 align-top text-[var(--ink-primary)]`;
const Dash = () => <span className="text-[var(--ink-muted)]">—</span>;

const GroupHead = ({ span, children }: { span: number; children: ReactNode }) => (
  <th scope="colgroup" colSpan={span} className={`${WIDE} pb-1 pl-2.5 font-medium`}>
    <span className="block border-b border-[var(--border-hairline)] pb-0.5 text-right">{children}</span>
  </th>
);

/** Cuánto rinde en pesos cada bono si se cumplen la inflación y el dólar de la mesa, y cuál conviene. */
export function AssumedTermTable({ rows, dateCell }: { rows: readonly TermWithAssumptions[]; /** Donde no hay otra tabla al lado que nombre los bonos. */ dateCell?: (row: SameTermRow) => ReactNode }) {
  return (
    <>
      <table className="w-full border-collapse">
        <caption className="sr-only">Rendimiento mensual en pesos de los bonos que vencen el mismo día, con los supuestos de la mesa</caption>
        <thead>
          <tr className="text-xs text-[var(--ink-secondary)]">
            <td />
            <GroupHead span={2}>Según la mesa</GroupHead>
            <GroupHead span={3}>Rinde en pesos, TEM</GroupHead>
            <td className={WIDE} />
          </tr>
          <tr className="border-b border-[var(--border-strong)]">
            <th scope="col" className={`${OVERVIEW_TH} text-left align-bottom`}>
              Vence
            </th>
            <th scope="col" className={`${TH} ${WIDE}`}>
              Inflación mensual
            </th>
            <th scope="col" className={`${TH} ${WIDE}`}>
              Dólar oficial
            </th>
            <th scope="col" className={TH}>
              Fija
            </th>
            <th scope="col" className={TH}>
              CER
            </th>
            <th scope="col" className={TH}>
              Linked
            </th>
            <th scope="col" className={TH}>
              Paga más
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.filter(isAnswered).map((r) => {
            const { desk, fixed } = r;
            const paid: ReadonlyArray<[TermKind, string | null]> = [
              ["fixed", fixed && `${fixed.ticker ? "" : "≈"}${rate(fixed.temPct)}`],
              ["cer", write(desk.pesos.cer, rate)],
              ["linked", write(desk.pesos.linked, rate)],
            ];
            return (
              <tr key={r.date} className="border-b border-[var(--border-hairline)] last:border-b-0">
                <th scope="row" className="py-1.5 text-left align-top text-[0.8125rem] font-normal text-[var(--ink-primary)]">
                  {dateCell?.(r) ?? shortDate(r.date)}
                </th>
                <td className={`${CELL} ${WIDE}`}>{write(desk.inflation, rate) ?? <Dash />}</td>
                <td className={`${CELL} ${WIDE}`}>{write(desk.dollar, pesos) ?? <Dash />}</td>
                {paid.map(([kind, text]) => (
                  <td key={kind} className={`${CELL} ${desk.best?.includes(kind) ? "font-semibold" : ""}`}>
                    {text ?? <Dash />}
                  </td>
                ))}
                <td className={`${CELL} !font-sans`}>
                  {desk.best ? <span className="font-semibold">{desk.best.map((kind) => bondName(r, kind)).join(" o ")}</span> : <Dash />}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <HowItWorks>
        Rendimiento hasta el vencimiento, a precio medio. ≈: algún mes va con el REM porque la mesa no lo cargó, o la tasa fija sale de la curva. Dos nombres en Paga más:
        cambiar uno por el otro no paga lo que cuestan las puntas.{rows.some((row) => isAnswered(row) && !row.desk.best) && " Sin nombre: falta alguna punta o la cuenta de un bono."}
      </HowItWorks>
    </>
  );
}
