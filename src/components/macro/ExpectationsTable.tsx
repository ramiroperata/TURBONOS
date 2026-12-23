"use client";

import { Fragment } from "react";
import { OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import { ELECTION } from "@/data/macro/election";
import { shiftMonth } from "@/engine/macro/months";
import type { Estimate, ExpectationMonth } from "@/engine/macro/expectations";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, signedText } from "@/lib/macro/formatMacro";

/** La inflación se publica con un decimal; las tasas y los futuros se cotizan con dos. */
const pct = (value: number | null, decimals: number) => (value === null ? null : `${formatNumberAR(value, decimals)}%`);
const signedPct = (value: number | null) => (value === null ? null : signedText(value, 2, "%"));
const estimate = (value: Estimate | null, write: (pct: number) => string | null) => (value ? `${value.estimated ? "≈" : ""}${write(value.pct)}` : null);

interface Line {
  label: string;
  cell: (m: ExpectationMonth) => string | null;
  /** Lo que queda de comparar dos renglones: es lo que se busca primero. */
  strong?: boolean;
}

const GROUPS: ReadonlyArray<{ title: string; lines: readonly Line[] }> = [
  {
    title: "Inflación",
    lines: [
      { label: "Según el REM", cell: (m) => estimate(m.remInflation, (v) => pct(v, 1)) },
      { label: "Según los bonos", cell: (m) => estimate(m.bondInflation, (v) => pct(v, 1)) },
    ],
  },
  {
    title: "Dólar oficial",
    lines: [
      { label: "Según el REM", cell: (m) => estimate(m.remDollar, (v) => pct(v, 1)) },
      { label: "Según los futuros", cell: (m) => pct(m.dollar, 2) },
      { label: "Techo de la banda", cell: (m) => estimate(m.ceiling, (v) => pct(v, 1)) },
    ],
  },
  {
    title: "Tasa fija",
    lines: [
      { label: "Lecaps, mes a mes", cell: (m) => pct(m.fixedRate, 2) },
      { label: "Real, contra el REM", cell: (m) => estimate(m.realRate, signedPct), strong: true },
      { label: "En dólares, con futuros", cell: (m) => signedPct(m.dollarRate), strong: true },
    ],
  },
];

const ELECTION_MONTH = ELECTION.firstRound.slice(0, 7);
/** El mes en que se vota va marcado de arriba abajo, con aire antes de la línea. */
const monthClass = (month: string) =>
  month === ELECTION_MONTH ? "border-l-2 border-l-[var(--ink-secondary)]" : shiftMonth(month, 1) === ELECTION_MONTH ? "pr-2.5" : "";
/** Los nombres quedan fijos al correr los meses de costado. */
const STICKY = "sticky left-0 z-10 bg-[var(--surface-panel)] pr-2";

export function ExpectationsTable({
  months,
  futuresNote,
  issue,
  dense = false,
  className,
}: {
  months: readonly ExpectationMonth[];
  /** De qué día son los futuros. */
  futuresNote: string;
  issue: string | null;
  /** En la pantalla de mesa: sin el signo % en cada celda, para que entren los doce meses. */
  dense?: boolean;
  className?: string;
}) {
  const cellOf = (line: Line, m: ExpectationMonth) => {
    const value = line.cell(m);
    return dense ? (value?.replace("%", "") ?? null) : value;
  };
  return (
    <OverviewCard id="macro-expectativas" title="Qué descuenta el mercado, mes a mes" note="% mensual" issue={issue} className={className}>
      <div tabIndex={0} role="region" aria-labelledby="macro-expectativas-titulo" className="macro-scroll min-w-0 overflow-x-auto">
        <table className="w-full border-collapse">
          <caption className="sr-only">Inflación, dólar y tasa fija que se esperan para cada mes, en porcentaje mensual</caption>
          <thead>
            <tr className="border-b border-[var(--border-strong)]">
              <th scope="col" className={`${OVERVIEW_TH} ${STICKY} ${dense ? "" : "min-w-32"} text-left`}>
                <span className="sr-only">Qué se mide</span>
              </th>
              {months.map((m) => (
                <th key={m.month} scope="col" className={`${OVERVIEW_TH} whitespace-nowrap ${dense ? "pl-1.5" : "pl-2.5"} text-right align-bottom ${monthClass(m.month)}`}>
                  {m.month === ELECTION_MONTH && (
                    <span className="block font-semibold text-[var(--ink-primary)]">Voto {formatDayMonth(ELECTION.firstRound)}</span>
                  )}
                  {formatMonthLabel(m.month)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {GROUPS.map(({ title, lines }) => (
              <Fragment key={title}>
                <tr>
                  <th scope="colgroup" className={`${STICKY} pb-0.5 ${dense ? "pt-1.5" : "pt-2.5"} text-left text-xs font-medium text-[var(--ink-secondary)]`}>
                    {title}
                  </th>
                  {months.map((m) => (
                    <td key={m.month} aria-hidden className={monthClass(m.month)} />
                  ))}
                </tr>
                {lines.map((line) => (
                  <tr key={line.label} className="border-b border-[var(--border-hairline)] last:border-b-0">
                    <th
                      scope="row"
                      className={`${STICKY} ${dense ? "whitespace-nowrap py-0.5" : "py-1.5"} text-left text-sm font-normal leading-snug text-[var(--ink-primary)]`}
                    >
                      {line.label}
                    </th>
                    {months.map((m) => (
                      <td key={m.month} className={`${OVERVIEW_NUM} ${dense ? "!pl-1.5" : ""} text-[var(--ink-primary)] ${line.strong ? "font-semibold" : ""} ${monthClass(m.month)}`}>
                        {cellOf(line, m) ?? <span className="font-normal text-[var(--ink-muted)]">—</span>}
                      </td>
                    ))}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {dense ? (
        <p className="mt-auto pt-2 text-xs leading-snug text-[var(--ink-secondary)]">≈ es estimado. Cómo se calcula cada renglón está en el monitoreo general. {futuresNote}</p>
      ) : (
        <p className="mt-auto pt-3 text-xs leading-snug text-[var(--ink-secondary)]">
          ≈ es estimado. El REM releva seis meses: después va el ritmo parejo que completa su pronóstico a 12 meses. Donde no llegan las Lecaps, la
          inflación de los bonos sale de una curva que completan los TAMAR, y no muestra saltos de un mes. El techo sube con la inflación de dos
          meses antes. Los futuros y la tasa fija van de un vencimiento al siguiente, llevados a un mes de 30,4 días; a menos de 10 días no se
          miden. El dólar del REM es el promedio de cada mes. {futuresNote}
        </p>
      )}
    </OverviewCard>
  );
}
