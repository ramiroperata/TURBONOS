"use client";

import { useMemo } from "react";
import type { GlobalForwards } from "@/engine/globalForwards";
import { teaToUnit, usdYieldLabel } from "@/engine/yieldDisplay";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import type { UsdPriceBasis, UsdYieldConvention } from "@/types/turbonos";
import { InfoTip } from "./InfoTip";

/** Forwards de los Globales entre vencimientos, con el rango que deja el ajuste de la curva. */
export function GlobalForwardsPanel({
  getForwards,
  usdPriceBasis,
  usdYieldConvention,
}: {
  /** Ausente si no hay Globales suficientes para ajustar la curva cero. */
  getForwards?: () => GlobalForwards;
  usdPriceBasis: UsdPriceBasis;
  usdYieldConvention: UsdYieldConvention;
}) {
  const forwards = useMemo(() => getForwards?.() ?? null, [getForwards]);
  const toUnit = (teaPct: number) => teaToUnit(teaPct, usdYieldConvention);
  const unit = usdYieldLabel(usdYieldConvention).replace(/^TIR \((.*)\)$/, "$1");

  return (
    <section
      data-testid="global-forwards"
      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)]"
    >
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex items-center gap-0.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
            Forwards de los Globales ({unit})
          </h3>
          <InfoTip label="Forwards de los Globales">
            <p>Tasa anual implícita desde el vencimiento de la fila hasta el de la columna</p>
            <p className="mt-1.5">
              Resaltados, los tramos consecutivos. Debajo de cada tasa, entre qué valores queda si se saca un Global por
              vez de la curva: cuanto más ancho, menos confiable. Incluyen el riesgo de default, así que no son un
              pronóstico de tasas.
            </p>
          </InfoTip>
        </div>
      </div>
      {!forwards || forwards.nodes.length < 2 ? (
        <p className="py-4 text-center text-xs text-[var(--ink-muted)]">
          Sin dato: los Globales con precio utilizable no alcanzan para armar la curva cero.
        </p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[38.75rem] border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] font-semibold text-[var(--ink-muted)]">
                  <th scope="col" className="sticky left-0 bg-[var(--surface-panel)] py-2 pr-2 text-left">
                    Desde \ Hasta
                  </th>
                  {forwards.nodes.map((n) => (
                    <th
                      key={n.ticker}
                      scope="col"
                      title={`${n.ticker} vence el ${formatDateAR(n.maturityDate)}`}
                      className="px-1.5 py-2 text-right font-mono"
                    >
                      {n.maturityDate.slice(0, 4)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {forwards.cells.map((row, i) => (
                  <tr key={i === 0 ? "hoy" : forwards.nodes[i - 1].ticker}>
                    <th
                      scope="row"
                      className="sticky left-0 whitespace-nowrap bg-[var(--surface-panel)] py-1.5 pr-2 text-left font-mono font-bold text-[var(--ink-primary)]"
                    >
                      {i === 0 ? "Hoy (tasa cero)" : forwards.nodes[i - 1].maturityDate.slice(0, 4)}
                    </th>
                    {row.map((cell, j) => (
                      <td key={forwards.nodes[j].ticker} className="px-1.5 py-1.5 text-right font-mono tabular-nums">
                        {cell && (
                          <>
                            <div className={`font-semibold ${i === j ? "text-[var(--brand-accent)]" : "text-[var(--ink-primary)]"}`}>
                              {formatPct(toUnit(cell.forwardTeaPct), 1)}
                            </div>
                            <div className="whitespace-nowrap text-[0.625rem] text-[var(--ink-muted)]">
                              {cell.range
                                ? `${formatNumberAR(toUnit(cell.range.minTeaPct), 1)} a ${formatNumberAR(toUnit(cell.range.maxTeaPct), 1)}`
                                : "sin rango"}
                            </div>
                          </>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 space-y-1 text-[0.6875rem] text-[var(--ink-secondary)]">
            <p className={forwards.degraded ? "text-[var(--signal-warn)]" : "text-[var(--ink-muted)]"}>
              Curva cero ajustada a {forwards.nodes.length} Globales con los precios{" "}
              {usdPriceBasis === "ccl" ? "CCL (Cable)" : "MEP"} de la tabla, error medio{" "}
              {formatNumberAR(forwards.rmseBps, 0)} pb.
              {forwards.degraded && " Hay pocas cotizaciones buenas: tomala como referencia."}
            </p>
          </div>
        </>
      )}
    </section>
  );
}
