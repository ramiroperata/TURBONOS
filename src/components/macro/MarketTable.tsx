"use client";

import { Fragment } from "react";
import { ChevronRight } from "lucide-react";
import { openUnlessSelecting, OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import { topicOf, type MacroTopicId } from "@/components/macro/sections";
import { GLOBAL_GROUP, type GlobalRow, type GlobalRowId } from "@/engine/macro/globalContext";
import { BOND_GROUP, type BondRow, type BondRowId } from "@/engine/macro/marketBonds";
import { MOVE_SESSIONS, type MarketMove, type MarketRow, type MarketRowId, type MoveSessions } from "@/engine/macro/overview";
import { formatNumberAR } from "@/lib/format";

type AnyRow = MarketRow | BondRow | GlobalRow;

/** Tarjeta con el detalle de cada renglón. */
const ROW_CARD: Record<MarketRowId | BondRowId | GlobalRowId, string> = {
  dolar: "macro-bandas",
  techo: "macro-futuros",
  mep: "macro-brechas",
  ccl: "macro-brechas",
  "brecha-mep": "macro-brechas",
  brecha: "macro-brechas",
  canje: "macro-brechas",
  caucion: "macro-pesos",
  baibar: "macro-pesos",
  tamar: "macro-pesos",
  "fija-corta": "macro-empate-inflacion",
  "fija-larga": "macro-empate-inflacion",
  "cer-corto": "macro-empate-inflacion",
  "cer-largo": "macro-eleccion-tramos",
  gd30: "macro-riesgo",
  gd35: "macro-riesgo",
  "forward-eleccion": "macro-eleccion-tramos",
  riesgo: "macro-riesgo",
  reservas: "macro-puente",
  treasury: "macro-treasury",
  real: "macro-real",
  agro: "macro-materias-primas",
  hidrocarburos: "macro-materias-primas",
};

const GROUPS: ReadonlyArray<AnyRow["group"]> = ["Dólar, en pesos", "Tasas en pesos, TNA", BOND_GROUP, "Riesgo y reservas", GLOBAL_GROUP];

const MOVE_HEADERS: Record<MoveSessions, string> = { 1: "Rueda", 5: "5 ruedas", 20: "20 ruedas" };
/** En el celular quedan la rueda y el mes; la semana va debajo del nombre, y sólo si es poco común. */
const MOVE_CLASS: Record<MoveSessions, string> = { 1: "", 5: "hidden @xl:table-cell", 20: "" };
/** Con la tarjeta más angosta que esto, el rango no entra y la fecha pasa debajo del nombre. */
const WIDE_ONLY = "hidden @min-[45rem]:table-cell";
const WIDE_INLINE = "hidden @min-[45rem]:inline";
const RANGE_NUM = "text-right font-mono text-xs tabular-nums whitespace-nowrap text-[var(--ink-secondary)]";

export function MarketTable({
  rows,
  className,
  onOpen,
}: {
  rows: readonly AnyRow[];
  className?: string;
  onOpen: (topic: MacroTopicId, cardId?: string) => void;
}) {
  const groups = GROUPS.filter((group) => rows.some((r) => r.group === group));
  return (
    <OverviewCard id="macro-mercado" title="Mercado" className={`@container ${className ?? ""}`}>
      <table className="w-full border-collapse">
        <caption className="sr-only">Dólar, tasas, bonos, riesgo país, reservas y contexto global, con sus cambios y su rango de 12 meses</caption>
        <thead>
          <tr className="border-b border-[var(--border-strong)]">
            <th scope="col" className={`${OVERVIEW_TH} text-left`}>
              <span className="sr-only">Indicador</span>
            </th>
            <th scope="col" className={`${OVERVIEW_TH} pl-3 text-right`}>
              Último
            </th>
            {MOVE_SESSIONS.map((sessions) => (
              <th key={sessions} scope="col" className={`${OVERVIEW_TH} whitespace-nowrap pl-3 text-right ${MOVE_CLASS[sessions]}`}>
                {MOVE_HEADERS[sessions]}
              </th>
            ))}
            <th scope="col" className={`${OVERVIEW_TH} pl-4 text-right ${WIDE_ONLY}`}>
              Mín.
            </th>
            <th scope="col" className={`${OVERVIEW_TH} pl-3 text-right ${WIDE_ONLY}`}>
              Máx.
            </th>
            <th scope="col" className={`${OVERVIEW_TH} pl-3 text-right ${WIDE_ONLY}`}>
              Percentil
            </th>
            <th scope="col" className={`${OVERVIEW_TH} pl-3 text-right ${WIDE_ONLY}`}>
              Fecha
            </th>
            <th className={WIDE_ONLY} />
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <Fragment key={group}>
              <tr>
                <th scope="colgroup" colSpan={10} className="pb-0.5 pt-2.5 text-left text-xs font-medium text-[var(--ink-secondary)]">
                  {group}
                </th>
              </tr>
              {rows
                .filter((r) => r.group === group)
                .map((row) => {
                  const card = ROW_CARD[row.id];
                  const topic = topicOf(card);
                  return <Row key={row.id} row={row} onOpen={topic ? () => onOpen(topic, card) : null} />;
                })}
            </Fragment>
          ))}
        </tbody>
      </table>
      <p className="mt-auto pt-3 text-xs leading-snug text-[var(--ink-secondary)]">
        <span className="rounded bg-[var(--brand-soft)] px-1 py-0.5 text-[var(--ink-primary)]">Resaltado</span> Más grande que el 95% de los
        movimientos de los últimos 12 meses.{" "}
        <span className={WIDE_INLINE}>
          Mínimo, máximo y percentil, de esos 12 meses: percentil 70 es más alto que el 70% de los días.{" "}
        </span>
        MEP, CCL y canje con AL30; brechas, contra el oficial. Bonos a precios medios. Fuentes: BCRA, Data912, IOL, ArgentinaDatos y Tesoro de EE.UU.
      </p>
    </OverviewCard>
  );
}

