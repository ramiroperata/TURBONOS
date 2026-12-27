"use client";

import { useState, useSyncExternalStore } from "react";
import { Plus } from "lucide-react";
import type { AllocationBar, AllocationCut } from "@/engine/portfolio/allocation";
import { compareTargets, isFullyAssigned, isOverAssigned, knownLabels, sumTargets, type TargetRow, type TargetWeights } from "@/engine/portfolio/targets";
import { formatMoney, formatNumberAR, formatPct, typedDecimal } from "@/lib/format";
import { TARGET_STATUS } from "@/lib/portfolio/portfolioReport";
import { EMPTY_PLAN, parseTargets, readRawTargets, saveTargets, TOLERANCES_PP, type TargetPlan } from "@/lib/portfolio/targetsStorage";
import { subscribeStorage } from "@/lib/storage";
import { FIELD_CLASS, PLAIN_BUTTON, PRIMARY_BUTTON } from "./AssetForm";
import { usePortfolio } from "./PortfolioProvider";
import { Card, DataTable } from "./ui";
import { HowItWorks } from "@/components/macro/TrendBlock";

const getServerNull = () => null;

/** Los objetivos de la cartera activa. */
export function useTargetPlan(): TargetPlan {
  const { state } = usePortfolio();
  const raw = useSyncExternalStore(subscribeStorage, readRawTargets, getServerNull);
  return (state.activeId !== null && parseTargets(raw)[state.activeId]) || EMPTY_PLAN;
}

const STATUS_CLASS: Record<TargetRow["status"], string> = {
  in_range: "text-[var(--ink-secondary)]",
  over: "text-[var(--signal-warn)]",
  under: "text-[var(--signal-warn)]",
  no_target: "text-[var(--ink-secondary)]",
};

/** Lo escrito como número, o null si no se entiende. Vacío es "sin objetivo". */
function readDraft(draft: Record<string, string>): { weights: TargetWeights; invalid: string[] } {
  const weights: TargetWeights = {};
  const invalid: string[] = [];
  for (const [label, raw] of Object.entries(draft)) {
    if (raw.trim() === "") continue;
    const value = Number(typedDecimal(raw.trim()));
    if (Number.isFinite(value) && value >= 0 && value <= 100) weights[label] = value;
    else invalid.push(label);
  }
  return { weights, invalid };
}

