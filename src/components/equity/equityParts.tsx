"use client";

import type { ReactNode } from "react";
import { RotateCw, TriangleAlert } from "lucide-react";
import { formatDateAR, formatNumberAR, formatTimeAR } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import type { EquityPeriod, EquitySource, PeriodReturn } from "@/types/equity";
import { SignedNumber } from "../macro/parts";

export const CARD = "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[var(--shadow-card)]";

/** La rueda de la que son los precios. */
export interface EquitySession {
  iso: string;
  isOpen: boolean;
  /** Qué parte de la rueda pasó, de 0 a 1. */
  elapsed: number;
}

/** Cómo está la historia de precios: mientras llega, un retorno que falta todavía no es un "sin dato". */
export type HistoryStatus = "loading" | "partial" | "ready" | "error";

export const SOURCE_NAME: Record<EquitySource, string> = {
  iol: "IOL",
  data912: "Data912",
  bymadata: "BYMADATA",
  history: "último cierre guardado",
};

/** Precio en pesos. Los que valen centavos llevan un decimal más, que es donde se mueven. */
export const priceText = (value: number): string => formatNumberAR(value, value < 1 ? 3 : 2);

export const plural = (n: number, one: string, many: string): string => `${formatNumberAR(n, 0)} ${n === 1 ? one : many}`;

/** "15:04" */
export const clockAR = (timestamp: string): string => formatTimeAR(timestamp).slice(0, 5);

/** "15" o "15:30" */
export const hourText = (minutes: number): string =>
  `${Math.floor(minutes / 60)}${minutes % 60 === 0 ? "" : `:${String(minutes % 60).padStart(2, "0")}`}`;

/** Un dato que falta: chico, gris y con el motivo. */
export function Missing({ text = "sin dato", why }: { text?: string; why: string }) {
  return (
    <span title={why} className="whitespace-nowrap font-sans text-[0.6875rem] font-normal text-[var(--ink-secondary)]">
      {text}
      <span className="sr-only">. {why}</span>
    </span>
  );
}

/** Lo que todavía está llegando. */
export function Pending() {
  return (
    <span className="text-[var(--ink-muted)]">
      <span aria-hidden>…</span>
      <span className="sr-only">cargando</span>
    </span>
  );
}

const MISSING_RETURN: Record<NonNullable<PeriodReturn["missing"]>, { text: string; why: string }> = {
  noHistory: { text: "sin historia", why: "Ninguna fuente trae los cierres anteriores de este papel." },
  late: { text: "sin historia", why: "La historia de este papel empieza después de la fecha contra la que se mide." },
  gaps: { text: "sin dato", why: "Faltan cierres cerca de la fecha contra la que se mide." },
  notTraded: { text: "no operó", why: "No operó desde la fecha contra la que se mide." },
  noFx: { text: "sin dato", why: "Falta el dólar o el CER de alguna de las dos fechas." },
};

export const NOT_TRADED_WHY = "No operó en la última rueda.";

/** Un retorno con signo y color, o por qué no está. */
export function ReturnValue({ period, value, history }: { period: EquityPeriod; value: PeriodReturn; history: HistoryStatus }) {
  if (value.pct !== null) {
    return (
      <span title={value.baseDate ? `Contra el cierre del ${formatDateAR(value.baseDate)}` : undefined}>
        <SignedNumber value={value.pct} decimals={period === "DAY" ? 2 : 1} suffix="%" />
      </span>
    );
  }
  if (value.missing === "notTraded") {
    return <Missing text="no operó" why={period === "DAY" ? NOT_TRADED_WHY : MISSING_RETURN.notTraded.why} />;
  }
  if (history === "loading" || (history === "partial" && value.missing === "noHistory")) return <Pending />;
  if (history === "error") return <Missing why="No responde la historia de precios." />;
  if (period === "DAY" && value.missing === "noHistory") return <Missing why="No se sabe si la variación que informa la fuente es de la última rueda." />;
  return value.missing ? <Missing {...MISSING_RETURN[value.missing]} /> : <Missing why="Falta un dato para la cuenta." />;
}

