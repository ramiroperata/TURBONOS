"use client";

import { Plus, Trash2, X } from "lucide-react";
import { HISTORICAL_CRISES, RESEARCH_ASSETS, RESEARCH_PORTFOLIOS } from "@/data/research/presets";
import {
  addsUp,
  equalWeights,
  labelOf,
  MAX_PORTFOLIOS,
  roomFor,
  toHundred,
  totalPct,
  weightsOfPreset,
  type LabPortfolio,
  type LabRange,
  type LabSettings,
  type LabState,
} from "@/lib/research/lab";
import {
  MAX_RESEARCH_ASSETS,
  type ResearchAssetId,
  type ResearchContributionFreq,
  type ResearchHistoryFailure,
  type ResearchRebalance,
  type ResearchSeries,
} from "@/types/research";
import type { BondValuation } from "@/types/turbonos";
import { NumericInput } from "../NumericInput";
import { Card } from "../portfolio/ui";
import { AssetSearch } from "./AssetSearch";
import { Field, FIELD, num, NUMBER_FIELD, SLOT_COLOR, TEXT_BUTTON } from "./shared";
import { HowItWorks } from "../macro/TrendBlock";

const REBALANCES: ReadonlyArray<{ value: ResearchRebalance; label: string }> = [
  { value: "none", label: "No rebalancear" },
  { value: "monthly", label: "Todos los meses" },
  { value: "quarterly", label: "Cada trimestre" },
  { value: "annual", label: "Una vez por año" },
  { value: "band_3pct", label: "Al desviarse 3 puntos" },
  { value: "band_5pct", label: "Al desviarse 5 puntos" },
  { value: "band_10pct", label: "Al desviarse 10 puntos" },
  { value: "cashflow_only", label: "Solo con aportes o retiros" },
];

const FREQUENCIES: ReadonlyArray<{ value: ResearchContributionFreq; label: string }> = [
  { value: "none", label: "Sin aportes" },
  { value: "monthly", label: "Por mes" },
  { value: "quarterly", label: "Por trimestre" },
  { value: "annual", label: "Por año" },
];

const RANGES: ReadonlyArray<{ value: LabRange; label: string }> = [
  { value: "all", label: "Toda la historia" },
  { value: "10", label: "10 años" },
  { value: "5", label: "5 años" },
  { value: "3", label: "3 años" },
  { value: "1", label: "1 año" },
  { value: "custom", label: "Fechas elegidas" },
];

const BENCHMARKS = RESEARCH_ASSETS.filter((a) => a.category === "global" || a.category === "fixed_income");
const NO_BENCHMARK = "none";

export interface PortfolioEditorProps {
  lab: LabState;
  valuations: readonly BondValuation[];
  seriesById: Readonly<Record<string, ResearchSeries>>;
  failedById: Readonly<Record<string, ResearchHistoryFailure>>;
  onSelect: (slot: number) => void;
  onAddPortfolio: () => void;
  onRemovePortfolio: (slot: number) => void;
  onChange: (portfolio: LabPortfolio) => void;
  onSettings: (patch: Partial<LabSettings>) => void;
}

