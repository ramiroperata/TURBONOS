"use client";

import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link2, LogOut, Maximize2, Minimize2, Table2 } from "lucide-react";
import { CopyButton, DESK_BUTTON } from "@/components/macro/CopyButton";
import { DeskChart } from "@/components/macro/DeskChart";
import { DeskEconomyTable } from "@/components/macro/DeskEconomyTable";
import { copyTable } from "@/components/macro/deskImage";
import { readSelection, writeSelection } from "@/components/macro/deskLocation";
import { DeskMarketTable } from "@/components/macro/DeskMarketTable";
import { rowButtonId } from "@/components/macro/deskParts";
import { ElectionPanel } from "@/components/macro/ElectionPanel";
import { ExpectationsTable } from "@/components/macro/ExpectationsTable";
import { ImpactPanel } from "@/components/macro/ImpactPanel";
import { DataStatus, describeFutures, STORED_FUTURES, type OverviewPanelProps } from "@/components/macro/OverviewPanel";
import { SourceIssue } from "@/components/macro/parts";
import { ReleasesPanel } from "@/components/macro/ReleasesPanel";
import { topicOf } from "@/components/macro/sections";
import { arrivedToday, buildDeskMarket, buildEconomyRows, latestArrival, selectRow, type DeskRowId, type DeskSelection, type Drawable } from "@/engine/macro/desk";
import type { NetReservesReading } from "@/engine/macro/netReserves";
import { buildDeskCells, toClipboardTable } from "@/lib/macro/deskTable";
import { formatDateTimeAR } from "@/lib/macro/formatMacro";
import type { MacroBoardResponse } from "@/types/macro";

/** Tarjeta con el detalle de cada renglón. */
const ROW_CARD: Record<DeskRowId, string> = {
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
  riesgo: "macro-riesgo",
  reservas: "macro-puente",
  netas: "macro-netas",
  supernetas: "macro-netas",
  compras: "macro-compras",
  pesos: "macro-pesos",
  depositos: "macro-dolares",
  inflacion: "macro-ipc",
  nucleo: "macro-ipc",
  interanual: "macro-ipc",
  emae: "macro-actividad",
  "emae-interanual": "macro-actividad",
  saldo: "macro-comercio",
  exportaciones: "macro-comercio",
  importaciones: "macro-comercio",
};

const subscribeFullscreen = (onChange: () => void) => {
  document.addEventListener("fullscreenchange", onChange);
  return () => document.removeEventListener("fullscreenchange", onChange);
};
const toggleFullscreen = () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});

/** Con el buscador o un panel abierto, escribiendo o con otra tecla apretada, el teclado es de eso. */
const isFreeKey = (event: KeyboardEvent) =>
  !event.defaultPrevented &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.altKey &&
  !(event.target instanceof Element && event.target.closest("input, select, textarea")) &&
  !document.querySelector('[role="dialog"]');

/** Tres columnas en un monitor grande. En uno más chico las tarjetas se acomodan de a dos o de a una, con su `order`. */
const COLUMN = "contents min-[110rem]:flex min-[110rem]:min-w-0 min-[110rem]:flex-col min-[110rem]:gap-2.5";

export interface DeskViewProps extends OverviewPanelProps {
  board: MacroBoardResponse;
  netReserves: NetReservesReading | null;
  /** Alertas y estado de los precios: el encabezado de la app, que los lleva, acá no está. */
  status: ReactNode;
  onLeave: () => void;
}

/** Los botones de arriba. Van también mientras carga o si no hay datos: es la única salida, porque el menú no está. */
export function DeskBar({ status, onLeave, children }: { status: ReactNode; onLeave: () => void; children?: ReactNode }) {
  const leave = () => {
    if (document.fullscreenElement) toggleFullscreen();
    onLeave();
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {status}
      {children}
      <button type="button" onClick={leave} title="Volver al monitoreo general" className={DESK_BUTTON}>
        <LogOut aria-hidden className="h-3.5 w-3.5" />
        Cerrar
      </button>
    </div>
  );
}

/**
 * Todo Macro a la vista, para dejar abierto en un monitor grande: tablas a la izquierda, el gráfico del
 * renglón elegido al medio y la agenda a la derecha. `globals.css` agranda la letra con el monitor.
 */
