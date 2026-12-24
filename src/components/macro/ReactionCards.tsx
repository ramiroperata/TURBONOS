"use client";

import { useMemo, useState } from "react";
import { DataTable, EmptyChart, MacroCard, Segmented, SignedNumber, type DataColumn } from "@/components/macro/parts";
import {
  buildIpcEpisodes,
  countDirections,
  REACTION_RELEASES,
  type BondReaction,
  type IpcEpisode,
  type ReactionReleaseId,
  type ReactionSummary,
  type ReactionWindow,
} from "@/engine/macro/releaseReaction";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { readSurprises } from "@/engine/macro/surprise";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMonthName, signedText } from "@/lib/macro/formatMacro";
import { useReactions } from "@/lib/macro/useReactions";

const wide = "@4xl:col-span-7";
const narrow = "@4xl:col-span-5";
/** En el celular entran cuatro bonos: uno por familia y dos en dólares. */
const ON_MOBILE = new Set(["TO26", "TX28", "GD30", "GD35"]);
const EPISODE_BONDS = ["TO26", "TX28", "GD35"];
const EPISODES = 24;

const times = (value: number) => `${formatNumberAR(value, 1)}×`;

/** Qué pasó otras veces. Va separado de la cuenta teórica, con cuántos datos hay y qué da el azar. */
export function ReactionCards({ series, issue }: { series: MacroSeriesPoints; issue: string | null }) {
  const { data, failed } = useReactions();
  const [window, setWindow] = useState<ReactionWindow>("siguiente");
  const bonds = useMemo(() => data?.bonds ?? [], [data]);
  const episodes = useMemo(() => buildIpcEpisodes(bonds, readSurprises(series).inflacion, window), [bonds, series, window]);
  const waiting = failed ? "No se pudieron traer los cierres de Data912." : "Trayendo los cierres desde 2023…";
  const missing = data && data.missing.length > 0 ? `Data912 no devolvió ${data.missing.join(", ")}.` : null;
  return (
    <>
      <MacroCard
        id="macro-reaccion"
        title="Cuánto se movieron con cada dato, desde 2023"
        note="Veces lo que se mueven en un día común: 1,0× es lo de siempre."
        issue={missing}
        className={wide}
        controls={
          <Segmented
            label="Desde qué cierre se mide"
            value={window}
            onChange={setWindow}
            options={[
              { value: "siguiente", label: "Rueda siguiente" },
              { value: "dos", label: "Dos ruedas" },
            ]}
          />
        }
      >
        {bonds.length === 0 ? <EmptyChart text={waiting} /> : <ReactionTable bonds={bonds} window={window} />}
      </MacroCard>
      <MacroCard
        id="macro-episodios"
        title="Cada IPC y lo que hicieron"
        note={`Sorpresa contra el REM, y cambio de precio ${window === "siguiente" ? "en la rueda siguiente" : "en dos ruedas"}.`}
        issue={issue}
        className={narrow}
      >
        {episodes.length === 0 ? (
          <EmptyChart text={bonds.length === 0 ? waiting : "Falta el IPC o el REM para comparar."} />
        ) : (
          <EpisodeTable episodes={episodes} bonds={bonds.filter((b) => EPISODE_BONDS.includes(b.ticker))} />
        )}
      </MacroCard>
    </>
  );
}

type ReleaseRow = (typeof REACTION_RELEASES)[number];

function describe({ releases, typicalMove, ordinaryMove, byChance }: ReactionSummary): string {
  return `${releases} datos. Se movió ${formatNumberAR(typicalMove, 2)}% contra ${formatNumberAR(ordinaryMove, 2)}% de un día común. El azar da entre ${times(byChance[0])} y ${times(byChance[1])}.`;
}

