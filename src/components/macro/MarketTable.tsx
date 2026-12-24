"use client";

import { Fragment } from "react";
import { ChevronRight } from "lucide-react";
import { Folded, openUnlessSelecting, OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import { Sparkline } from "@/components/macro/parts";
import { placeOf } from "@/components/macro/rowCards";
import type { MacroTopicId } from "@/components/macro/sections";
import { MOVE_SESSIONS, type MarketMove, type MoveSessions } from "@/engine/macro/overview";
import type { OverviewGroup, OverviewRow } from "@/engine/macro/overviewTable";
import { formatNumberAR } from "@/lib/format";

const MOVE_HEADERS: Record<MoveSessions, string> = { 1: "Rueda", 5: "5 ruedas", 20: "20 ruedas" };
/** En el celular quedan la rueda y el mes; la semana va debajo del nombre, y sólo si es poco común. */
const MOVE_CLASS: Record<MoveSessions, string> = { 1: "", 5: "hidden @xl:table-cell", 20: "" };
/** Con la tarjeta más angosta que esto, la línea no entra y la fecha pasa debajo del nombre. */
const WIDE_ONLY = "hidden @min-[40.5rem]:table-cell";
/** A 1440 px la línea entra, pero el percentil no. */
const WIDEST_ONLY = "hidden @min-[45rem]:table-cell";

export function MarketTable({
  groups,
  className,
  onOpen,
}: {
  groups: readonly OverviewGroup[];
  className?: string;
  onOpen: (topic: MacroTopicId, cardId?: string) => void;
}) {
  return (
    <OverviewCard id="macro-mercado" title="Mercado" className={`@container ${className ?? ""}`}>
      <table className="w-full border-collapse">
        <caption className="sr-only">Dólar, tasas, bonos, riesgo país, reservas y contexto global, con sus cambios y su recorrido de 12 meses</caption>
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
            <th scope="col" className={`${OVERVIEW_TH} pl-4 text-center ${WIDE_ONLY}`}>
              12 meses
            </th>
            <th scope="col" className={`${OVERVIEW_TH} pl-3 text-right ${WIDEST_ONLY}`}>
              Percentil
            </th>
            <th scope="col" className={`${OVERVIEW_TH} pl-3 text-right ${WIDE_ONLY}`}>
              Fecha
            </th>
            <th className={WIDE_ONLY} />
          </tr>
        </thead>
        <tbody>
          {groups.map(({ label, rows }) => (
            <Fragment key={label}>
              <tr>
                <th scope="colgroup" colSpan={9} className="pb-0.5 pt-1.5 text-left text-xs font-medium text-[var(--ink-secondary)]">
                  {label}
                </th>
              </tr>
              {rows.map((row) => {
                const place = placeOf(row.id);
                return <Row key={row.id} row={row} onOpen={place && (() => onOpen(place.topic, place.card))} />;
              })}
            </Fragment>
          ))}
        </tbody>
      </table>
      <Folded
        lead={
          <>
            <span className="rounded bg-[var(--brand-soft)] px-1 py-0.5 text-[var(--ink-primary)]">Resaltado</span> Más grande que el 95% de los movimientos de 12
            meses.
          </>
        }
      >
        Percentil 70: hoy está más alto que el 70% de los días de los últimos 12 meses. La TEM es la tasa de cada plazo llevada a un mes de 30,4 días. MEP, CCL
        y canje con AL30; brechas, contra el oficial. Bonos a precios medios. Compras del BCRA: cada columna suma las de esas ruedas. ≈ Estimado en vivo.
        Fuentes: BCRA, Data912, IOL, ArgentinaDatos y Tesoro de EE.UU.
      </Folded>
    </OverviewCard>
  );
}

function Row({ row, onOpen }: { row: OverviewRow; onOpen: (() => void) | null }) {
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
      <th scope="row" className="py-1.5 pr-1 text-left text-sm font-normal leading-snug text-[var(--ink-primary)] @min-[40.5rem]:py-[0.1875rem] @min-[40.5rem]:pr-0">
        {onOpen ? (
          <button type="button" className="cursor-pointer text-left">
            {row.label}
          </button>
        ) : (
          row.label
        )}
        {row.note && <span className="hidden whitespace-nowrap text-xs text-[var(--ink-secondary)] @min-[40.5rem]:inline">&ensp;{row.note}</span>}
        <span className="block text-xs leading-snug text-[var(--ink-secondary)] @min-[40.5rem]:hidden">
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
      <td className={`w-20 pl-4 ${WIDE_ONLY}`}>
        <Sparkline points={row.line} className="h-4" />
      </td>
      <td className={`${OVERVIEW_NUM} !text-xs text-[var(--ink-secondary)] ${WIDEST_ONLY}`}>{row.percentile === null ? "—" : formatNumberAR(row.percentile, 0)}</td>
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
