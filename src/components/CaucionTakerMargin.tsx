"use client";

import { useSyncExternalStore } from "react";
import { RotateCcw } from "lucide-react";
import type { CaucionRates } from "@/types/turbonos";
import { takerCaucionTna } from "@/engine/leverageEngine";
import { formatNumberAR, formatPct } from "@/lib/format";
import { CAUCION_TAKER_MARGIN_LIMITS, DEFAULT_CAUCION_TAKER_MARGIN_PCT } from "@/lib/scenarioLimits";
import {
  parseCaucionTakerMargin,
  readRawCaucionTakerMargin,
  saveCaucionTakerMargin,
  subscribeStorage,
} from "@/lib/storage";
import { NumericInput } from "./NumericInput";

const getServerNull = () => null;

/** Margen tomador guardado (pp de TNA); se actualiza en todos los paneles a la vez. */
export function useCaucionTakerMargin(): number {
  return parseCaucionTakerMargin(
    useSyncExternalStore(subscribeStorage, readRawCaucionTakerMargin, getServerNull)
  );
}

/** Campo editable del margen tomador, con botón para volver al default. */
export function CaucionTakerMarginField({ value }: { value: number }) {
  const [min, max] = CAUCION_TAKER_MARGIN_LIMITS;
  return (
    <div className="space-y-1">
      <span className="flex items-center justify-between gap-1 text-[0.625rem] uppercase text-[var(--ink-muted)]">
        <span>Margen tomador</span>
        {value !== DEFAULT_CAUCION_TAKER_MARGIN_PCT && (
          <button
            type="button"
            onClick={() => saveCaucionTakerMargin(DEFAULT_CAUCION_TAKER_MARGIN_PCT)}
            title={`Volver al default (${formatNumberAR(DEFAULT_CAUCION_TAKER_MARGIN_PCT, 1)} pp)`}
            aria-label="Volver al margen tomador por defecto"
            className="cursor-pointer text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        )}
      </span>
      <NumericInput
        value={value}
        onChange={(v) => v !== undefined && saveCaucionTakerMargin(v)}
        decimals={2}
        min={min}
        max={max}
        suffix="pp"
        ariaLabel="Margen tomador en puntos de TNA"
        title="Diferencia entre la tasa colocadora publicada y la que paga quien toma caución."
      />
    </div>
  );
}

/** Desglose Colocadora + Margen tomador = TNA tomadora, con aviso si la tasa es estimada. */
export function CaucionTakerBreakdown({
  placementTnaPct,
  takerMarginPct,
  source,
}: {
  placementTnaPct: number;
  takerMarginPct: number;
  /** Origen de la colocadora; null si la cargó el usuario o no hay dato. */
  source: CaucionRates["source"] | null;
}) {
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[0.6875rem] text-[var(--ink-muted)]">
      <span>
        Colocadora <span className="font-mono text-[var(--ink-secondary)]">{formatPct(placementTnaPct, 2)}</span>
        {" + "}Margen tomador{" "}
        <span className="font-mono text-[var(--ink-secondary)]">{formatNumberAR(takerMarginPct, 2)} pp</span>
        {" = "}TNA tomadora{" "}
        <strong className="font-mono text-[var(--ink-primary)]">
          {formatPct(takerCaucionTna(placementTnaPct, takerMarginPct), 2)}
        </strong>
      </span>
      {source === "estimated" && (
        <span
          title="Sin dato de caución en vivo: la colocadora se estima desde la TAMAR."
          className="rounded border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-1.5 py-0.5 text-[0.625rem] font-semibold text-[var(--signal-warn)]"
        >
          Estimada desde TAMAR
        </span>
      )}
    </p>
  );
}