/** Marca de poca liquidez. En una tabla angosta se acorta. */
export function ThinTag() {
  return (
    <span
      title="Opera poco: el precio puede ser viejo y vender puede costar."
      className="shrink-0 whitespace-nowrap rounded border border-[var(--border-strong)] px-1 font-sans text-[0.625rem] font-medium leading-[1.4] text-[var(--ink-secondary)]"
    >
      <span className="@max-[40rem]:sr-only">opera </span>poco
    </span>
  );
}

/** Operado sobre lo normal: "0,02", "1,35", "12,4". */
export const volumeRatioText = (ratio: number) => formatNumberAR(ratio, ratio >= 100 ? 0 : ratio >= 10 ? 1 : 2);

/** De cuándo es el precio: la hora de la consulta con la rueda abierta y la fecha en el resto. */
export function PriceDate({
  date,
  session,
  updatedAt,
  history,
}: {
  date: string | null;
  session: EquitySession;
  updatedAt: string | null;
  history: HistoryStatus;
}) {
  if (date === null) {
    // Con el mercado cerrado la fecha sale de la historia.
    if (history === "loading" || history === "partial") return <Pending />;
    return <Missing text="sin fecha" why="La fuente no informa de qué rueda es el precio." />;
  }
  if (date === session.iso) {
    return session.isOpen && updatedAt ? (
      <span title="Hora de la última consulta">{clockAR(updatedAt)}</span>
    ) : (
      <span title={`Cierre del ${formatDateAR(date)}`}>{formatDayMonth(date)}</span>
    );
  }
  return (
    <span title={`Último precio del ${formatDateAR(date)}: no es de la última rueda`} className="text-[var(--signal-warn)]">
      {date.slice(0, 4) === session.iso.slice(0, 4) ? formatDayMonth(date) : formatDateAR(date)}
    </span>
  );
}

/** Los números de arriba, en una sola tarjeta para que ocupen poco alto. */
export function StatStrip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <dl
      aria-label={label}
      className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--border-hairline)] shadow-[var(--shadow-card)] sm:grid-cols-3 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none"
    >
      {children}
    </dl>
  );
}

export function Stat({
  label,
  value,
  hint,
  className = "",
}: {
  label: string;
  /** null: falta el dato. */
  value: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`min-w-0 bg-[var(--surface-panel)] px-3.5 py-2.5 ${className}`}>
      <dt className="text-xs text-[var(--ink-secondary)]">{label}</dt>
      <dd>
        {value === null ? (
          <span className="block text-[0.8125rem] leading-[1.625rem] text-[var(--ink-secondary)]">sin dato</span>
        ) : (
          <span className="block text-lg font-semibold leading-[1.625rem] text-[var(--ink-primary)]">{value}</span>
        )}
        {hint && <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{hint}</span>}
      </dd>
    </div>
  );
}

const RETRY =
  "inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-2.5 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]";

/** Una fuente que falla, con lo que sigue sirviendo y cómo pedirla otra vez. */
export function RetryNotice({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-lg bg-[var(--signal-warn-soft)] px-2.5 py-1.5 text-[0.8125rem] leading-snug text-[var(--ink-primary)]"
    >
      <span className="flex min-w-0 flex-1 basis-56 items-start gap-2">
        <TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--signal-warn)]" />
        {text}
      </span>
      <button type="button" onClick={onRetry} className={RETRY}>
        <RotateCw aria-hidden className="h-3.5 w-3.5" />
        Reintentar
      </button>
    </div>
  );
}

/** Nada contestó: no hay tabla que mostrar. */
export function NoData({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="alert" className={`${CARD} flex flex-col items-center gap-3 px-6 py-12 text-center`}>
      <p className="max-w-md text-sm text-[var(--ink-primary)]">{text}</p>
      <button type="button" onClick={onRetry} className={RETRY}>
        <RotateCw aria-hidden className="h-3.5 w-3.5" />
        Reintentar
      </button>
    </div>
  );
}

export function TableSkeleton({ label }: { label: string }) {
  return (
    <div role="status" className={`${CARD} space-y-3 p-4 motion-safe:animate-pulse`}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: 10 }, (_, i) => (
        <div key={i} className="h-8 rounded-md bg-[var(--surface-subtle)]" />
      ))}
    </div>
  );
}

/** Lo que hay que saber para leer los números, al pie. */
export function Notes({ items }: { items: readonly ReactNode[] }) {
  return (
    <ul className="space-y-1 px-1 text-xs leading-snug text-[var(--ink-secondary)]">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}