/** Las carteras a comparar y las condiciones de la simulación. */
export function PortfolioEditor({ lab, valuations, seriesById, failedById, onSelect, onAddPortfolio, onRemovePortfolio, onChange, onSettings }: PortfolioEditorProps) {
  const { portfolios, settings } = lab;
  const active = portfolios.find((p) => p.slot === lab.activeSlot) ?? portfolios[0];
  const { weights } = active;
  const own = new Set<string>(weights.map((w) => w.id));
  const hasRoom = roomFor(lab, active.slot);
  const total = totalPct(weights);

  // Tocarla a mano la vuelve propia: ni la Cartera ni la optimización la pisan.
  const setWeights = (next: LabPortfolio["weights"]) => onChange({ ...active, weights: next, origin: "manual" });
  const add = (id: ResearchAssetId) => {
    if (hasRoom(id, own)) setWeights([...weights, { id, pct: Math.max(0, Number((100 - total).toFixed(2))) }]);
  };
  const isFull = !hasRoom("yahoo:—", own);

  return (
    <div className="@container">
      <div className="grid gap-3 @4xl:grid-cols-12">
        <Card
          id="inv-carteras"
          className="@4xl:col-span-7"
          title="Carteras a comparar"
          note={`Hasta ${MAX_PORTFOLIOS}. La elegida es la que usan Radiografía, Qué sumar, Estrategias, Optimización, Riesgo y el detalle de Backtest y Regímenes.`}
        >
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            {portfolios.map((p) => (
              <button
                key={p.slot}
                type="button"
                aria-pressed={p.slot === active.slot}
                onClick={() => onSelect(p.slot)}
                className={`inline-flex min-h-9 max-w-full cursor-pointer items-center gap-2 rounded-lg border px-3 text-[0.8125rem] font-medium ${
                  p.slot === active.slot
                    ? "border-[var(--border-strong)] bg-[var(--surface-muted)] text-[var(--ink-primary)]"
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: SLOT_COLOR[p.slot] }} />
                <span className="truncate">{p.name || "Sin nombre"}</span>
              </button>
            ))}
            {portfolios.length < MAX_PORTFOLIOS && (
              <button type="button" onClick={onAddPortfolio} className={`${TEXT_BUTTON} gap-1 px-2`}>
                <Plus aria-hidden className="h-3.5 w-3.5" />
                Otra cartera
              </button>
            )}
          </div>

          <div className="grid gap-3 @xl:grid-cols-3">
            <Field label="Nombre">
              <input
                type="text"
                value={active.name}
                maxLength={32}
                onChange={(e) => onChange({ ...active, name: e.target.value })}
                className={FIELD}
              />
            </Field>
            <Field label="Empezar de un modelo">
              <select
                value=""
                onChange={(e) => {
                  const preset = RESEARCH_PORTFOLIOS.find((p) => p.id === e.target.value);
                  if (preset) onChange({ ...active, name: preset.name, weights: weightsOfPreset(preset), origin: "manual" });
                }}
                className={FIELD}
              >
                <option value="">Elegir…</option>
                {RESEARCH_PORTFOLIOS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Rebalanceo">
              <select value={active.rebalance} onChange={(e) => onChange({ ...active, rebalance: e.target.value as ResearchRebalance })} className={FIELD}>
                {REBALANCES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <ul aria-label={`Activos de ${active.name}`} className="mt-3 divide-y divide-[var(--border-hairline)]">
            {weights.map((w) => {
              const failure = failedById[w.id];
              const name = RESEARCH_ASSETS.find((a) => a.id === w.id)?.name ?? seriesById[w.id]?.name;
              return (
                <li key={w.id} className="flex items-center gap-3 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[0.8125rem]">
                      <span className="font-medium text-[var(--ink-primary)]">{labelOf(w.id)}</span>{" "}
                      {name && <span className="text-[var(--ink-secondary)]">{name}</span>}
                    </p>
                    {failure && <p className="text-xs leading-snug text-[var(--signal-neg)]">{failure.message}</p>}
                  </div>
                  <div className="w-24 shrink-0">
                    <NumericInput
                      value={w.pct}
                      onChange={(v) => setWeights(weights.map((x) => (x.id === w.id ? { ...x, pct: v ?? 0 } : x)))}
                      min={0}
                      max={100}
                      decimals={2}
                      comma
                      suffix="%"
                      ariaLabel={`Peso de ${labelOf(w.id)}`}
                      className={`${NUMBER_FIELD} text-right pr-7`}
                    />
                  </div>
                  <button
                    type="button"
                    aria-label={`Sacar ${labelOf(w.id)}`}
                    onClick={() => setWeights(weights.filter((x) => x.id !== w.id))}
                    className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                  >
                    <X aria-hidden className="h-4 w-4" />
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="mt-2">
            {isFull ? (
              <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
                Se llegó a {MAX_RESEARCH_ASSETS} activos entre todas las carteras y el benchmark. Para sumar uno hay que sacar otro.
              </p>
            ) : (
              <AssetSearch valuations={valuations} taken={own} onAdd={add} />
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
            <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
              Suma{" "}
              <span className={`font-mono font-medium tabular-nums ${addsUp(weights) ? "text-[var(--ink-primary)]" : "text-[var(--signal-warn)]"}`}>
                {num(total)}%
              </span>
              {weights.length > 0 && !addsUp(weights) && total > 0 && ". Se calcula en proporción."}
            </p>
            {weights.length > 0 && !addsUp(weights) && (
              <button type="button" onClick={() => setWeights(toHundred(weights))} className={TEXT_BUTTON}>
                Llevar a 100%
              </button>
            )}
            {weights.length > 1 && (
              <button type="button" onClick={() => setWeights(equalWeights(weights))} className={TEXT_BUTTON}>
                Partes iguales
              </button>
            )}
            {portfolios.length > 1 && (
              <button type="button" onClick={() => onRemovePortfolio(active.slot)} className={`${TEXT_BUTTON} gap-1 @xl:ml-auto`}>
                <Trash2 aria-hidden className="h-3.5 w-3.5" />
                Quitar esta cartera
              </button>
            )}
          </div>
        </Card>

        <Card id="inv-condiciones" className="@4xl:col-span-5" title="Condiciones" note="Las mismas para todas las carteras. Todo en dólares.">
          <div className="grid gap-3 grid-cols-2">
            <Field label="Período">
              <select value={settings.range} onChange={(e) => onSettings({ range: e.target.value as LabRange })} className={FIELD}>
                {RANGES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Benchmark">
              <select
                value={settings.benchmark ?? NO_BENCHMARK}
                onChange={(e) => onSettings({ benchmark: e.target.value === NO_BENCHMARK ? null : (e.target.value as ResearchAssetId) })}
                className={FIELD}
              >
                <option value={NO_BENCHMARK}>Sin benchmark</option>
                {BENCHMARKS.map((a) => (
                  <option key={a.id} value={a.id} disabled={!roomFor({ ...lab, settings: { ...settings, benchmark: null } }, null)(a.id, new Set())}>
                    {a.symbol} · {a.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Capital inicial, US$">
              <NumericInput
                value={settings.initialCapital}
                onChange={(v) => v && onSettings({ initialCapital: v })}
                min={1}
                max={1e12}
                comma
                thousands
                className={NUMBER_FIELD}
              />
            </Field>
            <Field label="Costo de rebalancear (por punta), en pb">
              <NumericInput
                value={settings.transactionCostBps}
                onChange={(v) => v !== undefined && onSettings({ transactionCostBps: v })}
                min={0}
                max={1000}
                comma
                className={NUMBER_FIELD}
              />
            </Field>
            <Field label="Costo anual (TER), en pb">
              <NumericInput
                value={settings.annualFeeBps}
                onChange={(v) => v !== undefined && onSettings({ annualFeeBps: v })}
                min={0}
                max={500}
                comma
                className={NUMBER_FIELD}
              />
            </Field>
            <Field label="Aportes o retiros">
              <select
                value={settings.contributionFreq}
                onChange={(e) => onSettings({ contributionFreq: e.target.value as ResearchContributionFreq })}
                className={FIELD}
              >
                {FREQUENCIES.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </Field>
            {settings.contributionFreq !== "none" && (
              <Field label="Monto, US$ (negativo es retiro)">
                <NumericInput
                  value={settings.periodicContribution}
                  onChange={(v) => v !== undefined && onSettings({ periodicContribution: v })}
                  min={-1e9}
                  max={1e9}
                  comma
                  thousands
                  className={NUMBER_FIELD}
                />
              </Field>
            )}
            {settings.range === "custom" && (
              <>
                <Field label="Desde">
                  <input
                    type="date"
                    value={settings.customFrom}
                    onChange={(e) => onSettings({ customFrom: e.target.value })}
                    className={FIELD}
                  />
                </Field>
                <Field label="Hasta">
                  <input
                    type="date"
                    value={settings.customTo}
                    onChange={(e) => onSettings({ customTo: e.target.value })}
                    className={FIELD}
                  />
                </Field>
              </>
            )}
          </div>
          <div className="mt-3">
            <span className="mb-1 block text-xs text-[var(--ink-secondary)]">Atajos de crisis</span>
            <div className="flex flex-wrap gap-1.5">
              {HISTORICAL_CRISES.map((crisis) => {
                const isSelected = settings.range === "custom" && settings.customFrom === crisis.from && settings.customTo === crisis.to;
                return (
                  <button
                    key={crisis.id}
                    type="button"
                    aria-pressed={isSelected}
                    title={crisis.note}
                    onClick={() => onSettings({ range: "custom", customFrom: crisis.from, customTo: crisis.to })}
                    className={`min-h-8 cursor-pointer rounded-md border px-2 text-xs transition-colors ${
                      isSelected
                        ? "border-[var(--border-strong)] bg-[var(--surface-muted)] font-medium text-[var(--ink-primary)]"
                        : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {crisis.label}
                  </button>
                );
              })}
              {settings.range === "custom" && (
                <button type="button" onClick={() => onSettings({ range: "all", customFrom: "", customTo: "" })} className={`${TEXT_BUTTON} px-1 text-xs`}>
                  Ver todo
                </button>
              )}
            </div>
          </div>
          <HowItWorks>
            El costo de rebalanceo se cobra sobre lo que se mueve y el TER se descuenta a diario. En rebalanceo normal los aportes entran al cierre sin
            cambiar el rendimiento; en «Solo con aportes o retiros» se dirigen hacia los activos atrasados sin vender.
          </HowItWorks>
        </Card>
      </div>
    </div>
  );
}
