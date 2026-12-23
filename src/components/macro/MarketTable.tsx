"use client";

import { Fragment } from "react";
import { ChevronRight } from "lucide-react";
import { OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import { topicOf, type MacroTopicId } from "@/components/macro/sections";
import { MOVE_SESSIONS, type MarketMove, type MarketRow, type MarketRowId, type MoveSessions } from "@/engine/macro/overview";

/** Tarjeta con el detalle de cada renglón. El MEP y el CCL no tienen tema propio: acá se ve todo. */
const ROW_CARD: Record<MarketRowId, string | null> = {
  dolar: "macro-bandas",
  techo: "macro-futuros",
  mep: null,
  ccl: null,
  brecha: null,
  caucion: "macro-pesos",
  baibar: "macro-pesos",
  tamar: "macro-pesos",
  riesgo: "macro-riesgo",
  reservas: "macro-puente",
};

const MOVE_HEADERS: Record<MoveSessions, string> = { 1: "Rueda", 5: "5 ruedas", 20: "20 ruedas" };
/** En el celular quedan la rueda y el mes. */
const MOVE_CLASS: Record<MoveSessions, string> = { 1: "", 5: "hidden @xl:table-cell", 20: "" };
const WIDE_ONLY = "hidden @3xl:table-cell";

export function MarketTable({
  rows,
  className,
  onOpen,
}: {
  rows: readonly MarketRow[];
  className?: string;
  onOpen: (topic: MacroTopicId, cardId?: string) => void;
}) {
  const groups = [...new Set(rows.map((r) => r.group))];
  return (
    <OverviewCard id="macro-mercado" title="Mercado" className={className}>
      <table className="w-full border-collapse">
        <caption className="sr-only">Dólar, tasas, riesgo país y reservas, con sus cambios y su rango de 12 meses</caption>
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
            <th scope="col" className={`${OVERVIEW_TH} w-46 pl-4 text-center ${WIDE_ONLY}`}>
              Rango de 12 meses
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
                <th scope="colgroup" colSpan={8} className="pb-0.5 pt-2.5 text-left text-xs font-medium text-[var(--ink-secondary)]">
                  {group}
                </th>
              </tr>
              {rows
                .filter((r) => r.group === group)
                .map((row) => {
                  const card = ROW_CARD[row.id];
                  const topic = card && topicOf(card);
                  return <Row key={row.id} row={row} onOpen={topic ? () => onOpen(topic, card) : null} />;
                })}
            </Fragment>
          ))}
        </tbody>
      </table>
      <p className="mt-auto pt-3 text-xs leading-snug text-[var(--ink-secondary)]">
        <span className="rounded bg-[var(--brand-soft)] px-1 py-0.5 text-[var(--ink-primary)]">Resaltado</span> Más grande que el 95% de los
        movimientos de los últimos 12 meses. MEP y CCL con AL30. Fuentes: BCRA, Data912, IOL y ArgentinaDatos.
      </p>
    </OverviewCard>
  );
}

function Row({ row, onOpen }: { row: MarketRow; onOpen: (() => void) | null }) {
  const when = (
    <>
      {row.when}
      {row.delayed && <span className="text-[var(--signal-warn)]"> · demorado</span>}
    </>
  );
  return (
    <tr
      onClick={onOpen ?? undefined}
      className={`border-b border-[var(--border-hairline)] ${onOpen ? "group cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]" : ""}`}
    >
      <th scope="row" className="py-1.5 pr-1 text-left font-normal @3xl:whitespace-nowrap">
        {onOpen ? (
          <button type="button" className="cursor-pointer text-left text-sm leading-snug text-[var(--ink-primary)]">
            {row.label}
          </button>
        ) : (
          <span className="text-sm leading-snug text-[var(--ink-primary)]">{row.label}</span>
        )}
        {row.note && <span className="ml-1.5 hidden text-xs text-[var(--ink-secondary)] @3xl:inline">{row.note}</span>}
        <span className="block text-xs leading-snug text-[var(--ink-secondary)] @3xl:hidden">
          {row.note && `${row.note} · `}
          {when}
        </span>
      </th>
      <td className={`${OVERVIEW_NUM} font-semibold text-[var(--ink-primary)]`}>{row.value ?? "—"}</td>
      {MOVE_SESSIONS.map((sessions) => (
        <td key={sessions} className={`${OVERVIEW_NUM} ${MOVE_CLASS[sessions]}`}>
          <Move move={row.moves[sessions]} />
        </td>
      ))}
      <td className={`pl-4 ${WIDE_ONLY}`}>
        <Range range={row.range} />
      </td>
      <td className={`whitespace-nowrap pl-3 text-right text-xs text-[var(--ink-secondary)] ${WIDE_ONLY}`}>{when}</td>
      <td className={`w-5 pl-1 ${WIDE_ONLY}`}>
        {onOpen && <ChevronRight aria-hidden className="h-3.5 w-3.5 text-[var(--ink-muted)] group-hover:text-[var(--ink-primary)]" />}
      </td>
    </tr>
  );
}

function Move({ move }: { move: MarketMove | null }) {
  if (!move) return <span className="text-[var(--ink-muted)]">—</span>;
  return (
    <span className={move.unusual ? "-mr-1 rounded bg-[var(--brand-soft)] px-1 py-0.5 text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]"}>
      {move.text}
      {move.unusual && <span className="sr-only">, poco común</span>}
    </span>
  );
}

function Range({ range }: { range: MarketRow["range"] }) {
  if (!range) return <span className="block text-center text-xs text-[var(--ink-muted)]">Sin historia</span>;
  return (
    <span className="flex items-center gap-2 font-mono text-xs tabular-nums text-[var(--ink-secondary)]">
      <span className="w-11 shrink-0 text-right">
        <span className="sr-only">Mínimo </span>
        {range.min}
      </span>
      <span aria-hidden className="relative h-1 min-w-12 flex-1 rounded-full bg-[var(--surface-muted)]">
        <span
          className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--surface-panel)] bg-[var(--data-series-1)]"
          style={{ left: `${range.position * 100}%` }}
        />
      </span>
      <span className="w-11 shrink-0">
        <span className="sr-only">, máximo </span>
        {range.max}
      </span>
    </span>
  );
}