function ReactionTable({ bonds, window }: { bonds: readonly BondReaction[]; window: ReactionWindow }) {
  const summaryOf = (bond: BondReaction, release: ReactionReleaseId) => bond.byWindow[window].byRelease[release];
  const summaries = REACTION_RELEASES.flatMap((r) => bonds.flatMap((b) => summaryOf(b, r.id) ?? []));
  const releases = summaries.map((s) => s.releases);
  const limits = summaries.map((s) => s.byChance[1]);
  const outside = summaries.filter((s) => s.stands).length;
  const latest = bonds.map((b) => b.until).sort().at(-1)!;
  const ended = bonds.filter((b) => b.until.slice(0, 7) < latest.slice(0, 7));
  /** Cuánto se mueve el bono en un día común: la vara de su columna. */
  const commonMove = (bond: BondReaction) => {
    const summary = summaryOf(bond, "ipc");
    return summary ? `${formatNumberAR(summary.ordinaryMove, 1)}%` : "";
  };
  const columns: Array<DataColumn<ReleaseRow>> = [
    {
      key: "dato",
      header: (
        <>
          <span className="block">Dato</span>
          <span className="block text-xs font-normal">Un día común</span>
        </>
      ),
      align: "left",
      cell: (r) => r.label,
    },
    ...bonds.map(
      (bond): DataColumn<ReleaseRow> => ({
        key: bond.ticker,
        header: (
          <>
            <span className="block font-mono text-[var(--ink-primary)]">{bond.ticker}</span>
            <span className="block text-xs font-normal">{commonMove(bond)}</span>
          </>
        ),
        className: ON_MOBILE.has(bond.ticker) ? undefined : "hidden @2xl:table-cell",
        cell: (r) => {
          const summary = summaryOf(bond, r.id);
          if (!summary) return "—";
          return (
            <span
              title={describe(summary)}
              className={summary.stands ? "rounded-[4px] bg-[var(--brand-soft)] px-1.5 py-0.5 font-semibold" : undefined}
            >
              {times(summary.ratio)}
            </span>
          );
        },
      })
    ),
  ];
  return (
    <>
      <DataTable caption="Movimiento de cada bono al salir cada dato, en veces un día común" rows={REACTION_RELEASES} rowKey={(r) => r.id} columns={columns} />
      <div className="mt-auto grid gap-1.5 pt-3 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
        <p>
          De {Math.min(...releases)} a {Math.max(...releases)} datos por casillero. Un dato que no mueve nada puede dar hasta {times(Math.min(...limits))} o{" "}
          {times(Math.max(...limits))} por azar, según el bono; lo que pasa de ahí va resaltado.{" "}
          {outside === 0 ? "No hay ninguno." : `${outside === 1 ? "Hay uno" : `Hay ${outside}`} de ${summaries.length}, y por azar se espera uno cada 40.`}
        </p>
        <p>
          {window === "siguiente"
            ? "Del cierre del día del dato al siguiente: el INDEC publica a las 16 y esa última hora de rueda queda afuera."
            : "Del cierre anterior al dato al del día siguiente: entra toda la reacción, y también lo que pasó ese día antes de las 16."}{" "}
          Sin las ruedas con corte de cupón. Los bonos en dólares van en dólares.
        </p>
        <p>
          Cierres de Data912 hasta el {formatDateAR(latest)}
          {ended.map((b) => `; ${b.ticker}, que ya venció, hasta el ${formatDateAR(b.until)}`).join("")}. Fechas del INDEC. No hay historia pública de Lecaps, TAMAR ni dólar linked.
        </p>
      </div>
    </>
  );
}

function EpisodeTable({ episodes, bonds }: { episodes: readonly IpcEpisode[]; bonds: readonly BondReaction[] }) {
  const columns: Array<DataColumn<IpcEpisode>> = [
    {
      key: "mes",
      header: "IPC",
      align: "left",
      className: "whitespace-nowrap",
      cell: (e) => (
        <>
          {formatMonthLabel(e.date.slice(0, 7))}
          <span className="block text-xs text-[var(--ink-secondary)]">salió el {formatDayMonth(e.released)}</span>
        </>
      ),
    },
    {
      key: "sorpresa",
      header: "Sorpresa",
      cell: (e) => (
        <span title={`Dio ${formatNumberAR(e.actual, 1)}% y el REM esperaba ${formatNumberAR(e.expected, 1)}%`}>
          {signedText(e.difference, 1)}
          <span className="block font-sans text-xs text-[var(--ink-secondary)]">
            {formatNumberAR(e.actual, 1)} vs {formatNumberAR(e.expected, 1)}
          </span>
        </span>
      ),
    },
    ...bonds.map(
      (b): DataColumn<IpcEpisode> => ({
        key: b.ticker,
        header: <span className="font-mono">{b.ticker}</span>,
        cell: (e) => (e.moves[b.ticker] === undefined ? "—" : <SignedNumber value={e.moves[b.ticker]} decimals={1} suffix="%" />),
      })
    ),
  ];
  const oldest = episodes[episodes.length - 1];
  return (
    <>
      <DataTable caption="Sorpresa de cada IPC y cambio de precio de cada bono" minHeight="min-h-72" rows={episodes.slice(0, EPISODES)} rowKey={(e) => e.date} columns={columns} />
      <table className="mt-3 w-full border-collapse text-[0.8125rem]">
        <caption className="pb-1 text-left text-[0.8125rem] text-[var(--ink-secondary)]">
          Cuántas veces subió, desde {formatMonthName(oldest.date)} de {oldest.date.slice(0, 4)}
        </caption>
        <thead>
          <tr className="border-b border-[var(--border-hairline)] text-left text-xs text-[var(--ink-secondary)]">
            <th scope="col" className="py-1.5 font-medium">
              Si el IPC salió…
            </th>
            {bonds.map((b) => (
              <th key={b.ticker} scope="col" className="py-1.5 pl-3 text-right font-mono font-medium">
                {b.ticker}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(["above", "below"] as const).map((side) => (
            <tr key={side}>
              <th scope="row" className="py-1.5 text-left font-normal text-[var(--ink-primary)]">
                {side === "above" ? "Arriba del REM" : "Abajo del REM"}
              </th>
              {bonds.map((b) => {
                const { rose, total } = countDirections(episodes, b.ticker)[side];
                return (
                  <td key={b.ticker} className="whitespace-nowrap py-1.5 pl-3 text-right font-mono tabular-nums text-[var(--ink-primary)]">
                    {total === 0 ? "—" : `${rose} de ${total}`}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
