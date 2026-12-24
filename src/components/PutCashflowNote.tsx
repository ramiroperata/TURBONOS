import { atPutHorizon } from "@/engine/putHorizon";
import type { BondValuation } from "@/types/turbonos";

/** Aviso para calendarios de cobros: con el PUT, el capital se cobra antes que en el calendario. */
export function PutCashflowNote({
  tickers,
  valuations,
}: {
  tickers: string[];
  valuations: BondValuation[];
}) {
  const withPut = valuations.filter(
    (v) => tickers.includes(v.bond.ticker) && atPutHorizon(v).putHorizon
  );
  if (withPut.length === 0) return null;
  return (
    <div className="space-y-1 text-[0.6875rem] leading-relaxed text-[var(--ink-secondary)]">
      {withPut.map((v) => (
        <p key={v.bond.ticker}>
          <strong className="font-mono text-[var(--ink-primary)]">{v.bond.ticker}</strong>: las fechas
          suponen que no ejercés el put. {v.bond.embeddedPut?.description}
        </p>
      ))}
    </div>
  );
}
