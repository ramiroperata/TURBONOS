"use client";

import { useMemo, useState } from "react";
import { RotateCcw, SlidersHorizontal } from "lucide-react";
import type { SignalThresholds } from "@/types/turbonos";
import {
  DEFAULT_SIGNAL_THRESHOLDS,
  SIGNAL_THRESHOLD_LIMITS,
  resolveSignalThresholds,
  sanitizeSignalThresholds,
} from "@/lib/scenarioLimits";
import { saveSignalThresholdOverrides } from "@/lib/storage";
import { formatNumberAR } from "@/lib/format";
import { NumericInput } from "./NumericInput";

const FIELDS: Array<{ key: keyof SignalThresholds; label: string; unit: string; group: string }> = [
  { key: "embiGo", label: "EMBI para entrar", unit: "pb", group: "Compresión de riesgo país" },
  { key: "embiOff", label: "EMBI para salir", unit: "pb", group: "Compresión de riesgo país" },
  { key: "shortLegGoPct", label: "TIR tramo corto para entrar", unit: "%", group: "Soberano defensivo" },
  { key: "shortLegWatchPct", label: "TIR tramo corto para vigilar", unit: "%", group: "Soberano defensivo" },
  { key: "slopeExtremeBps", label: "Pendiente extrema", unit: "pb", group: "Curve trade USD" },
  { key: "canjeHighPct", label: "Canje alto", unit: "%", group: "Canje C ↔ D" },
  { key: "canjeLowPct", label: "Canje bajo", unit: "%", group: "Canje C ↔ D" },
  { key: "mepDispersionGoPct", label: "Ahorro vs AL30", unit: "%", group: "MEP por especie" },
  { key: "carryMarginGoPct", label: "Margen de carry", unit: "pp", group: "Carry en pesos" },
  { key: "leverageSpreadGoPct", label: "Spread vs caución", unit: "pp", group: "Apalancamiento" },
  { key: "rotationMinEdgePct", label: "Ventaja mínima al vencimiento", unit: "%", group: "CER y DL vs tasa fija" },
];

/**
 * Botón "Umbrales" del semáforo: edita los umbrales con validación en vivo
 * (rangos e invariantes de orden), aplica y persiste solo los cambios.
 */
export function SignalThresholdsEditor({ overrides }: { overrides: Partial<SignalThresholds> }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<SignalThresholds>(() => resolveSignalThresholds(overrides));
  const active = useMemo(() => resolveSignalThresholds(overrides), [overrides]);
  const isCustom = Object.keys(sanitizeSignalThresholds(overrides).overrides).length > 0;
  const check = useMemo(() => sanitizeSignalThresholds(draft), [draft]);
  const dirty = (Object.keys(draft) as Array<keyof SignalThresholds>).some((k) => draft[k] !== active[k]);

  const toggle = () => {
    if (!open) setDraft(active);
    setOpen(!open);
  };

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex items-center gap-1.5">
        {isCustom && (
          <span className="rounded-md border border-[var(--brand-accent)] bg-[var(--brand-soft)] px-1.5 py-0.5 text-[0.625rem] font-semibold text-[var(--brand-accent)]">
            Personalizado
          </span>
        )}
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[0.6875rem] font-semibold text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" /> Umbrales
        </button>
      </div>
      {open && (
        <div className="w-full max-w-2xl space-y-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-3 shadow-[var(--shadow-popover)]">
          <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
            {FIELDS.map((f) => {
              const [lo, hi] = SIGNAL_THRESHOLD_LIMITS[f.key];
              const changed = draft[f.key] !== DEFAULT_SIGNAL_THRESHOLDS[f.key];
              return (
                <label key={f.key} className="flex items-center justify-between gap-2 text-[0.6875rem]">
                  <span className="text-[var(--ink-secondary)]">
                    <span className="block text-[0.625rem] text-[var(--ink-muted)]">{f.group}</span>
                    {f.label}
                  </span>
                  <span className="flex items-center gap-1">
                    <NumericInput
                      value={draft[f.key]}
                      onChange={(v) => {
                        if (v !== undefined) setDraft({ ...draft, [f.key]: v });
                      }}
                      min={lo}
                      max={hi}
                      highlighted={changed}
                      highlightTone="custom"
                      ariaLabel={`${f.group}: ${f.label} (${f.unit})`}
                      title={`Rango ${formatNumberAR(lo, 2)} a ${formatNumberAR(hi, 2)} ${f.unit} · default ${formatNumberAR(DEFAULT_SIGNAL_THRESHOLDS[f.key], 2)}`}
                      className="w-20"
                    />
                    <span className="w-5 text-[0.625rem] text-[var(--ink-muted)]">{f.unit}</span>
                  </span>
                </label>
              );
            })}
          </div>
          {check.warnings.length > 0 && (
            <ul className="space-y-0.5 rounded-md bg-[var(--signal-warn-soft)] px-2 py-1.5 text-[0.625rem] text-[var(--signal-warn)]">
              {check.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setDraft({ ...DEFAULT_SIGNAL_THRESHOLDS });
                saveSignalThresholdOverrides({});
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2.5 py-1 text-[0.6875rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              <RotateCcw className="h-3 w-3" /> Restaurar defaults
            </button>
            <button
              type="button"
              disabled={!dirty}
              onClick={() => {
                saveSignalThresholdOverrides(check.overrides);
                setDraft(check.thresholds);
              }}
              className="cursor-pointer rounded-md border border-[var(--brand-accent)] bg-[var(--brand-soft)] px-2.5 py-1 text-[0.6875rem] font-semibold text-[var(--brand-accent)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Aplicar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
