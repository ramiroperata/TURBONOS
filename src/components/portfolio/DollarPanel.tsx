"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { ShockContext } from "@/engine/bondShocks";
import { dollarSensitivity, type StressBetas } from "@/engine/portfolio/stress";
import type { BetaReading, DollarBeta } from "@/engine/portfolio/risk";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatNumberAR, formatPct } from "@/lib/format";
import type { PortfolioBook } from "@/types/portfolio";
import type { BondValuation } from "@/types/turbonos";
import { AssetBreakdown, signedMoney } from "./StressPanel";
import { Card, ChartFrame, EmptyChart, GRID_PROPS, Legend, MAIN_COLOR, REFERENCE_COLOR, SignedNumber, TooltipBox, Y_AXIS_PROPS } from "./ui";
import { HowItWorks } from "@/components/macro/TrendBlock";

const MIN_MOVE = -20;
const MAX_MOVE = 50;
const CURVE = Array.from({ length: (MAX_MOVE - MIN_MOVE) / 5 + 1 }, (_, i) => MIN_MOVE + i * 5);
const QUICK = [-10, 10, 25, 50];

const signedMove = (value: number) => `${value > 0 ? "+" : ""}${formatNumberAR(value, 0)}%`;

export function DollarPanel({
  book,
  valuations,
  ctx,
  betas,
  measured,
  historyNote,
}: {
  book: PortfolioBook;
  valuations: readonly BondValuation[];
  ctx: ShockContext | null;
  betas: StressBetas;
  /** Lo que pasó: la cartera en pesos contra el MEP. null sin historia. */
  measured: { beta: DollarBeta; coveragePct: number; from: string } | null;
  /** Por qué no hay historia, si no la hay. */
  historyNote: string;
}) {
  const [move, setMove] = useState(10);
  const result = useMemo(() => dollarSensitivity(book, valuations, ctx, betas, move), [book, valuations, ctx, betas, move]);
  const curve = useMemo(
    () =>
      CURVE.map((fx) => {
        const { pct, usdPct } = dollarSensitivity(book, valuations, ctx, betas, fx);
        return { fx, ars: pct, usd: usdPct };
      }),
    [book, valuations, ctx, betas]
  );
  const axis = buildLinearAxis(
    curve.flatMap((p) => [p.ars ?? 0, p.usd ?? 0]),
    { pad: 1 }
  );

  return (
    <div className="grid gap-4 @4xl:grid-cols-12">
      <Card
        id="pf-dolar"
        title="Si se mueve el dólar y todo lo demás queda quieto"
        note="Por cómo está armada la cartera. Oficial, MEP y CCL se mueven igual."
        className="@4xl:col-span-8"
      >
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <label htmlFor="pf-dolar-movimiento" className="text-[0.8125rem] text-[var(--ink-secondary)]">
            Dólar
          </label>
          <input
            id="pf-dolar-movimiento"
            type="range"
            min={MIN_MOVE}
            max={MAX_MOVE}
            step={1}
            value={move}
            aria-valuetext={signedMove(move)}
            onChange={(e) => setMove(Number(e.target.value))}
            className="h-8 min-w-32 flex-1 cursor-pointer accent-[var(--brand-accent)]"
          />
          <span className="w-14 text-right font-mono text-base font-semibold tabular-nums text-[var(--ink-primary)]">{signedMove(move)}</span>
          <div className="flex gap-1">
            {QUICK.map((q) => (
              <button
                key={q}
                type="button"
                aria-pressed={q === move}
                onClick={() => setMove(q)}
                className={`min-h-8 cursor-pointer rounded-md border px-2 font-mono text-xs tabular-nums ${
                  q === move
                    ? "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--ink-primary)]"
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {signedMove(q)}
              </button>
            ))}
          </div>
        </div>
        <dl className="mb-3 grid grid-cols-2 gap-3">
          {[
            { label: "Medida en pesos", pct: result.pct, money: signedMoney(result.pnlArs, "ARS") },
            { label: "Medida en dólares", pct: result.usdPct, money: signedMoney(result.pnlUsd, "USD") },
          ].map((r) => (
            <div key={r.label} className="min-w-0">
              <dt className="text-[0.8125rem] text-[var(--ink-secondary)]">{r.label}</dt>
              <dd className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-lg font-semibold tabular-nums">{r.pct === null ? "sin dato" : <SignedNumber value={r.pct} decimals={1} suffix="%" />}</span>
                <span className="font-mono text-[0.8125rem] tabular-nums text-[var(--ink-secondary)]">{r.money}</span>
              </dd>
            </div>
          ))}
        </dl>
        <div className="grid min-w-0 flex-1 gap-4 @3xl:grid-cols-[minmax(0,4fr)_minmax(0,5fr)]">
          <div className="flex min-w-0 flex-col">
            <Legend
              items={[
                { label: "En pesos", color: MAIN_COLOR, mark: "line" },
                { label: "En dólares", color: REFERENCE_COLOR, mark: "line" },
              ]}
            />
            <ChartFrame
              label={`Resultado de la cartera con el dólar entre ${signedMove(MIN_MOVE)} y ${signedMove(MAX_MOVE)}. Con ${signedMove(move)}: ${formatPct(result.pct, 1, true)} en pesos y ${formatPct(result.usdPct, 1, true)} en dólares.`}
              className="min-h-64"
            >
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={curve} margin={{ top: 6, right: 12, bottom: 0, left: 0 }}>
                  <CartesianGrid {...GRID_PROPS} />
                  <XAxis
                    dataKey="fx"
                    type="number"
                    domain={[MIN_MOVE, MAX_MOVE]}
                    ticks={[-20, -10, 0, 10, 20, 30, 40, 50]}
                    tickFormatter={signedMove}
                    tick={Y_AXIS_PROPS.tick}
                    tickLine={false}
                    axisLine={{ stroke: "var(--border-strong)" }}
                  />
                  <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => `${formatNumberAR(v, axis.decimals)}%`} />
                  <ReferenceLine y={0} stroke="var(--border-strong)" />
                  <ReferenceLine x={move} stroke="var(--ink-muted)" strokeDasharray="3 3" />
                  <Tooltip
                    cursor={{ stroke: "var(--border-strong)" }}
                    content={({ active, payload }) => {
                      const p = active ? (payload?.[0]?.payload as (typeof curve)[number] | undefined) : undefined;
                      return p ? (
                        <TooltipBox
                          title={`Dólar ${signedMove(p.fx)}`}
                          rows={[
                            { label: "En pesos", value: formatPct(p.ars, 1, true), color: MAIN_COLOR },
                            { label: "En dólares", value: formatPct(p.usd, 1, true), color: REFERENCE_COLOR },
                          ]}
                        />
                      ) : null;
                    }}
                  />
                  <Line dataKey="ars" stroke={MAIN_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
                  <Line dataKey="usd" stroke={REFERENCE_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </ChartFrame>
          </div>
          <AssetBreakdown caption={`Resultado de cada tenencia con el dólar ${signedMove(move)}`} result={result} fxPct={move} />
        </div>
      </Card>

      <Card
        id="pf-dolar-beta"
        title="Lo que pasó cuando se movió el dólar"
        note="Cuánto se movió en pesos por cada 1% del MEP."
        className="@4xl:col-span-4"
      >
        {measured ? (
          <>
            <dl className="grid gap-3">
              <BetaRow label="Rueda por rueda" reading={measured.beta.daily} />
              <BetaRow label="Cada 5 ruedas" reading={measured.beta.weekly} />
            </dl>
            <p className="mt-3 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{readBetaText(measured.beta.daily)}</p>
            <HowItWorks>
              <p>
                Retornos reales con los pesos de hoy{measured.coveragePct < 99.5 && `, sobre el ${formatPct(measured.coveragePct, 0)} de la cartera que tiene historia`}.
                No tiene por qué coincidir con la otra cuenta: acá entran también las bajas de precio que vinieron junto con el dólar.
              </p>
              {betas.basketVsDollar?.beta != null && (
                <p>
                  En la otra, las acciones argentinas usan la beta de la canasta contra el MEP: {formatNumberAR(betas.basketVsDollar.beta, 2)} en{" "}
                  {betas.basketVsDollar.sessions} ruedas, con R² {formatNumberAR(betas.basketVsDollar.r2, 2)}.
                </p>
              )}
            </HowItWorks>
          </>
        ) : (
          <EmptyChart text={historyNote} />
        )}
      </Card>
    </div>
  );
}

const BetaRow = ({ label, reading }: { label: string; reading: BetaReading }) => (
  <div className="flex items-baseline justify-between gap-3 border-b border-[var(--border-hairline)] pb-2">
    <dt className="text-[0.8125rem] text-[var(--ink-secondary)]">
      {label}
      <span className="block text-xs">
        R² {reading.r2 === null ? "sin dato" : formatNumberAR(reading.r2, 2)}, {reading.sessions} ruedas
      </span>
    </dt>
    <dd className="text-lg font-semibold tabular-nums text-[var(--ink-primary)]">{reading.beta === null ? "sin dato" : formatNumberAR(reading.beta, 2)}</dd>
  </div>
);

function readBetaText({ beta, r2 }: BetaReading): string {
  if (beta === null || r2 === null) return "No alcanza la historia para medirlo.";
  if (r2 < 0.1) return `El dólar explica el ${formatPct(r2 * 100, 0)} de lo que se mueve la cartera día a día: casi todo su movimiento viene de otra cosa.`;
  return `Cuando el MEP subió 1%, la cartera se movió ${formatPct(beta, 2, true)} en pesos. El dólar explica el ${formatPct(r2 * 100, 0)} de sus movimientos.`;
}
