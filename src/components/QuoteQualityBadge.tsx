"use client";

import { formatNumberAR } from "@/lib/format";
import { isUnreliableQuote } from "@/lib/quoteMid";
import type { QuoteQuality, QuoteQualityStatus } from "@/types/turbonos";

const LABEL: Record<Exclude<QuoteQualityStatus, "FRESH">, string> = {
  WIDE: "Puntas abiertas",
  STALE: "Sin volumen",
  CROSSED: "Cruzado",
  CLOSED_REF: "Cierre",
  ONE_SIDED: "Una punta",
  MISSING: "Sin precio",
};

/** Atenuar la fila: precio no operable (STALE, CROSSED, ONE_SIDED, MISSING). */
export function isDimmedQuote(q: QuoteQuality | undefined): boolean {
  return isUnreliableQuote(q);
}

/** Badge compacto con estado y spread bid-ask. No muestra nada con puntas activas (FRESH). */
export function QuoteQualityBadge({ quality }: { quality: QuoteQuality | undefined }) {
  if (!quality || quality.status === "FRESH") return null;
  const spread =
    quality.bidAskSpreadPct !== null
      ? `Spread bid-ask ${formatNumberAR(quality.bidAskSpreadPct * 100, 2)}%`
      : "Spread bid-ask —";
  const tone = isUnreliableQuote(quality)
    ? "border-[var(--signal-neg)] text-[var(--signal-neg)] bg-[var(--signal-neg-soft)]"
    : quality.status === "WIDE"
      ? "border-[var(--signal-warn)] text-[var(--signal-warn)] bg-[var(--signal-warn-soft)]"
      : "border-[var(--border-strong)] text-[var(--ink-secondary)] bg-[var(--surface-subtle)]";
  return (
    <span
      title={`${quality.reason ?? LABEL[quality.status]} · ${spread}${quality.excludedFromCurve ? " · fuera de la curva" : ""}`}
      className={`inline-flex items-center whitespace-nowrap rounded border px-1 py-0.5 font-mono text-[0.625rem] font-semibold ${tone}`}
    >
      {LABEL[quality.status]}
    </span>
  );
}