function Editor({
  bars,
  cut,
  plan,
  onSave,
  onCancel,
}: {
  bars: readonly AllocationBar[];
  cut: AllocationCut;
  plan: TargetPlan;
  onSave: (weights: TargetWeights, tolerancePp: number) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Record<string, string>>(() => {
    const saved = plan.cuts[cut] ?? {};
    const labels = [...new Set([...bars.map((b) => b.label), ...Object.keys(saved)])];
    return Object.fromEntries(labels.map((l) => [l, Object.hasOwn(saved, l) ? String(saved[l]).replace(".", ",") : ""]));
  });
  const [tolerancePp, setTolerancePp] = useState(plan.tolerancePp);
  const { weights, invalid } = readDraft(draft);
  const isOver = isOverAssigned(weights);
  const others = knownLabels(cut).filter((l) => !Object.hasOwn(draft, l));
  const current = new Map(bars.map((b) => [b.label, b.weightPct]));

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!isOver && invalid.length === 0) onSave(weights, tolerancePp);
      }}
    >
      <ul className="divide-y divide-[var(--border-hairline)]">
        {Object.entries(draft).map(([label, raw]) => (
          <li key={label} className="flex items-center gap-3 py-1.5 text-[0.8125rem] text-[var(--ink-primary)]">
            <label className="flex min-w-0 flex-1 items-center justify-between gap-3">
              <span className="min-w-0">
                {label}
                <span className="block text-xs text-[var(--ink-secondary)]">Hoy {formatPct(current.get(label) ?? 0, 1)}</span>
              </span>
              <input
                inputMode="decimal"
                value={raw}
                placeholder="—"
                aria-invalid={invalid.includes(label)}
                onChange={(e) => setDraft((d) => ({ ...d, [label]: e.target.value }))}
                className="min-h-9 w-20 shrink-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 text-right font-mono text-[0.8125rem] tabular-nums aria-invalid:border-[var(--signal-neg)]"
              />
            </label>
            <span aria-hidden className="text-[var(--ink-secondary)]">
              %
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {others.length > 0 && (
          <label className="text-xs text-[var(--ink-secondary)]">
            Sumar un grupo que hoy no tenés
            <select value="" onChange={(e) => setDraft((d) => ({ ...d, [e.target.value]: "" }))} className={`mt-1 cursor-pointer ${FIELD_CLASS}`}>
              <option value="">Elegir…</option>
              {others.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="text-xs text-[var(--ink-secondary)]">
          Diferencia que cuenta como en rango
          <select value={tolerancePp} onChange={(e) => setTolerancePp(Number(e.target.value))} className={`mt-1 cursor-pointer ${FIELD_CLASS}`}>
            {TOLERANCES_PP.map((t) => (
              <option key={t} value={t}>
                Hasta {t} {t === 1 ? "punto" : "puntos"}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p role="status" className={`mt-3 text-[0.8125rem] ${isOver || invalid.length > 0 ? "text-[var(--signal-neg)]" : "text-[var(--ink-secondary)]"}`}>
        {invalid.length > 0
          ? `Revisá ${invalid.join(", ")}: tiene que ser un número de 0 a 100.`
          : `Suman ${formatPct(sumTargets(weights), 1)}${isOver ? ": no pueden pasar de 100%." : "."}`}{" "}
        {!isOver && invalid.length === 0 && "Vacío es sin objetivo; 0 es no tener nada ahí."}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" disabled={isOver || invalid.length > 0} className={PRIMARY_BUTTON}>
          Guardar
        </button>
        <button type="button" onClick={onCancel} className={PLAIN_BUTTON}>
          Cancelar
        </button>
        {plan.cuts[cut] && (
          <button type="button" onClick={() => onSave({}, tolerancePp)} className={PLAIN_BUTTON}>
            Borrar estos objetivos
          </button>
        )}
      </div>
    </form>
  );
}

/** Cuánto pesa cada grupo contra el objetivo del usuario y cuánta plata falta mover. No dice qué comprar. */
export function TargetsCard({
  bars,
  cut,
  cutLabel,
  mep,
  hasUnpriced,
  hasNegativeCash,
}: {
  bars: readonly AllocationBar[];
  cut: AllocationCut;
  cutLabel: string;
  mep: number | null;
  hasUnpriced: boolean;
  hasNegativeCash: boolean;
}) {
  const { state } = usePortfolio();
  const plan = useTargetPlan();
  const [isEditing, setIsEditing] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const portfolioId = state.activeId;
  if (portfolioId === null) return null;

  const save = (weights: TargetWeights, tolerancePp: number) => {
    const saved = saveTargets({ ...parseTargets(readRawTargets()), [portfolioId]: { tolerancePp, cuts: { ...plan.cuts, [cut]: weights } } });
    setSaveFailed(!saved);
    if (saved) setIsEditing(false);
  };
  const weights = plan.cuts[cut];
  const { rows, assignedPct, untargetedPct } = compareTargets(bars, weights ?? {}, plan.tolerancePp, mep);

  const move = (r: TargetRow) => {
    if (r.moveArs === null) return <span className="text-[var(--ink-muted)]">—</span>;
    if (r.status === "in_range") return <span className="text-[var(--ink-secondary)]">En rango</span>;
    return (
      <>
        {formatMoney(r.moveArs, "ARS", true, 0)}
        <span className="block text-xs text-[var(--ink-secondary)]">{r.moveUsd === null ? "USD sin dato" : formatMoney(r.moveUsd, "USD", true, 0)}</span>
      </>
    );
  };

  return (
    <Card
      id="pf-objetivos"
      title={`Objetivos por ${cutLabel.toLowerCase()}`}
      note="Tu cartera contra los pesos que te propusiste, y la plata que separa una cosa de la otra."
      controls={
        weights && !isEditing ? (
          <button type="button" onClick={() => setIsEditing(true)} className={PLAIN_BUTTON}>
            Cambiar
          </button>
        ) : undefined
      }
    >
      {saveFailed && (
        <p role="alert" className="mb-2 text-[0.8125rem] text-[var(--signal-neg)]">
          El navegador no pudo guardar los objetivos.
        </p>
      )}
      {isEditing ? (
        <Editor bars={bars} cut={cut} plan={plan} onSave={save} onCancel={() => setIsEditing(false)} />
      ) : !weights ? (
        <button type="button" onClick={() => setIsEditing(true)} className={`self-start ${PLAIN_BUTTON}`}>
          <Plus aria-hidden className="h-4 w-4" />
          Cargar objetivos
        </button>
      ) : (
        <>
          <DataTable
            caption={`Peso de hoy y objetivo por ${cutLabel.toLowerCase()}`}
            rows={rows}
            rowKey={(r) => r.label}
            columns={[
              { key: "grupo", header: cutLabel, align: "left", cell: (r) => r.label },
              { key: "hoy", header: "Hoy", cell: (r) => formatPct(r.currentPct, 1) },
              { key: "objetivo", header: "Objetivo", cell: (r) => (r.targetPct === null ? <span className="text-[var(--ink-muted)]">—</span> : formatPct(r.targetPct, 1)) },
              {
                key: "estado",
                header: "Diferencia",
                className: "max-sm:hidden",
                cell: (r) => (
                  <span className={STATUS_CLASS[r.status]}>
                    {r.gapPp === null ? TARGET_STATUS[r.status] : `${r.gapPp > 0 ? "+" : ""}${formatNumberAR(r.gapPp, 1)} pp`}
                  </span>
                ),
              },
              { key: "mover", header: "Para llegar", cell: move },
            ]}
          />
          <HowItWorks>
            Con + falta sumar y con - sobra. En rango es hasta {formatNumberAR(plan.tolerancePp, 0)} {plan.tolerancePp === 1 ? "punto" : "puntos"} de diferencia. No incluye costos ni
            impuestos, y no dice qué papel conviene.
          </HowItWorks>
          <ul className="mt-2 space-y-1 text-xs leading-snug text-[var(--ink-secondary)] empty:hidden">
            {!isFullyAssigned(weights) && (
              <li>
                Los objetivos suman {formatPct(assignedPct, 1)}: lo que falta sumar y lo que sobra no se compensan.
                {untargetedPct > 0 && ` Hoy ${formatPct(untargetedPct, 1)} de la cartera no tiene objetivo.`}
              </li>
            )}
            {isFullyAssigned(weights) && untargetedPct > 0 && (
              <li>Los objetivos suman 100%, pero {formatPct(untargetedPct, 1)} de la cartera está en grupos sin objetivo: para cumplirlos habría que salir de ahí.</li>
            )}
            {hasUnpriced && <li className="text-[var(--signal-warn)]">Hay tenencias sin precio: cuando lo tengan, estos pesos y montos cambian.</li>}
            {hasNegativeCash && <li className="text-[var(--signal-warn)]">La caja está en negativo y no se resta: los pesos son sobre lo que tenés.</li>}
            {state.accountId !== null && <li>Los objetivos son de la cartera entera y acá se ve una sola cuenta.</li>}
          </ul>
        </>
      )}
    </Card>
  );
}
