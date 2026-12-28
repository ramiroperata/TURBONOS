"use client";

import { useState } from "react";
import { count, DASH, pct, RATE_OPTIONS, RateChange, rateName, rateText } from "@/components/futures/futuresParts";
import { DataTable, HowItWorks, MacroCard, Segmented } from "@/components/macro/parts";
import { ELECTION } from "@/data/macro/election";
import { listConsecutivePasses, type PassRow, type RateMetric } from "@/engine/futures/board";
import type { FuturesCurve } from "@/engine/futures/curve";
import { buildPassMatrix, type FuturesPass } from "@/engine/futures/passes";
import { formatDateAR, formatNumberAR } from "@/lib/format";

type MatrixMetric = RateMetric | "points";
const MATRIX_OPTIONS: ReadonlyArray<{ value: MatrixMetric; label: string }> = [...RATE_OPTIONS, { value: "points", label: "Pesos" }];

const crossesVote = ({ short, long }: FuturesPass) => short.maturityDate < ELECTION.firstRound && long.maturityDate >= ELECTION.firstRound;

export function PassesSection({
  curve,
  previous,
  note,
  issue,
  metric,
  onChangeMetric,
}: {
  curve: FuturesCurve;
  previous: FuturesCurve | null;
  note: string;
  issue: string | null;
  metric: RateMetric;
  onChangeMetric: (metric: RateMetric) => void;
}) {
  const [showPoints, setShowPoints] = useState(false);
  const rate = rateName(metric);
  const rows = listConsecutivePasses(curve, previous);
  const passes = buildPassMatrix(curve.points);
  const byPair = new Map(passes.map((p) => [`${p.short.symbol}|${p.long.symbol}`, p]));
  const cell = (pass: FuturesPass) => (showPoints ? formatNumberAR(pass.points, 1) : pass.rates ? pct(pass.rates[metric], 1) : DASH);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <MacroCard
        id="futuros-pases"
        title="De un mes al siguiente"
        note={note}
        issue={issue}
        controls={<Segmented label="Tasa de los pases" options={RATE_OPTIONS} value={metric} onChange={onChangeMetric} />}
      >
        <DataTable
          caption={`Pases entre contratos consecutivos, en pesos y en ${rate}`}
          rows={rows}
          rowKey={(r) => r.pass.long.symbol}
          columns={[
            {
              key: "pase",
              header: "Pase",
              align: "left",
              cell: ({ pass }: PassRow) => (
                <>
                  <span className="whitespace-nowrap">
                    {pass.short.label} a {pass.long.label}
                  </span>
                  {crossesVote(pass) && <span className="block text-xs text-[var(--ink-secondary)]">Cruza la elección del {formatDateAR(ELECTION.firstRound).slice(0, 5)}</span>}
                </>
              ),
            },
            { key: "dias", header: "Días", className: "hidden sm:table-cell", cell: ({ pass }) => count(pass.days) },
            { key: "pesos", header: "Pesos", cell: ({ pass }) => formatNumberAR(pass.points, 2) },
            { key: "tasa", header: rate, cell: ({ pass }) => <strong className="font-semibold">{rateText(pass.rates, metric)}</strong> },
            { key: "cambio", header: "Rueda", className: "whitespace-nowrap", cell: ({ pass, previous: before }) => <RateChange now={pass.rates} before={before?.rates} metric={metric} /> },
          ]}
        />
        <HowItWorks>
          <p>Lo que sube el dólar entre un vencimiento y el siguiente, según la diferencia entre los dos ajustes y los días que los separan.</p>
          <p>Es la cuenta entre ajustes, no el precio del pase que se negocia como un solo contrato: A3 no publica ese precio en sus cierres.</p>
          <p>&ldquo;Rueda&rdquo; es el cambio de la tasa contra la rueda anterior.</p>
        </HowItWorks>
      </MacroCard>

      <MacroCard
        id="futuros-matriz"
        title="Entre dos meses cualquiera"
        note={`Vender el contrato de la fila y comprar el de la columna. ${note}`}
        controls={
          <Segmented<MatrixMetric>
            label="Unidad de la matriz"
            options={MATRIX_OPTIONS}
            value={showPoints ? "points" : metric}
            onChange={(next) => {
              setShowPoints(next === "points");
              if (next !== "points") onChangeMetric(next);
            }}
          />
        }
      >
        <div tabIndex={0} role="region" aria-label="Matriz de pases" className="macro-scroll overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <caption className="sr-only">Pases entre cada par de contratos, {showPoints ? "en pesos por dólar" : `en ${rate}`}</caption>
            <thead>
              <tr className="border-b border-[var(--border-strong)] text-[var(--ink-secondary)]">
                <th scope="col" className="sticky left-0 bg-[var(--surface-panel)] py-2 pr-2 text-left font-medium">
                  De / a
                </th>
                {curve.points.slice(1).map((p) => (
                  <th key={p.symbol} scope="col" className="whitespace-nowrap py-2 pl-2.5 text-right font-medium">
                    {p.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {curve.points.slice(0, -1).map((short) => (
                <tr key={short.symbol}>
                  <th scope="row" className="sticky left-0 whitespace-nowrap bg-[var(--surface-panel)] py-2 pr-2 text-left font-normal text-[var(--ink-primary)]">
                    {short.label}
                  </th>
                  {curve.points.slice(1).map((long) => {
                    const pass = byPair.get(`${short.symbol}|${long.symbol}`);
                    return (
                      <td key={long.symbol} className="py-2 pl-2.5 text-right font-mono tabular-nums text-[var(--ink-primary)]">
                        {pass && cell(pass)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </MacroCard>
    </div>
  );
}
