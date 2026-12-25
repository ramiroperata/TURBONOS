"use client";

import { useMemo, useState } from "react";
import { correlationMatrix, MIN_PAIRS, type CorrelationSeries } from "@/engine/portfolio/risk";
import { formatNumberAR } from "@/lib/format";
import { EmptyChart } from "./ui";

/** Tenencias que se muestran de entrada: con más, la matriz deja de leerse de un vistazo. */
const SHOWN = 12;
/** Cuánto color lleva una correlación de ±1. */
const MAX_STRENGTH = 70;

// El `+ 0` evita el "-0,00".
const coef = (value: number) => formatNumberAR(Math.round(value * 100) / 100 + 0, 2);

/** Naranja: se mueven juntos. Azul: al revés. Sin color en 0. */
function cellColor(value: number | null): string | undefined {
  if (value === null) return undefined;
  const pole = value > 0 ? "--data-series-4" : "--data-series-2";
  return `color-mix(in srgb, var(${pole}) ${Math.round(Math.abs(value) * MAX_STRENGTH)}%, var(--surface-panel))`;
}

interface Pair {
  a: CorrelationSeries;
  b: CorrelationSeries;
  value: number | null;
  sessions: number;
}

const pairText = ({ a, b, value, sessions }: Pair) =>
  `${a.label} y ${b.label}: ${value === null ? "sin dato" : coef(value)}, con ${sessions} ruedas en común`;

/** Cada activo contra los demás, el dólar y el benchmark. Se desplaza adentro de su recuadro. */
export function CorrelationMatrix({ series }: { series: readonly CorrelationSeries[] }) {
  const [showAll, setShowAll] = useState(false);
  const [active, setActive] = useState<[number, number] | null>(null);
  const assets = series.filter((s) => !s.isReference);
  const shown = useMemo(() => {
    const own = series.filter((s) => !s.isReference);
    return [...(showAll ? own : own.slice(0, SHOWN)), ...series.filter((s) => s.isReference)];
  }, [series, showAll]);
  const cells = useMemo(() => correlationMatrix(shown), [shown]);
  // El dólar y el benchmark van solo como filas: como columnas repetirían los mismos números.
  const columns = shown.filter((s) => !s.isReference);

  if (assets.length === 0 || shown.length < 2) {
    return <EmptyChart text="Hace falta al menos un activo con historia y otro para comparar." />;
  }

  const known: Pair[] = shown.flatMap((a, i) =>
    a.isReference ? [] : shown.slice(i + 1).flatMap((b, k) => (b.isReference ? [] : [{ a, b, ...cells[i][i + 1 + k] }])).filter((p) => p.value !== null)
  );
  known.sort((x, y) => y.value! - x.value!);
  const highest = known[0];
  const lowest = known.at(-1);
  const readout =
    active && shown[active[0]] && shown[active[1]]
      ? pairText({ a: shown[active[0]], b: shown[active[1]], ...cells[active[0]][active[1]] })
      : highest && lowest && highest !== lowest
        ? `Los más parecidos: ${highest.a.label} y ${highest.b.label} (${coef(highest.value!)}). Los menos: ${lowest.a.label} y ${lowest.b.label} (${coef(lowest.value!)}).`
        : highest
          ? pairText(highest)
          : `Ningún par llega a ${MIN_PAIRS} ruedas en común.`;

  return (
    <div className="flex min-w-0 flex-col">
      <p aria-live="polite" className="mb-2 min-h-9 text-[0.8125rem] leading-snug text-[var(--ink-primary)]">
        {readout}
      </p>
      <div tabIndex={0} role="region" aria-label="Matriz de correlaciones" className="macro-scroll min-w-0 overflow-x-auto pb-1">
        <table className="border-separate border-spacing-0.5" onMouseLeave={() => setActive(null)}>
          <caption className="sr-only">Correlación entre los retornos diarios de cada par de activos</caption>
          <thead>
            <tr>
              <th className="sticky left-0 z-10 bg-[var(--surface-panel)]" />
              {columns.map((s) => (
                <th key={s.id} scope="col" className="min-w-[3.1rem] px-0.5 pb-1 text-center text-xs font-medium text-[var(--ink-secondary)]">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, i) => (
              <tr key={row.id}>
                <th
                  scope="row"
                  className="sticky left-0 z-10 whitespace-nowrap bg-[var(--surface-panel)] pr-2 text-left text-xs font-medium text-[var(--ink-secondary)]"
                >
                  {row.label}
                </th>
                {columns.map((column, j) => {
                  const cell = cells[i][j];
                  const isSelf = i === j;
                  return (
                    <td
                      key={column.id}
                      title={isSelf ? undefined : pairText({ a: row, b: column, ...cell })}
                      onMouseEnter={() => setActive(isSelf ? null : [i, j])}
                      onClick={() => setActive(isSelf ? null : [i, j])}
                      className={`h-8 min-w-[3.1rem] rounded-[3px] text-center font-mono text-xs tabular-nums ${
                        isSelf ? "bg-[var(--surface-subtle)] text-[var(--ink-muted)]" : "text-[var(--ink-primary)]"
                      }`}
                      style={isSelf ? undefined : { backgroundColor: cellColor(cell.value) }}
                    >
                      {isSelf ? "1" : cell.value === null ? <span className="text-[var(--ink-secondary)]">s/d</span> : coef(cell.value)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-[var(--ink-secondary)]">
        <span className="inline-flex items-center gap-2">
          -1, al revés
          <span
            aria-hidden
            className="h-2.5 w-28 rounded-[3px]"
            style={{ backgroundImage: `linear-gradient(to right, ${cellColor(-1)}, var(--surface-panel), ${cellColor(1)})` }}
          />
          +1, juntos
        </span>
        {assets.length > SHOWN && (
          <button
            type="button"
            onClick={() => {
              setShowAll(!showAll);
              setActive(null);
            }}
            className="min-h-8 cursor-pointer underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
          >
            {showAll ? `Ver las ${SHOWN} que más pesan` : `Ver las ${assets.length} tenencias`}
          </button>
        )}
      </div>
    </div>
  );
}
