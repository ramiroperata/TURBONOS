"use client";

import { Fragment, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { TriangleAlert } from "lucide-react";
import { toDateISO } from "@/engine/macro/chartRows";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatMonthTick } from "@/lib/macro/formatMacro";
import type { MacroPoint } from "@/types/macro";
import { HelpSlot, InfoTip } from "../InfoTip";

/** Color por serie, igual en toda la vista: el dólar y las barras en dorado, la referencia en azul. */
export const MAIN_COLOR = "var(--data-series-1)";
export const REFERENCE_COLOR = "var(--data-series-2)";

const AXIS_TICK = { fontSize: "0.6875rem", fill: "var(--ink-secondary)", fontFamily: "var(--font-mono)" };

export const GRID_PROPS = { strokeDasharray: "3 3", vertical: false, stroke: "var(--border-hairline)" } as const;

export const Y_AXIS_PROPS = { tick: AXIS_TICK, tickLine: false, axisLine: false, width: 51 } as const;

const X_AXIS_BASE = {
  tick: AXIS_TICK,
  tickLine: false,
  axisLine: { stroke: "var(--border-strong)" },
  interval: "equidistantPreserveStart",
  minTickGap: 14,
} as const;

/** Eje por rueda: sin huecos de fin de semana. */
export const SESSION_AXIS_PROPS = { ...X_AXIS_BASE, dataKey: "date", tickFormatter: formatMonthTick } as const;

/** Eje de tiempo real, para datos que no caen todos los días. */
export const TIME_AXIS_PROPS = {
  ...X_AXIS_BASE,
  dataKey: "ts",
  type: "number",
  scale: "time",
  domain: ["dataMin", "dataMax"],
  tickFormatter: (ts: number) => formatMonthTick(toDateISO(ts)),
} as const;

/** Primera rueda de cada mes: ahí va la marca del eje. */
export function monthTicksOf(rows: ReadonlyArray<{ date: string }>): string[] {
  return rows.flatMap((row, i) => (i > 0 && rows[i - 1].date.slice(0, 7) !== row.date.slice(0, 7) ? [row.date] : []));
}

/** Datos mensuales: enero siempre lleva marca, porque es la que dice el año. */
export function yearTicksOf(rows: ReadonlyArray<{ date: string }>): string[] {
  const months = rows.length > 36 ? ["01"] : ["01", "07"];
  return rows.flatMap(({ date }) => (months.includes(date.slice(5, 7)) ? [date] : []));
}

