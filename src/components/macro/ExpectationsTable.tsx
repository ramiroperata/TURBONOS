"use client";

import { Fragment, useEffect, useMemo, useRef, type ClipboardEvent } from "react";
import { AssumptionsBar, assumptionsAuthor } from "@/components/macro/AssumptionsBar";
import { ASSUMPTION_LIMITS, parsePasted } from "@/components/macro/assumptionsLocation";
import { OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import { editAssumptions, takeArrival, useDeskAssumptions } from "@/components/macro/useDeskAssumptions";
import { NumericInput } from "@/components/NumericInput";
import { ELECTION } from "@/data/macro/election";
import { compareAssumptions, type AssumedMonth, type ByMonth } from "@/engine/macro/deskAssumptions";
import { shiftMonth } from "@/engine/macro/months";
import type { Estimate, ExpectationMonth } from "@/engine/macro/expectations";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMonthName, signedText } from "@/lib/macro/formatMacro";

/** La inflación se publica con un decimal; las tasas y los futuros se cotizan con dos. */
const pct = (value: number | null, decimals: number) => (value === null ? null : `${formatNumberAR(value, decimals)}%`);
const signedPct = (value: number | null) => (value === null ? null : signedText(value, 2, "%"));
const signedPoints = (value: number | null) => (value === null ? null : signedText(value, 2));
const estimate = (value: Estimate | null, write: (pct: number) => string | null) => (value ? `${value.estimated ? "≈" : ""}${write(value.pct)}` : null);

type Assumed = "inflation" | "dollar";

interface Line {
  label: string;
  cell: (m: ExpectationMonth, own: AssumedMonth) => string | null;
  /** Lo que queda de comparar dos renglones: es lo que se busca primero. */
  strong?: boolean;
  /** Sale de los supuestos de la mesa: sin ellos, el renglón no va. */
  from?: Assumed;
  /** Los números que se escriben. */
  editable?: boolean;
  /** En la pantalla de mesa no entra. */
  roomy?: boolean;
}

const GROUPS: ReadonlyArray<{ title: string; lines: readonly Line[] }> = [
  {
    title: "Inflación",
    lines: [
      { label: "Según el REM", cell: (m) => estimate(m.remInflation, (v) => pct(v, 1)) },
      { label: "Según los bonos", cell: (m) => estimate(m.bondInflation, (v) => pct(v, 1)) },
      { label: "Según la mesa", cell: (_, own) => pct(own.inflation, 2), from: "inflation", editable: true },
      { label: "Mesa menos bonos, pp", cell: (_, own) => estimate(own.overBonds, signedPoints), strong: true, from: "inflation" },
    ],
  },
  {
    title: "Dólar oficial",
    lines: [
      { label: "Según el REM", cell: (m) => estimate(m.remDollar, (v) => pct(v, 1)) },
      { label: "Según los futuros", cell: (m) => pct(m.dollar, 2) },
      { label: "Techo de la banda", cell: (m) => estimate(m.ceiling, (v) => pct(v, 1)) },
      { label: "Según la mesa", cell: (_, own) => pct(own.dollar, 2), from: "dollar", editable: true },
      { label: "Mesa menos futuros, pp", cell: (_, own) => signedPoints(own.overFutures), strong: true, from: "dollar" },
    ],
  },
  {
    title: "Tasa fija",
    lines: [
      { label: "Lecaps, mes a mes", cell: (m) => pct(m.fixedRate, 2) },
      { label: "Real, contra el REM", cell: (m) => estimate(m.realRate, signedPct), strong: true },
      { label: "Real, contra la mesa", cell: (_, own) => signedPct(own.realRate), strong: true, from: "inflation", roomy: true },
      { label: "En dólares, con futuros", cell: (m) => signedPct(m.dollarRate), strong: true },
      { label: "En dólares, con la mesa", cell: (_, own) => signedPct(own.dollarRate), strong: true, from: "dollar", roomy: true },
    ],
  },
];

const ELECTION_MONTH = ELECTION.firstRound.slice(0, 7);
/** El mes en que se vota va marcado de arriba abajo, con aire antes de la línea. */
const monthClass = (month: string) =>
  month === ELECTION_MONTH ? "border-l-2 border-l-[var(--ink-secondary)]" : shiftMonth(month, 1) === ELECTION_MONTH ? "pr-2.5" : "";
/** Los nombres quedan fijos al correr los meses de costado. */
const STICKY = "sticky left-0 z-10 bg-[var(--surface-panel)] pr-2";

const NOTHING = { inflation: {}, dollar: {} } as const;
const SUBJECT: Record<Assumed, string> = { inflation: "Inflación", dollar: "Suba del dólar" };
const inputId = (kind: Assumed, month: string) => `supuesto-${kind}-${month}`;
/** Con la tabla ya dibujada. */
const focusLater = (id: string) => window.setTimeout(() => document.getElementById(id)?.focus());

