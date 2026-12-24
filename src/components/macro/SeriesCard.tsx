"use client";

import { useState } from "react";
import { ChevronRight, Download } from "lucide-react";
import { DataTable, MacroCard, type DataColumn } from "@/components/macro/parts";
import { seriesRowId } from "@/components/macro/sections";
import { getMacroSourceInfo } from "@/data/macro/catalog";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import type { SeriesStatus } from "@/engine/macro/boardStatus";
import type { Freshness } from "@/engine/macro/freshness";
import { triggerBlobDownload, triggerCsvDownload } from "@/lib/exportCsv";
import { formatDateAR } from "@/lib/format";
import { formatDataDate, formatDateTimeAR, formatDayMonth, formatMacroChange, formatMacroValue } from "@/lib/macro/formatMacro";
import { buildBoardCsv } from "@/lib/macro/macroCsv";
import type { MacroBoardResponse } from "@/types/macro";

const STATE_DOT = {
  "al día": "bg-[var(--signal-pos)]",
  demorado: "bg-[var(--signal-warn)]",
  "sin datos": "bg-[var(--signal-neg)]",
} as const;

const businessDays = (n: number) => `${n} ${n === 1 ? "día hábil" : "días hábiles"}`;

/** Cuándo sale el próximo dato: el día anunciado, hasta cuándo es normal esperarlo o cuándo tendría que haber salido. */
const describeNextData = ({ nextDue, state, announced }: Freshness) =>
  nextDue ? `${state === "demorado" ? "se esperaba el" : announced ? "el" : "hasta el"} ${formatDayMonth(nextDue)}` : "—";

const ALL = "Todas";
const WITH_ISSUES = "Con avisos";
const hasIssue = ({ freshness, payload }: SeriesStatus) => freshness.state !== "al día" || payload.origin !== "vivo";

