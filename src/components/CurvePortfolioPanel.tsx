"use client";

import { useMemo, useState } from "react";
import type { DiscountCurveResolver } from "@/engine/dcfEngine";
import type { BondValuation } from "@/types/turbonos";
import { formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { buildStructures, computeRollDown } from "@/engine/curveAnalyticsEngine";
import { NumericInput } from "./NumericInput";
import { HeldMark } from "./HeldMark";
import { InfoTip } from "./InfoTip";

const cardClass =
  "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]";
const th = "px-2 py-2 text-right";

function tone(v: number): string {
  if (v > 0.02) return "text-[var(--signal-pos)]";
  if (v < -0.02) return "text-[var(--signal-neg)]";
  return "text-[var(--ink-secondary)]";
}

const STRUCTURE_INFO: Record<"bullet" | "barbell" | "ladder", { name: string; when: string }> = {
  bullet: {
    name: "Bullet",
    when: "Calce exacto con un pasivo o fecha; expuesto a lo que pase en ese nodo.",
  },
  barbell: {
    name: "Barbell",
    when: "Más convexidad para la misma duration y liquidez en el corto para comprar caídas. Sufre con suba de tasas cortas.",
  },
  ladder: {
    name: "Ladder",
    when: "Flujo escalonado y menos riesgo de timing; menos explosivo en un rally.",
  },
};

export function CurvePortfolioPanel({
  valuations,
  marketCurve,
  onSelectBond,
}: {
  valuations: BondValuation[];
  /** Curva de mercado: los soberanos se deslizan flujo por flujo sobre ella. */
  marketCurve?: DiscountCurveResolver;
  onSelectBond: (ticker: string) => void;
}) {
  const [horizonDays, setHorizonDays] = useState<number>(180);
  const [group, setGroup] = useState<"USD" | "FIXED">("USD");
  const [targetDuration, setTargetDuration] = useState<number>(3);
  const [law, setLaw] = useState<"ALL" | "NY" | "ARG">("ALL");

  const roll = useMemo(() => computeRollDown(valuations, horizonDays, marketCurve), [valuations, horizonDays, marketCurve]);
  const rollRows = roll.filter((r) => {
    const v = valuations.find((x) => x.bond.ticker === r.ticker);
    return group === "USD" ? v?.bond.type === "HARD_DOLLAR" : v?.bond.type === "FIXED";
  });

  const candidates = useMemo(
    () =>
      valuations.filter(
        (v) =>
          v.bond.type === "HARD_DOLLAR" &&
          (law === "ALL" || (law === "NY" ? v.bond.law === "NY" : v.bond.law !== "NY"))
      ),
    [valuations, law]
  );
  const structures = useMemo(() => buildStructures(candidates, targetDuration), [candidates, targetDuration]);

  return (
    <div className="space-y-4">
      <section className={cardClass}>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-2xl">
            <div className="flex items-center gap-0.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                Retorno esperado con curva estática: carry + roll-down
              </h3>
              <InfoTip label="Retorno esperado con curva estática">
                Si la curva no se mueve, cada bono rinde su propia TIR (carry) más lo que gana o pierde al
                deslizarse a un plazo más corto (roll-down).{" "}
                {group === "USD"
                  ? "Cada pago se descuenta al horizonte con la curva de hoy. La prima de los Bonares por el cambio de gobierno queda en su fecha, diciembre de 2027: se acerca con el paso del tiempo."
                  : "En una curva positiva el roll-down suma; en una invertida resta."}{" "}
                No reinvierte cupones. Quedan afuera los bonos con puntas muy abiertas.
                {rollRows.some((r) => r.isSteepSegment)
                  ? " ≈ marca un roll orientativo: la curva cambia más de 2,5 puntos en ese tramo y el número depende del ajuste."
                  : ""}
              </InfoTip>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[0.6875rem]">
            <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5">
              {(
                [
                  ["USD", "Soberanos USD"],
                  ["FIXED", "Tasa fija"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setGroup(k)}
                  className={`rounded-md px-2 py-0.5 font-semibold cursor-pointer ${group === k ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs" : "text-[var(--ink-muted)]"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5">
              {[90, 180, 365].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setHorizonDays(d)}
                  className={`rounded-md px-2 py-0.5 font-mono font-semibold cursor-pointer ${horizonDays === d ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs" : "text-[var(--ink-muted)]"}`}
                >
                  {d === 365 ? "12m" : `${d / 30}m`}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <th className="py-2 pl-3 pr-2 text-left">Bono</th>
                <th className={th}>Años</th>
                <th className={th}>TIR hoy</th>
                <th className={th}>TIR al horizonte</th>
                <th className={th}>Carry</th>
                <th className={th}>Roll-down</th>
                <th className="py-2 pl-2 pr-3 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
              {rollRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-4 text-center font-sans text-[var(--ink-muted)]">
                    Hacen falta al menos dos bonos con precio en el grupo.
                  </td>
                </tr>
              ) : (
                rollRows.map((r) => (
                  <tr key={r.ticker} className="cursor-pointer hover:bg-[var(--surface-hover)]" onClick={() => onSelectBond(r.ticker)}>
                    <td className="whitespace-nowrap py-2 pl-3 pr-2 font-bold text-[var(--ink-primary)]">
                      {r.quoteTicker} <HeldMark ticker={r.ticker} />
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-muted)]">{formatNumberAR(r.yearsToMaturity, 2)}</td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">{formatPct(r.yieldPct, 2)}</td>
                    <td className="px-2 py-2 text-right text-[var(--ink-muted)]">{formatPct(r.horizonYieldPct, 2)}</td>
                    <td className={`px-2 py-2 text-right ${tone(r.carryPct)}`}>{formatPct(r.carryPct, 2, true)}</td>
                    <td className={`px-2 py-2 text-right font-semibold ${tone(r.rollDownPct)}`}>{r.isSteepSegment ? "≈ " : ""}{formatPct(r.rollDownPct, 2, true)}</td>
                    <td className={`py-2 pl-2 pr-3 text-right font-bold ${tone(r.totalPct)}`}>{formatPct(r.totalPct, 2, true)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className={cardClass}>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-2xl">
            <div className="flex items-center gap-0.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                Constructor de cartera: bullet, barbell o ladder
              </h3>
              <InfoTip label="Constructor de cartera">
                <p>
                  Tres maneras de armar la cartera soberana en dólares para una duration objetivo, con su
                  convexidad, TIR ponderada y flujo de los próximos 12 meses.
                </p>
                <p className="mt-1.5">Flujo 12m: cupones y amortizaciones por cada USD 100.000 invertidos.</p>
              </InfoTip>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[0.6875rem] text-[var(--ink-muted)]">
            <label className="flex items-center gap-1">
              Duration objetivo
              <NumericInput
                value={targetDuration}
                onChange={(v) => v !== undefined && v > 0 && setTargetDuration(v)}
                decimals={2}
                suffix="años"
                className="w-20"
                ariaLabel="Duration objetivo"
              />
            </label>
            <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5">
              {(
                [
                  ["ALL", "Todos"],
                  ["NY", "Ley NY"],
                  ["ARG", "Ley ARG"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setLaw(k)}
                  className={`rounded-md px-2 py-0.5 font-semibold cursor-pointer ${law === k ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs" : "text-[var(--ink-muted)]"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        {structures.length === 0 ? (
          <div className="py-4 text-center text-xs text-[var(--ink-muted)]">Sin soberanos con precio.</div>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            {structures.map((st) => (
              <article key={st.kind} className="rounded-lg border border-[var(--border-hairline)] p-3">
                <div className="flex items-baseline justify-between">
                  <h4 className="text-sm font-bold text-[var(--ink-primary)]">{STRUCTURE_INFO[st.kind].name}</h4>
                  <span className="font-mono text-[0.6875rem] text-[var(--ink-muted)]">MD {formatNumberAR(st.durationYears, 2)}</span>
                </div>
                <p className="mt-0.5 text-[0.6875rem] text-[var(--ink-muted)]">{STRUCTURE_INFO[st.kind].when}</p>
                <div className="mt-2 grid grid-cols-3 gap-2 font-mono text-[0.6875rem]">
                  <div>
                    <div className="font-sans text-[0.625rem] uppercase text-[var(--ink-muted)]">TIR</div>
                    <div className="font-bold text-[var(--ink-primary)]">{formatPct(st.yieldPct, 2)}</div>
                  </div>
                  <div>
                    <div className="font-sans text-[0.625rem] uppercase text-[var(--ink-muted)]">Convexidad</div>
                    <div className="font-bold text-[var(--ink-primary)]">{formatNumberAR(st.convexity, 1)}</div>
                  </div>
                  <div>
                    <div className="font-sans text-[0.625rem] uppercase text-[var(--ink-muted)]">Flujo 12m</div>
                    <div className="font-bold text-[var(--ink-primary)]">{formatMoney(st.cashflow12mPer100k, "USD")}</div>
                  </div>
                </div>
                <div className="mt-2 space-y-0.5 font-mono text-[0.6875rem] text-[var(--ink-secondary)]">
                  {st.legs.map((l) => (
                    <div key={l.ticker} className="flex justify-between">
                      <span>
                        <button type="button" className="cursor-pointer hover:underline" onClick={() => onSelectBond(l.ticker)}>
                          {l.quoteTicker}
                        </button>{" "}
                        <HeldMark ticker={l.ticker} />
                      </span>
                      <span>
                        {formatPct(l.weight * 100, 1)} · MD {formatNumberAR(l.modifiedDuration, 2)}
                      </span>
                    </div>
                  ))}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