/** Los números de la mesa para un mes. Se puede pegar una fila de una planilla: sigue en los meses que vienen. */
function AssumptionInput({ kind, month, months, values }: { kind: Assumed; month: string; months: readonly ExpectationMonth[]; values: ByMonth }) {
  const write = (changes: ReadonlyArray<readonly [string, number | null | undefined]>) => {
    const next = new Map(Object.entries(values));
    for (const [key, value] of changes) {
      if (value === null || value === undefined) next.delete(key);
      else next.set(key, Math.round(value * 100) / 100);
    }
    // Pasar por una celda sin tocarla no es un cambio.
    if (changes.some(([key]) => next.get(key) !== values[key])) editAssumptions({ [kind]: Object.fromEntries(next) });
  };
  const paste = (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const pasted = parsePasted(event.clipboardData.getData("text"));
    if (!pasted) return;
    const from = months.findIndex((m) => m.month === month);
    const filled = pasted.slice(0, months.length - from).map((value, i) => [months[from + i].month, value] as const);
    // La celda activa guarda lo que se venía escribiendo: se sale para que tome lo pegado.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    write(filled);
    focusLater(inputId(kind, filled.at(-1)![0]));
  };
  return (
    <div onPasteCapture={paste}>
      <NumericInput
        id={inputId(kind, month)}
        value={values[month]}
        onChange={(value) => write([[month, value]])}
        allowEmpty
        decimals={2}
        comma
        {...ASSUMPTION_LIMITS}
        ariaLabel={`${SUBJECT[kind]} de ${formatMonthName(month)} de ${month.slice(0, 4)} según la mesa, en %`}
        className="ml-auto h-7 w-14 px-1.5 text-right text-[0.8125rem]"
      />
    </div>
  );
}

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
  const assumptions = useDeskAssumptions();
  const values = assumptions.value ?? NOTHING;
  const own = useMemo(() => compareAssumptions(months, values), [months, values]);
  const isLoaded = (kind: Assumed) => own.some((m) => m[kind] !== null);
  const hasAssumptions = isLoaded("inflation") || isLoaded("dollar");
  /** Los renglones para escribir van apenas se abren; las cuentas, cuando hay con qué hacerlas. */
  const isShown = ({ from, editable, roomy }: Line) => !from || (dense ? !roomy && isLoaded(from) : assumptions.value !== null && (editable || isLoaded(from)));
  const cellOf = (line: Line, i: number) => {
    const value = line.cell(months[i], own[i]);
    // Para que entren los doce meses: el ≈ de la diferencia ya está arriba, en el renglón de los bonos.
    return dense ? (value?.replace(line.from ? /[%≈]/g : "%", "") ?? null) : value;
  };
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (takeArrival() && !dense) card.current?.closest("section")?.scrollIntoView({ block: "start" });
  }, [dense, assumptions]);
  return (
    <OverviewCard
      id="macro-expectativas"
      title="Qué descuenta el mercado, mes a mes"
      note={dense && hasAssumptions && assumptions.value ? `${assumptionsAuthor(assumptions.value)}. % mensual` : "% mensual"}
      controls={
        !dense && (
          <AssumptionsBar {...assumptions} outdated={assumptions.received && !hasAssumptions} onOpened={() => focusLater(inputId("inflation", months[0].month))} />
        )
      }
      issue={issue}
      className={`scroll-mt-36 ${className ?? ""}`}
    >
      <div ref={card} tabIndex={0} role="region" aria-labelledby="macro-expectativas-titulo" className="macro-scroll min-w-0 scroll-pl-36 overflow-x-auto">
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
                {lines.filter(isShown).map((line) => (
                  <tr key={line.label} className="border-b border-[var(--border-hairline)] last:border-b-0">
                    <th
                      scope="row"
                      className={`${STICKY} ${dense ? "whitespace-nowrap py-0.5" : "py-1.5"} text-left text-sm font-normal leading-snug text-[var(--ink-primary)]`}
                    >
                      {dense ? line.label.replace(", pp", "") : line.label}
                    </th>
                    {months.map((m, i) => (
                      <td key={m.month} className={`${OVERVIEW_NUM} ${dense ? "!pl-1.5" : ""} text-[var(--ink-primary)] ${line.strong ? "font-semibold" : ""} ${monthClass(m.month)}`}>
                        {line.editable && line.from && !dense ? (
                          <AssumptionInput kind={line.from} month={m.month} months={months} values={values[line.from]} />
                        ) : (
                          (cellOf(line, i) ?? <span className="font-normal text-[var(--ink-muted)]">—</span>)
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {!dense && assumptions.value && (
        <p className="pt-3 text-xs leading-snug text-[var(--ink-secondary)]">
          Los supuestos de la mesa van contra los precios de ahora, y su dólar se mide igual que el de los futuros. Se puede pegar una fila de Excel. No se guardan: están
          en esta pestaña y en el enlace.
        </p>
      )}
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
