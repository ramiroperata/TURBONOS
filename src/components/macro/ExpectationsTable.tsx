"use client";

import { Fragment, type ReactNode } from "react";
import { OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import type { ExpectationMonth } from "@/engine/macro/expectations";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { signedText } from "@/lib/macro/formatMacro";

/** La inflación se publica con un decimal; las tasas y los futuros se cotizan con dos. */
const pct = (value: number | null, decimals: number) => (value === null ? null : `${formatNumberAR(value, decimals)}%`);

interface Line {
  label: string;
  cell: (m: ExpectationMonth) => ReactNode;
  /** Lo que queda de comparar dos renglones: es lo que se busca primero. */
  strong?: boolean;
}

const GROUPS: ReadonlyArray<{ title: string; lines: readonly Line[] }> = [
  {
    title: "Inflación",
    lines: [
      { label: "Según el REM", cell: (m) => pct(m.remInflation, 1) },
      { label: "Según los bonos", cell: (m) => pct(m.bondInflation, 1) },
    ],
  },
  {
    title: "Dólar oficial",
    lines: [
      { label: "Según los futuros", cell: (m) => pct(m.dollar, 2) },
      { label: "Techo de la banda", cell: (m) => (m.ceiling ? `${m.ceiling.estimated ? "≈" : ""}${formatNumberAR(m.ceiling.pct, 1)}%` : null) },
    ],
  },
  {
    title: "Tasa fija",
    lines: [
      { label: "Lecaps, mes a mes", cell: (m) => pct(m.fixedRate, 2) },
      { label: "Real, contra el REM", cell: (m) => signedPct(m.realRate), strong: true },
      { label: "En dólares, con futuros", cell: (m) => signedPct(m.dollarRate), strong: true },
    ],
  },
];
const signedPct = (value: number | null) => (value === null ? null : signedText(value, 2, "%"));

/** En el celular entran cuatro meses. */
const MOBILE_MONTHS = 4;
const monthClass = (index: number) => (index >= MOBILE_MONTHS ? "hidden @xl:table-cell" : "");

export function ExpectationsTable({
  months,
  futuresNote,
  issue,
  className,
}: {
  months: readonly ExpectationMonth[];
  /** De qué día son los futuros. */
  futuresNote: string;
  issue: string | null;
  className?: string;
}) {
  return (
    <OverviewCard id="macro-expectativas" title="Qué descuenta el mercado, mes a mes" note="% mensual" issue={issue} className={className}>
      <table className="w-full border-collapse">
        <caption className="sr-only">Inflación, dólar y tasa fija que se esperan para cada mes, en porcentaje mensual</caption>
        <thead>
          <tr className="border-b border-[var(--border-strong)]">
            <th scope="col" className={`${OVERVIEW_TH} text-left`}>
              <span className="sr-only">Qué se mide</span>
            </th>
            {months.map((m, i) => (
              <th key={m.month} scope="col" className={`${OVERVIEW_TH} whitespace-nowrap pl-2 text-right ${monthClass(i)}`}>
                {formatMonthLabel(m.month)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {GROUPS.map(({ title, lines }) => (
            <Fragment key={title}>
              <tr>
                <th scope="colgroup" colSpan={months.length + 1} className="pb-0.5 pt-2.5 text-left text-xs font-medium text-[var(--ink-secondary)]">
                  {title}
                </th>
              </tr>
              {lines.map(({ label, cell, strong }) => (
                <tr key={label} className="border-b border-[var(--border-hairline)] last:border-b-0">
                  <th scope="row" className="py-1.5 text-left text-sm font-normal leading-snug text-[var(--ink-primary)]">
                    {label}
                  </th>
                  {months.map((m, i) => (
                    <td
                      key={m.month}
                      className={`${OVERVIEW_NUM} ${monthClass(i)} ${strong ? "font-semibold text-[var(--ink-primary)]" : "text-[var(--ink-primary)]"}`}
                    >
                      {cell(m) ?? <span className="font-normal text-[var(--ink-muted)]">—</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
      <p className="mt-auto pt-3 text-xs leading-snug text-[var(--ink-secondary)]">
        La inflación y el techo son del mes calendario. Los futuros y la tasa fija van de un vencimiento al siguiente, llevados a un mes de
        30,4 días; a menos de 10 días no se miden. La tasa real descuenta el REM de esos mismos días. {futuresNote} La tasa fija sale de la
        curva ajustada a las Lecaps. El techo sube con la inflación de dos meses antes: ≈ donde todavía no salió.
      </p>
    </OverviewCard>
  );
}