export function DeskView(props: DeskViewProps) {
  const { board, netReserves, status, onLeave, onOpen, notice, todayISO, series, liveRisk, session, futuresDate, futuresOrigin } = props;
  const market = useMemo(
    () => buildDeskMarket({ market: props.market, series, todayISO, calendar: board.calendar.events, netReserves, liveRisk, sessionISO: session }),
    [props.market, series, todayISO, board.calendar, netReserves, liveRisk, session]
  );
  const economy = useMemo(() => buildEconomyRows(series, todayISO, board.calendar.events), [series, todayISO, board.calendar]);
  const rows = useMemo<Drawable[]>(() => [...market, ...economy], [market, economy]);
  const groups = useMemo(
    () => [
      ...[...new Set(market.map((r) => r.group))].map((label) => ({ label, rows: market.filter((r) => r.group === label) })),
      { label: "Economía", rows: economy },
    ],
    [market, economy]
  );

  const [selection, setSelection] = useState(() => readSelection(new URLSearchParams(window.location.search), rows));
  const [openedAt] = useState(() => new Date().toISOString());
  const change = (next: DeskSelection) => {
    setSelection(next);
    writeSelection(next);
  };
  const select = (id: DeskRowId) => {
    change(selectRow(rows, selection, id));
    // En una columna el gráfico queda arriba, fuera de la vista.
    const chart = document.getElementById("macro-mesa-grafico-titulo");
    if (chart && chart.getBoundingClientRect().top < 0) chart.scrollIntoView({ block: "center" });
  };

  useLayoutEffect(() => {
    document.documentElement.dataset.mesa = "";
    return () => {
      delete document.documentElement.dataset.mesa;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isFreeKey(event)) return;
      if (event.key.toLowerCase() === "f" && document.fullscreenEnabled) return toggleFullscreen();
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (step === 0) return;
      // Si la página no entra entera, las flechas la desplazan, salvo parado en un renglón.
      const isOnRow = document.activeElement?.id.startsWith(rowButtonId("" as DeskRowId)) ?? false;
      const scrolls = document.documentElement.scrollHeight > window.innerHeight + 1;
      if (scrolls && !isOnRow) return;
      const next = rows[rows.findIndex((r) => r.id === selection.row) + step];
      if (!next) return;
      event.preventDefault();
      const chosen = selectRow(rows, selection, next.id);
      setSelection(chosen);
      writeSelection(chosen);
      if (isOnRow) document.getElementById(rowButtonId(next.id))?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rows, selection]);

  const isFullscreen = useSyncExternalStore(subscribeFullscreen, () => document.fullscreenElement !== null, () => false);
  const row = rows.find((r) => r.id === selection.row)!;
  const card = ROW_CARD[row.id];
  const topic = topicOf(card);
  const arrival = latestArrival(rows, board);
  const futuresNote = describeFutures(futuresOrigin, futuresDate);
  const table = { selected: selection.row, versus: selection.versus, onSelect: select, openedAt, arrivedAt: (r: Drawable) => arrivedToday(r, board, todayISO) };

  return (
    <section aria-labelledby="macro-general-titulo" className="flex min-w-0 flex-1 flex-col gap-2.5">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-4">
          <h1 id="macro-general-titulo" tabIndex={-1} className="outline-none text-lg font-semibold leading-snug text-[var(--ink-primary)]">
            Macro
          </h1>
          {arrival && (
            <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
              Último dato que entró: <span className="text-[var(--ink-primary)]">{arrival.row.label} {arrival.row.measure.value(arrival.row.points.at(-1)![1])}</span>, {formatDateTimeAR(arrival.seenAt)}
            </p>
          )}
        </div>
        <DeskBar status={status} onLeave={onLeave}>
          <DataStatus {...props} />
          <CopyButton label="Copiar enlace" title="Abre esta misma pantalla, con el mismo gráfico y los supuestos cargados" icon={Link2} onCopy={() => navigator.clipboard.writeText(window.location.href).then(() => "Copiado")} />
          <CopyButton
            label="Copiar tablas"
            title="Mercado y Economía, para pegar en una planilla o en un mail"
            icon={Table2}
            onCopy={() => copyTable(toClipboardTable(buildDeskCells(market, economy))).then(() => "Copiadas")}
          />
          {document.fullscreenEnabled && (
            <button type="button" onClick={toggleFullscreen} title="Tecla F" className={DESK_BUTTON}>
              {isFullscreen ? <Minimize2 aria-hidden className="h-3.5 w-3.5" /> : <Maximize2 aria-hidden className="h-3.5 w-3.5" />}
              {isFullscreen ? "Salir de pantalla completa" : "Pantalla completa"}
            </button>
          )}
        </DeskBar>
      </header>
      {notice && (
        <div className="-mt-2.5 empty:hidden">
          <SourceIssue text={notice} />
        </div>
      )}
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-2.5 xl:grid-cols-[45.5rem_minmax(0,1fr)] min-[110rem]:grid-cols-[45.5rem_minmax(0,1fr)_22.75rem]">
        <div className={COLUMN}>
          <DeskMarketTable rows={market} {...table} className="order-2 xl:order-1 min-[110rem]:flex-1" />
          <DeskEconomyTable rows={economy} {...table} className="order-3" />
        </div>
        <div className={COLUMN}>
          <DeskChart
            row={row}
            versus={rows.find((r) => r.id === selection.versus) ?? null}
            months={selection.months}
            groups={groups}
            onChange={(part) => change({ ...selection, ...part })}
            onOpen={topic ? () => onOpen(topic, card) : null}
            className="order-1 min-h-[30rem] xl:order-2 min-[110rem]:min-h-[25rem] min-[110rem]:flex-1"
          />
          <ExpectationsTable
            months={props.expectations}
            futuresNote={futuresNote}
            issue={futuresOrigin === "respaldo" ? STORED_FUTURES : null}
            dense
            className="order-4 xl:order-5 xl:col-span-2"
          />
        </div>
        <div className={COLUMN}>
          <ReleasesPanel
            rows={props.agenda}
            calendar={props.calendar}
            untilISO={props.agendaUntil}
            dense
            todayISO={todayISO}
            issue={props.calendarIssue}
            onOpen={() => onOpen("proximos")}
            className="order-5 xl:order-4"
          />
          {props.election && (
            <ElectionPanel reading={props.election} priceDate={props.priceDate} futuresNote={futuresNote} dense onOpen={() => onOpen("eleccion")} className="order-6" />
          )}
          <ImpactPanel {...props.impact} dense onOpen={() => onOpen("bonos")} className="@container order-7 min-[110rem]:flex-1" />
        </div>
      </div>
    </section>
  );
}