function Row({ row, onOpen }: { row: AnyRow; onOpen: (() => void) | null }) {
  const when = (
    <>
      {row.when}
      {row.delayed && <span className="text-[var(--signal-warn)]"> · demorado</span>}
    </>
  );
  return (
    <tr
      onClick={onOpen ? openUnlessSelecting(onOpen) : undefined}
      className={`border-b border-[var(--border-hairline)] ${onOpen ? "group cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]" : ""}`}
    >
      <th scope="row" className="py-1.5 pr-1 text-left font-normal @min-[45rem]:py-1 @min-[45rem]:pr-0">
        {onOpen ? (
          <button type="button" className="cursor-pointer text-left text-sm leading-snug text-[var(--ink-primary)]">
            {row.label}
          </button>
        ) : (
          <span className="text-sm leading-snug text-[var(--ink-primary)]">{row.label}</span>
        )}
        {/* Si no entran los dos, la aclaración baja entera al renglón de abajo. */}
        {row.note && <span className={WIDE_INLINE}> </span>}
        {row.note && <span className={`whitespace-nowrap text-xs text-[var(--ink-secondary)] ${WIDE_INLINE}`}>{row.note}</span>}
        <span className="block text-xs leading-snug text-[var(--ink-secondary)] @min-[45rem]:hidden">
          {row.note && `${row.note} · `}
          {when}
        </span>
        {row.moves[5]?.unusual && (
          <span className="mt-0.5 block text-xs text-[var(--ink-secondary)] @xl:hidden">
            {MOVE_HEADERS[5]}:{" "}
            <span className="font-mono tabular-nums">
              <Move move={row.moves[5]} />
            </span>
          </span>
        )}
      </th>
      <td className={`${OVERVIEW_NUM} font-semibold text-[var(--ink-primary)]`}>{row.value ?? "—"}</td>
      {MOVE_SESSIONS.map((sessions) => (
        <td key={sessions} className={`${OVERVIEW_NUM} ${MOVE_CLASS[sessions]}`}>
          <Move move={row.moves[sessions]} />
        </td>
      ))}
      <td className={`${RANGE_NUM} pl-4 ${WIDE_ONLY}`}>{row.range?.min ?? "—"}</td>
      <td className={`${RANGE_NUM} pl-3 ${WIDE_ONLY}`}>{row.range?.max ?? "—"}</td>
      <td className={`${RANGE_NUM} pl-3 ${WIDE_ONLY}`}>
        <Percentile value={row.range?.percentile ?? null} />
      </td>
      <td className={`whitespace-nowrap pl-3 text-right text-xs text-[var(--ink-secondary)] ${WIDE_ONLY}`}>{when}</td>
      <td className={`w-4.5 pl-1 ${WIDE_ONLY}`}>
        {onOpen && <ChevronRight aria-hidden className="h-3.5 w-3.5 text-[var(--ink-muted)] group-hover:text-[var(--ink-primary)]" />}
      </td>
    </tr>
  );
}

export function Move({ move }: { move: MarketMove | null }) {
  if (!move) return <span className="text-[var(--ink-muted)]">—</span>;
  return (
    <span className={move.unusual ? "-mr-1 rounded bg-[var(--brand-soft)] px-1 py-0.5 text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]"}>
      {move.text}
      {move.unusual && <span className="sr-only select-none">, poco común</span>}
    </span>
  );
}

/** Dónde está hoy entre los días del último año. Todo en línea: copiado a una planilla queda en una celda. */
function Percentile({ value }: { value: number | null }) {
  if (value === null) return "—";
  return (
    <>
      <span aria-hidden className="relative mr-2 hidden h-1 w-10 rounded-full bg-[var(--surface-muted)] align-middle @min-[50rem]:inline-block">
        <span
          className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--surface-panel)] bg-[var(--data-series-1)]"
          style={{ left: `${value}%` }}
        />
      </span>
      <span className="inline-block min-w-[3ch]">{formatNumberAR(value, 0)}</span>
    </>
  );
}