export function MacroCard({
  id,
  title,
  note,
  controls,
  issue,
  className = "",
  children,
}: {
  id: string;
  title: string;
  note: ReactNode;
  controls?: ReactNode;
  /** Qué falla en las fuentes de esta tarjeta. */
  issue?: string | null;
  className?: string;
  children: ReactNode;
}) {
  const [helpSlot, setHelpSlot] = useState<HTMLElement | null>(null);
  return (
    <section
      id={id}
      aria-labelledby={`${id}-titulo`}
      className={`flex min-w-0 scroll-mt-36 flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)] ${className}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2.5">
        <div className="min-w-0 flex-1 basis-56">
          <h3 id={`${id}-titulo`} className="inline text-[0.9375rem] font-semibold leading-snug text-[var(--ink-primary)]">
            {title}
          </h3>
          {/* Acá va lo que la tarjeta explica con `HowItWorks`. Sin explicación no hay ícono. */}
          <InfoTip label={title} className="ml-0.5">
            <div ref={setHelpSlot} data-help className="space-y-2" />
          </InfoTip>
          <p className="mt-0.5 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{note}</p>
        </div>
        {controls}
      </div>
      {issue && <SourceIssue text={issue} />}
      <HelpSlot value={helpSlot}>
        <div className="mt-3 flex min-w-0 flex-1 flex-col">{children}</div>
      </HelpSlot>
    </section>
  );
}

export interface Figure {
  label: string;
  value: string;
  /** Contra qué se compara, o de qué fecha es. */
  hint?: string;
  /** Qué mide y cómo se calcula: va detrás de un ícono. */
  help?: ReactNode;
}

/** El ícono va pegado a la última palabra: si no entra en el renglón, bajan juntos. */
function LabelWithHelp({ label, help }: { label: string; help: ReactNode }) {
  const lastWord = label.lastIndexOf(" ") + 1;
  return (
    <>
      {label.slice(0, lastWord)}
      <span className="whitespace-nowrap">
        {label.slice(lastWord)}
        <InfoTip label={label} className="whitespace-normal">
          {help}
        </InfoTip>
      </span>
    </>
  );
}

/** Los números de la tarjeta, arriba del gráfico. */
export function Figures({ items }: { items: readonly Figure[] }) {
  if (items.length === 0) return null;
  return (
    <dl className="mb-3 grid grid-cols-2 gap-x-4 gap-y-3 @2xl:flex @2xl:flex-wrap @2xl:gap-x-8">
      {items.map(({ label, value, hint, help }) => (
        <div key={label} className="min-w-0">
          <dt className="text-[0.8125rem] text-[var(--ink-secondary)]">
            {help ? <LabelWithHelp label={label} help={help} /> : label}
          </dt>
          <dd>
            <span className="text-lg font-semibold tabular-nums text-[var(--ink-primary)]">{value}</span>
            {hint && <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{hint}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Un dato o una salvedad de la tarjeta que tiene que verse siempre, como lo que quedó afuera de la cuenta. */
export function CardNote({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-pretty text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{children}</p>;
}

/**
 * Cómo se hace la cuenta y qué límites tiene. En una tarjeta va detrás del ícono del título, esté donde
 * esté en su contenido. Lo que falta o quedó afuera va con `CardNote`, a la vista.
 */
export function HowItWorks({ children }: { children: ReactNode }) {
  const slot = useContext(HelpSlot);
  if (slot === undefined) return <CardNote>{children}</CardNote>;
  return (
    slot &&
    createPortal(
      <div onClick={(e) => e.stopPropagation()} className="space-y-1.5 text-pretty">
        {children}
      </div>,
      slot
    )
  );
}

export function SourceIssue({ text }: { text: string }) {
  return (
    <p className="mt-2.5 flex items-start gap-2 rounded-lg bg-[var(--signal-warn-soft)] px-2.5 py-1.5 text-[0.8125rem] leading-snug text-[var(--ink-primary)]">
      <TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--signal-warn)]" />
      {text}
    </p>
  );
}

export function EmptyChart({ text }: { text: string }) {
  return (
    <p className="flex min-h-40 flex-1 items-center justify-center rounded-lg bg-[var(--surface-subtle)] px-6 text-center text-[0.8125rem] text-[var(--ink-secondary)]">
      {text}
    </p>
  );
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex shrink-0 items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`min-h-8 cursor-pointer rounded-md px-2.5 text-[0.8125rem] font-medium transition-colors ${
            option.value === value
              ? "bg-[var(--surface-panel)] text-[var(--ink-primary)]"
              : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Alterna entre el gráfico y sus números: la tabla es la versión para leer sin ver el dibujo. */
export function TableToggle({
  shown,
  onToggle,
  tableLabel = "Ver como tabla",
}: {
  shown: boolean;
  onToggle: () => void;
  tableLabel?: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="mt-2 inline-flex min-h-8 cursor-pointer items-center self-start text-[0.8125rem] text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
    >
      {shown ? "Ver el gráfico" : tableLabel}
    </button>
  );
}

/**
 * El dibujo se anuncia como una imagen con su resumen; los números están en la tabla. Ocupa el
 * alto que sobra en la tarjeta: va aparte del flujo para que el gráfico no empuje a la fila.
 */
export function ChartFrame({ label, className, children }: { label: string; className: string; children: ReactNode }) {
  return (
    <div role="img" aria-label={label} className={`relative w-full min-w-0 flex-1 ${className}`}>
      <div className="absolute inset-0">{children}</div>
    </div>
  );
}

const isFilled = (mark: string) => mark === "bar" || mark === "dot" || mark === "diamond";

export function Legend({ items }: { items: ReadonlyArray<{ label: string; color: string; mark: "line" | "dashed" | "bar" | "ring" | "dot" | "diamond" }> }) {
  return (
    <ul className="mb-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.8125rem] text-[var(--ink-secondary)]">
      {items.map(({ label, color, mark }) => (
        <li key={label} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden
            className={
              isFilled(mark)
                ? `h-2.5 w-2.5 ${mark === "dot" ? "rounded-full" : mark === "diamond" ? "rotate-45" : "rounded-[3px]"}`
                : mark === "ring"
                  ? "h-2.5 w-2.5 rounded-full border-2"
                  : `w-4 border-t-2 ${mark === "dashed" ? "border-dashed" : ""}`
            }
            style={isFilled(mark) ? { backgroundColor: color } : { borderColor: color }}
          />
          {label}
        </li>
      ))}
    </ul>
  );
}

export function TooltipBox({
  date,
  title,
  rows,
  note,
}: {
  date?: string;
  title?: string;
  rows: ReadonlyArray<{ label: string; value: string; color?: string }>;
  note?: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-2 text-[0.8125rem] shadow-[var(--shadow-popover)]">
      <p className="font-medium text-[var(--ink-primary)]">{title ?? (date ? formatDateAR(date) : "")}</p>
      <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
        {rows.map(({ label, value, color }) => (
          <div key={label} className="contents">
            <dt className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
              {color && <span aria-hidden className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />}
              {label}
            </dt>
            <dd className="text-right font-mono tabular-nums text-[var(--ink-primary)]">{value}</dd>
          </div>
        ))}
      </dl>
      {note && <p className="mt-1.5 max-w-64 whitespace-normal border-t border-[var(--border-hairline)] pt-1.5 text-xs leading-snug text-[var(--ink-secondary)]">{note}</p>}
    </div>
  );
}

/** Texto con **negrita**. */
export function RichText({ text }: { text: string }) {
  return text.split("**").map((part, i) =>
    i % 2 === 1 ? (
      <strong key={i} className="font-semibold text-[var(--ink-primary)]">
        {part}
      </strong>
    ) : (
      part
    )
  );
}

export function Insight({ children }: { children: ReactNode }) {
  return <p className="text-pretty text-sm leading-relaxed text-[var(--ink-secondary)]">{children}</p>;
}

const SPARK = { width: 120, height: 28 };

/** Línea chica con el último año. El punto marca el último dato. El alto va en `className`. */
export function Sparkline({ points, className = "h-7" }: { points: readonly MacroPoint[]; className?: string }) {
  if (points.length < 2) return <div aria-hidden className={className} />;
  const values = points.map(([, v]) => v);
  const crossesZero = Math.min(...values) < 0;
  const lo = Math.min(...values);
  const span = Math.max(...values) - lo || 1;
  const x = (i: number) => (i / (points.length - 1)) * SPARK.width;
  const y = (v: number) => 2 + (1 - (v - lo) / span) * (SPARK.height - 4);
  const path = values.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return (
    // El margen deja lugar al punto, que se dibuja aparte para que no se deforme al estirar la línea.
    <div aria-hidden className={`relative mr-1.5 ${className}`}>
      <svg viewBox={`0 0 ${SPARK.width} ${SPARK.height}`} preserveAspectRatio="none" className="h-full w-full overflow-visible">
        {crossesZero && (
          <line x1={0} x2={SPARK.width} y1={y(0)} y2={y(0)} stroke="var(--border-strong)" vectorEffect="non-scaling-stroke" />
        )}
        <path d={path} fill="none" stroke={MAIN_COLOR} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <span
        className="absolute h-1.5 w-1.5 -translate-y-1/2 translate-x-1/2 rounded-full"
        style={{ right: 0, top: `${(y(values[values.length - 1]) / SPARK.height) * 100}%`, backgroundColor: MAIN_COLOR }}
      />
    </div>
  );
}

const TH = "py-2 text-[0.8125rem] font-medium text-[var(--ink-secondary)]";
const TD = "py-2 align-baseline text-[0.8125rem]";
/** Columnas que ocupa el detalle de una fila: las que se ven en el celular. */
const DETAIL_COLUMNS = 3;

export interface DataColumn<Row> {
  key: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  align?: "left" | "right";
  className?: string;
}

/**
 * Tabla de datos de la vista: números a la derecha y tabulares, sin desborde horizontal. Con
 * `minHeight` ocupa el lugar del gráfico y se desplaza por adentro.
 */
export function DataTable<Row>({
  caption,
  columns,
  rows,
  rowKey,
  minHeight,
  detail,
}: {
  caption: string;
  columns: ReadonlyArray<DataColumn<Row>>;
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  minHeight?: string;
  /** Lo que se despliega debajo de una fila. null si está cerrada. */
  detail?: (row: Row) => ReactNode;
}) {
  const table = (
    <table className="w-full border-collapse">
      <caption className="sr-only">{caption}</caption>
      <thead className={minHeight ? "sticky top-0 z-10 bg-[var(--surface-panel)]" : undefined}>
        <tr className="border-b border-[var(--border-strong)]">
          {columns.map((c) => (
            <th key={c.key} scope="col" className={`${TH} ${c.align === "left" ? "pr-3 text-left" : "pl-3 text-right"} ${c.className ?? ""}`}>
              {c.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-[var(--border-hairline)]">
        {rows.map((row) => {
          const extra = detail?.(row) ?? null;
          return (
            <Fragment key={rowKey(row)}>
              <tr className={extra ? "border-b-0" : undefined}>
                {columns.map((c, i) => {
                  const align = c.align === "left" ? "pr-3 text-left" : "pl-3 text-right font-mono tabular-nums";
                  const content = c.cell(row);
                  return i === 0 ? (
                    <th key={c.key} scope="row" className={`${TD} ${align} font-normal text-[var(--ink-primary)] ${c.className ?? ""}`}>
                      {content}
                    </th>
                  ) : (
                    <td key={c.key} className={`${TD} ${align} text-[var(--ink-primary)] ${c.className ?? ""}`}>
                      {content}
                    </td>
                  );
                })}
              </tr>
              {extra && (
                <tr>
                  <td colSpan={DETAIL_COLUMNS} className="pb-3 text-[0.8125rem] text-[var(--ink-secondary)]">
                    {extra}
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
  if (!minHeight) return table;
  return (
    <div className={`relative flex-1 ${minHeight}`}>
      <div tabIndex={0} role="region" aria-label={caption} className="macro-scroll absolute inset-0 overflow-y-auto pr-1">
        {table}
      </div>
    </div>
  );
}

/** Número con signo y color de la app: suma en verde, resta en rojo. */
export function SignedNumber({ value, decimals = 0, suffix = "" }: { value: number; decimals?: number; suffix?: string }) {
  const digits = formatNumberAR(Math.abs(value), decimals);
  const isZero = !/[1-9]/.test(digits);
  return (
    <span className={isZero ? undefined : value > 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}>
      {isZero ? digits : `${value > 0 ? "+" : "-"}${digits}`}
      {suffix}
    </span>
  );
}
