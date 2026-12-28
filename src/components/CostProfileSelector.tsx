"use client";

import type { CostProfileId, ExecutionCostConfig } from "@/types/turbonos";
import { COST_PROFILES, matchCostProfile, oneWayCostBps } from "@/engine/executionEngine";
import { formatNumberAR } from "@/lib/format";

interface CostProfileSelectorProps {
  costs: ExecutionCostConfig;
  onChange: (next: ExecutionCostConfig) => void;
  /** "compact" para barras de herramientas, "wide" para paneles. */
  variant?: "compact" | "wide";
  idPrefix?: string;
}

/**
 * Selector de perfil de costos: Institucional / Cuenta activa / Minorista.
 * Muestra el costo por punta resultante (comisión + IVA + derechos BYMA de títulos).
 */
export function CostProfileSelector({
  costs,
  onChange,
  variant = "compact",
  idPrefix = "cost-profile",
}: CostProfileSelectorProps) {
  const active = matchCostProfile(costs);
  const perLeg = oneWayCostBps(costs);

  const select = (id: CostProfileId) => {
    const p = COST_PROFILES[id];
    onChange({
      ...costs,
      brokerFeeBps: p.brokerFeeBps,
      bymaFeeBps: p.bymaFeeBps,
      ivaOnBroker: p.ivaOnBroker,
    });
  };

  const title = `Por punta: comisión ${costs.brokerFeeBps} pb${costs.ivaOnBroker ? " + IVA 21%" : ""} + derechos BYMA ${costs.bymaFeeBps} pb (letras: 10 veces menos) = ${formatNumberAR(perLeg, 1)} pb. Ida y vuelta ≈ ${formatNumberAR((perLeg * 2) / 100, 2)}%.`;

  if (variant === "wide") {
    return (
      <div title={title}>
        <div className="inline-flex w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5">
          {(Object.keys(COST_PROFILES) as CostProfileId[]).map((id) => (
            <button
              key={id}
              id={`${idPrefix}-${id}`}
              type="button"
              onClick={() => select(id)}
              className={`flex-1 rounded-md px-1.5 py-1 text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
                active === id ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs" : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {COST_PROFILES[id].label}
            </button>
          ))}
        </div>
        <div className="mt-1 font-mono text-[0.625rem] text-[var(--ink-muted)]">
          {active === null ? "Personalizado · " : ""}
          {formatNumberAR(perLeg, 1)} pb por punta · ida y vuelta {formatNumberAR((perLeg * 2) / 100, 2)}%
        </div>
      </div>
    );
  }

  return (
    <div
      className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
      role="group"
      aria-label="Perfil de costos"
      title={title}
    >
      <span className="px-1 font-mono text-[0.625rem] text-[var(--ink-muted)]">Costos</span>
      {(Object.keys(COST_PROFILES) as CostProfileId[]).map((id) => (
        <button
          key={id}
          id={`${idPrefix}-${id}`}
          type="button"
          onClick={() => select(id)}
          className={`rounded px-1.5 py-0.5 text-[0.625rem] font-semibold transition-colors cursor-pointer ${
            active === id ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs" : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          }`}
        >
          {COST_PROFILES[id].label}
        </button>
      ))}
      <span className="px-1 font-mono text-[0.625rem] text-[var(--ink-muted)]">{formatNumberAR(perLeg, 1)}pb</span>
    </div>
  );
}
