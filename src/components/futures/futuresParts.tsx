import { SignedNumber } from "@/components/macro/parts";
import type { RateMetric } from "@/engine/futures/board";
import type { TermRates } from "@/engine/futures/rateConversion";
import { formatNumberAR } from "@/lib/format";

export const RATE_OPTIONS: ReadonlyArray<{ value: RateMetric; label: string }> = [
  { value: "tnaPct", label: "TNA" },
  { value: "teaPct", label: "TEA" },
  { value: "temPct", label: "TEM" },
];

export const rateName = (metric: RateMetric) => RATE_OPTIONS.find((o) => o.value === metric)!.label;
export const pct = (value: number, decimals = 2) => `${formatNumberAR(value, decimals)}%`;
export const count = (value: number) => formatNumberAR(value, 0);

/** "—" cuando no corresponde o falta: el motivo está en la explicación de la tarjeta. */
export const DASH = "—";

export const rateText = (rates: TermRates | null | undefined, metric: RateMetric) => (rates ? pct(rates[metric]) : DASH);

/** Cuánto cambió una tasa contra la rueda anterior, en puntos básicos. */
export function RateChange({ now, before, metric }: { now: TermRates | null; before: TermRates | null | undefined; metric: RateMetric }) {
  return now && before ? <SignedNumber value={(now[metric] - before[metric]) * 100} suffix=" pb" /> : DASH;
}
