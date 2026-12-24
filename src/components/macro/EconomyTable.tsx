"use client";

import { Fragment } from "react";
import { RowDate } from "@/components/macro/deskParts";
import { openUnlessSelecting, OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import { placeOf } from "@/components/macro/rowCards";
import type { MacroTopicId } from "@/components/macro/sections";
import type { EconomyRow, EconomyRowId } from "@/engine/macro/desk";

/** El título lleva lo que comparten sus renglones: el tema, el mes y la unidad. */
const GROUPS: ReadonlyArray<{ label: string; rows: ReadonlyArray<readonly [EconomyRowId, string]> }> = [
  { label: "Inflación", rows: [["inflacion", "General"], ["nucleo", "Núcleo"], ["interanual", "En 12 meses"]] },
  { label: "Actividad", rows: [["emae", "Mensual"], ["emae-interanual", "Interanual"]] },
  { label: "Comercio, US$ M", rows: [["saldo", "Saldo"]] },
  { label: "Resultado fiscal, $ billones", rows: [["fiscal-primario", "Primario"], ["fiscal-financiero", "Financiero"]] },
];

const HEAD = `${OVERVIEW_TH} pl-3 text-right`;
const MUTED = `${OVERVIEW_NUM} text-[var(--ink-secondary)]`;

/** Los datos mensuales: el último contra lo que esperaba el REM y contra el mes anterior. */
export function EconomyTable({
  rows,
  className,
  onOpen,
}: {
  rows: readonly EconomyRow[];
  className?: string;
  onOpen: (topic: MacroTopicId, cardId?: string) => void;
}) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return (
    <OverviewCard id="macro-economia" title="Economía" className={className}>
      <table className="w-full border-collapse">
        <caption className="sr-only">Inflación, actividad, comercio exterior y resultado fiscal: último dato, lo que esperaba el REM y el mes anterior</caption>
        <thead>
          <tr className="border-b border-[var(--border-strong)]">
            <th scope="col" className={`${OVERVIEW_TH} text-left`}>
              <span className="sr-only">Dato</span>
            </th>
            <th scope="col" className={HEAD}>
              Último
            </th>
            <th scope="col" className={HEAD}>
              REM
            </th>
            <th scope="col" className={HEAD}>
              Anterior
            </th>
          </tr>
        </thead>
        <tbody>
          {GROUPS.map((group) => {
            const own = group.rows.flatMap(([id, label]) => {
              const row = byId.get(id);
              return row ? [{ row, label }] : [];
            });
            const first = own[0]?.row;
            return (
              <Fragment key={group.label}>
                <tr>
                  <th scope="colgroup" colSpan={4} className="pb-0.5 pt-2 text-left text-xs font-medium text-[var(--ink-secondary)]">
                    {group.label}
                    {first && (
                      <>
                        , <RowDate when={first.when} delayed={first.delayed} />
                      </>
                    )}
                  </th>
                </tr>
                {own.map(({ row, label }) => {
                  const place = placeOf(row.id);
                  return (
                    <tr
                      key={row.id}
                      onClick={place ? openUnlessSelecting(() => onOpen(place.topic, place.card)) : undefined}
                      className={`border-b border-[var(--border-hairline)] last:border-b-0 ${place ? "cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]" : ""}`}
                    >
                      <th scope="row" className="py-[0.1875rem] text-left text-sm font-normal leading-snug text-[var(--ink-primary)]">
                        <button type="button" title={row.label} className="cursor-pointer text-left">
                          {label}
                        </button>
                        {/* Las series de un tema pueden salir en días distintos. */}
                        {row.when !== first?.when && (
                          <span className="text-xs text-[var(--ink-secondary)]">
                            &ensp;
                            <RowDate when={row.when} delayed={row.delayed} />
                          </span>
                        )}
                      </th>
                      <td className={`${OVERVIEW_NUM} font-semibold text-[var(--ink-primary)]`}>{row.value ?? "—"}</td>
                      <td className={MUTED}>{row.expected ?? "—"}</td>
                      <td className={MUTED}>{row.previous ?? "—"}</td>
                    </tr>
                  );
                })}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </OverviewCard>
  );
}