function StateLabel({ status: { freshness, payload }, short = false }: { status: SeriesStatus; short?: boolean }) {
  const text =
    freshness.state === "sin datos"
      ? "Sin datos"
      : freshness.state === "demorado"
        ? short
          ? "Demorado"
          : `Demorado ${businessDays(freshness.lateBy)}`
        : payload.origin === "guardado"
          ? short
            ? "Guardado"
            : "Al día, guardado"
          : "Al día";
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-sans">
      <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${STATE_DOT[freshness.state]}`} />
      {text}
    </span>
  );
}

export function SeriesCard({
  board,
  statuses,
  initialOpenId,
}: {
  board: MacroBoardResponse;
  statuses: readonly SeriesStatus[];
  /** Serie elegida en el buscador: arranca desplegada. */
  initialOpenId: string | null;
}) {
  const withIssues = statuses.filter(hasIssue).length;
  const groups = [...new Set(statuses.map((s) => s.def.group))];
  // Arranca donde hay algo para ver: la serie buscada, las que tienen un problema o el primer tema.
  const [picked, setPicked] = useState<string>(
    () => statuses.find((s) => s.def.id === initialOpenId)?.def.group ?? (withIssues > 0 ? WITH_ISSUES : groups[0])
  );
  const group = picked === WITH_ISSUES && withIssues === 0 ? ALL : picked;
  const shown = statuses.filter((s) => group === ALL || (group === WITH_ISSUES ? hasIssue(s) : s.def.group === group));
  const filters = [
    ...(withIssues > 0 ? [{ name: WITH_ISSUES, count: withIssues }] : []),
    ...groups.map((name) => ({ name: name as string, count: statuses.filter((s) => s.def.group === name).length })),
    { name: ALL, count: statuses.length },
  ];
  const [openIds, setOpenIds] = useState<readonly string[]>(initialOpenId ? [initialOpenId] : []);
  const toggle = (id: string) => setOpenIds((ids) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]));
  const columns: ReadonlyArray<DataColumn<SeriesStatus>> = [
    {
      key: "serie",
      header: "Serie",
      align: "left",
      className: "@3xl:w-[34%]",
      cell: (status) => <SeriesName status={status} isOpen={openIds.includes(status.def.id)} onToggle={() => toggle(status.def.id)} />,
    },
    {
      key: "valor",
      header: "Último dato",
      className: "whitespace-nowrap",
      cell: ({ def, freshness }) => (freshness.latest ? formatMacroValue(freshness.latest[1], def.unit, { short: true }) : "—"),
    },
    {
      key: "cambio",
      header: "Cambio",
      className: "hidden whitespace-nowrap @3xl:table-cell",
      cell: ({ def, payload, freshness }) => {
        const at = freshness.latest ? payload.points.findIndex(([date]) => date === freshness.latest![0]) : -1;
        return at > 0 ? formatMacroChange(payload.points[at - 1][1], payload.points[at][1], def.unit) : "—";
      },
    },
    {
      key: "fecha",
      header: "Fecha",
      className: "hidden whitespace-nowrap @3xl:table-cell",
      cell: ({ def, freshness }) => (freshness.latest ? formatDataDate(freshness.latest[0], def.frequency) : "—"),
    },
    { key: "estado", header: "Estado", align: "left", className: "hidden pl-5 @3xl:table-cell", cell: (status) => <StateLabel status={status} /> },
    {
      key: "proximo",
      header: "Próximo dato",
      className: "hidden whitespace-nowrap @5xl:table-cell",
      cell: ({ freshness }) => <span className="font-sans">{describeNextData(freshness)}</span>,
    },
    { key: "csv", header: <span className="@xl:sr-only">CSV</span>, cell: ({ def }) => <CsvButton id={def.id} label={def.label} /> },
  ];

  return (
    <MacroCard
      id="macro-series"
      title="Último dato de cada serie"
      note="La demora se mide contra la fecha anunciada o, si no hay, contra lo que cada serie tarda siempre. Cada CSV trae la historia completa."
      controls={
        <button
          type="button"
          onClick={() => triggerCsvDownload(`turbonos_macro_${getTodayBuenosAiresISO(new Date(board.updatedAt))}.csv`, buildBoardCsv(board))}
          className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 text-[0.8125rem] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
        >
          <Download aria-hidden className="h-3.5 w-3.5" />
          Los últimos 14 meses, en un CSV
        </button>
      }
    >
      <div role="group" aria-label="Filtrar las series por tema" className="mb-2 flex flex-wrap gap-1.5">
        {filters.map(({ name, count }) => (
          <button
            key={name}
            type="button"
            aria-pressed={name === group}
            onClick={() => setPicked(name)}
            className={`inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[0.8125rem] ${
              name === group
                ? "border-[var(--border-strong)] bg-[var(--surface-muted)] text-[var(--ink-primary)]"
                : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            }`}
          >
            {name === WITH_ISSUES && <span aria-hidden className="h-2 w-2 rounded-full bg-[var(--signal-warn)]" />}
            {name}
            <span className="tabular-nums text-[var(--ink-secondary)]">{count}</span>
          </button>
        ))}
      </div>
      <DataTable
        caption="Series del monitor macro con su último dato y su fuente"
        columns={columns}
        rows={shown}
        rowKey={(s) => s.def.id}
        detail={(s) => (openIds.includes(s.def.id) ? <SeriesDetail status={s} /> : null)}
      />
    </MacroCard>
  );
}

const detailId = (seriesId: string) => `${seriesRowId(seriesId)}-detalle`;

function SeriesName({ status, isOpen, onToggle }: { status: SeriesStatus; isOpen: boolean; onToggle: () => void }) {
  const { def, freshness } = status;
  return (
    <>
      <button
        type="button"
        id={seriesRowId(def.id)}
        aria-expanded={isOpen}
        aria-controls={isOpen ? detailId(def.id) : undefined}
        onClick={onToggle}
        className="flex scroll-mt-36 cursor-pointer items-baseline gap-1.5 text-left font-medium"
      >
        <ChevronRight
          aria-hidden
          className={`mt-[3px] h-3.5 w-3.5 shrink-0 self-start text-[var(--ink-secondary)] motion-safe:transition-transform ${isOpen ? "rotate-90" : ""}`}
        />
        {def.label}
      </button>
      {/* En el celular, la fecha y el estado van acá abajo en vez de en columnas. */}
      <p className="ml-[3px] mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-[var(--ink-secondary)] @3xl:hidden">
        <StateLabel status={status} short />
        {freshness.latest && (
          <span className="tabular-nums">
            {def.frequency === "M" ? formatDataDate(freshness.latest[0], "M") : formatDayMonth(freshness.latest[0])}
          </span>
        )}
      </p>
    </>
  );
}

function SeriesDetail({ status: { def, payload, freshness } }: { status: SeriesStatus }) {
  const source = getMacroSourceInfo(def, freshness.latest?.[0]);
  return (
    <div id={detailId(def.id)} className="max-w-[70ch] space-y-1.5 pl-5 leading-snug">
      <p>{def.definition}</p>
      {freshness.publishedUntil && <p>Ya está publicada hasta el {formatDateAR(freshness.publishedUntil)}.</p>}
      {/* Donde no entra la columna. */}
      {freshness.nextDue && (
        <p className="@5xl:hidden">
          Próximo dato: {describeNextData(freshness)}
          {freshness.state === "demorado" && `, hace ${businessDays(freshness.lateBy)}`}.
        </p>
      )}
      {payload.origin !== "vivo" && payload.error && (
        <p>
          {payload.error}.{payload.checkedAt && ` Lo que se ve es lo guardado el ${formatDateTimeAR(payload.checkedAt)}.`}
        </p>
      )}
      {payload.latestSeenAt && <p>Vimos el último dato por primera vez el {formatDateTimeAR(payload.latestSeenAt)}.</p>}
      {payload.corrections.length > 0 && (
        <div>
          <p>Datos que la fuente corrigió:</p>
          <ul>
            {payload.corrections.slice(-5).map((c) => (
              <li key={`${c.date}-${c.seenAt}`}>
                {formatDataDate(c.date, def.frequency)}: de {formatMacroValue(c.from, def.unit)} a {formatMacroValue(c.to, def.unit)}, visto el{" "}
                {formatDateTimeAR(c.seenAt)}.
              </li>
            ))}
          </ul>
        </div>
      )}
      <p>
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer"
          className="underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
        >
          {source.name}
        </a>
      </p>
    </div>
  );
}

function CsvButton({ id, label }: { id: string; label: string }) {
  const [state, setState] = useState<"listo" | "bajando" | "error">("listo");
  const download = async () => {
    setState("bajando");
    try {
      const res = await fetch(`/api/macro/series/${id}?formato=csv`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const filename = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `turbonos_${id}.csv`;
      triggerBlobDownload(filename, await res.blob());
      setState("listo");
    } catch {
      setState("error");
    }
  };
  return (
    <span className="flex flex-col items-end font-sans">
      <button
        type="button"
        onClick={() => void download()}
        disabled={state === "bajando"}
        aria-label={`Bajar ${label} en CSV`}
        className="inline-flex min-h-10 min-w-10 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[var(--border-hairline)] text-[0.8125rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-60 @xl:min-h-8 @xl:px-2.5"
      >
        <Download aria-hidden className="h-3.5 w-3.5" />
        <span className="hidden @xl:inline">CSV</span>
      </button>
      <span role="status" className="max-w-28 text-right text-xs leading-tight text-[var(--signal-warn)]">
        {state === "error" ? "No se pudo bajar. Probá de nuevo." : ""}
      </span>
    </span>
  );
}
