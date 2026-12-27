"use client";

import { useMemo } from "react";
import { analyzeCovariance, riskContribution } from "@/engine/research/covariance";
import { labelOf, totalPct } from "@/lib/research/lab";
import type { CovarianceMethod } from "@/types/research";
import { HowItWorks } from "../macro/TrendBlock";
import { CorrelationMatrix } from "../portfolio/CorrelationMatrix";
import { Card, EmptyChart, Figures, Legend, Segmented } from "../portfolio/ui";
import { Notices, num, orNoData, pct, type ResearchTabProps } from "./shared";

export const COVARIANCE_OPTIONS: ReadonlyArray<{ value: CovarianceMethod; label: string }> = [
  { value: "ledoit_wolf", label: "Ledoit-Wolf" },
  { value: "sample", label: "Muestral" },
];

const CAPITAL_COLOR = "var(--data-series-1)";
const RISK_COLOR = "var(--data-series-2)";

function Bar({ value, lo, span, color }: { value: number; lo: number; span: number; color: string }) {
  const left = ((Math.min(0, value) - lo) / span) * 100;
  return (
    <div className="relative h-2.5 min-w-0 flex-1">
      <div
        className={`absolute inset-y-0 ${value < 0 ? "rounded-l-[4px]" : "rounded-r-[4px]"}`}
        style={{ left: `${left}%`, width: `${(Math.abs(value) / span) * 100}%`, backgroundColor: color }}
      />
    </div>
  );
}

export function ResearchRiskTab({
  active,
  activeDataset,
  isLoading,
  method,
  onMethod,
}: ResearchTabProps & { method: CovarianceMethod; onMethod: (method: CovarianceMethod) => void }) {
  const { weights } = active.portfolio;
  const analysis = useMemo(() => {
    const total = totalPct(weights);
    if (!activeDataset || !(total > 0)) return null;
    const covariance = analyzeCovariance(activeDataset.assetIds, activeDataset.returns, method);
    const shares = activeDataset.assetIds.map((id) => (weights.find((w) => w.id === id)?.pct ?? 0) / total);
    const risk = covariance && riskContribution(activeDataset.assetIds, covariance.matrix, shares);
    return covariance && risk ? { covariance, risk } : null;
  }, [activeDataset, weights, method]);
  const correlations = useMemo(() => {
    if (!activeDataset) return [];
    const order = [...weights].sort((a, b) => b.pct - a.pct).map((w) => w.id);
    return order.map((id) => ({ id, label: labelOf(id), returns: activeDataset.returns[activeDataset.assetIds.indexOf(id)] }));
  }, [activeDataset, weights]);

  if (!analysis) {
    return (
      <Card id="inv-riesgo" title="Riesgo" note={active.portfolio.name}>
        <EmptyChart
          text={isLoading ? "Bajando la historia de precios…" : (active.problem ?? "Esta cartera no tiene riesgo para repartir en el período elegido.")}
        />
      </Card>
    );
  }

  const { covariance, risk } = analysis;
  const rows = risk.assetIds
    .map((id, i) => ({ id, capital: risk.weights[i], share: risk.percent[i], volatility: covariance.volatilities[i] }))
    .sort((a, b) => b.share - a.share);
  const lo = Math.min(0, ...rows.map((r) => r.share));
  const span = Math.max(...rows.flatMap((r) => [r.capital, r.share])) - lo;

  return (
    <div className="@container">
      <div className="grid gap-3 @5xl:grid-cols-12">
        <Card
          id="inv-aportes"
          className="@container @5xl:col-span-6"
          title="Capital contra riesgo"
          note={`Cuánto pesa cada activo en ${active.portfolio.name || "la cartera"} y cuánto del riesgo aporta.`}
          controls={<Segmented label="Covarianza" value={method} onChange={onMethod} options={COVARIANCE_OPTIONS} />}
        >
          <Figures
            items={[
              { label: "Volatilidad anual", value: pct(risk.volatility) },
              { label: "Diversification Ratio", value: num(risk.diversificationRatio), hint: "1 es sin diversificar" },
              {
                label: "Número efectivo de apuestas",
                value: num(risk.effectiveNBetsRisk, 1),
                hint: `Por riesgo, entre ${rows.filter((r) => r.capital > 0).length}. Por capital: ${num(risk.effectiveNBetsWeights, 1)}`,
              },
            ]}
          />
          <Legend
            items={[
              { label: "% del capital", color: CAPITAL_COLOR, mark: "bar" },
              { label: "% del riesgo (PCR)", color: RISK_COLOR, mark: "bar" },
            ]}
          />
          <ul className="space-y-3">
            {rows.map((r) => (
              <li key={r.id} title={`${labelOf(r.id)}: volatilidad anual ${pct(r.volatility)}`} className="flex items-center gap-3">
                <span className="w-20 shrink-0 break-words text-[0.8125rem] font-medium text-[var(--ink-primary)]">{labelOf(r.id)}</span>
                <span className="min-w-0 flex-1 space-y-0.5">
                  {(
                    [
                      ["del capital", r.capital, CAPITAL_COLOR],
                      ["del riesgo", r.share, RISK_COLOR],
                    ] as const
                  ).map(([name, value, color]) => (
                    <span key={name} className="flex items-center gap-2">
                      <Bar value={value} lo={lo} span={span} color={color} />
                      <span className="w-14 shrink-0 text-right font-mono text-xs tabular-nums text-[var(--ink-primary)]">
                        {pct(value)}
                        <span className="sr-only"> {name}</span>
                      </span>
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <HowItWorks>
            Los aportes al riesgo suman 100%. Uno negativo es de un activo que baja el riesgo del conjunto.
            {covariance.method === "ledoit_wolf" &&
              ` Ledoit-Wolf acerca las correlaciones a su promedio (${orNoData(covariance.averageCorrelation, num)}) para no confiar de más en la muestra: acá, ${pct(covariance.shrinkage, 0)}.`}
          </HowItWorks>
          <Notices items={covariance.warnings} />
        </Card>
        <Card
          id="inv-correlaciones"
          className="@5xl:col-span-6"
          title="Correlaciones"
          note="Entre los retornos diarios en dólares, tal como salen de la muestra. Tocá un casillero para leerlo."
        >
          <CorrelationMatrix series={correlations} />
        </Card>
      </div>
    </div>
  );
}
