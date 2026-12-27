import { MIN_DAYS_TO_ANNUALIZE } from "@/engine/yieldToWorstEngine";
import { usdYieldLabel } from "@/engine/yieldDisplay";
import { formatMoney, formatPct } from "@/lib/format";
import type {
  CorporateBondItem,
  CorporatePurchase,
  CorporatePurchaseSide,
  ExecutionCostConfig,
  UsdYieldConvention,
} from "@/types/turbonos";
import { CostProfileSelector } from "./CostProfileSelector";
import { WorstYield, yieldText } from "./YieldToWorst";
import { InfoTip } from "./InfoTip";

const MISSING: Record<NonNullable<CorporatePurchaseSide["missing"]>, string> = {
  NO_SPECIES: "no cotiza",
  NO_QUOTE: "sin cotización",
  NO_ASK: "sin punta vendedora",
  NOT_COMPUTABLE: "sin dato",
};

const annual = (side: CorporatePurchaseSide, convention: UsdYieldConvention) =>
  convention === "sa" ? side.saPct : side.teaPct;

/** Tabla: TIR comprando al precio de venta con comisión y, debajo, la peor TIR. */
export function PurchaseYieldCell({
  side,
  convention,
}: {
  side: CorporatePurchaseSide | undefined;
  convention: UsdYieldConvention;
}) {
  if (!side || side.missing) {
    return (
      <span className="font-sans text-[0.625rem] text-[var(--ink-muted)]">{side?.missing ? MISSING[side.missing] : "—"}</span>
    );
  }
  const worst = side.yieldToWorst;
  const byCall = worst?.kind === "CALL";
  return (
    <span title={`${side.ticker}: venta ${formatMoney(side.ask, "USD")}, con comisión ${formatMoney(side.paidPrice, "USD")}.${side.warning ? ` ${side.warning}.` : ""}`}>
      <span className="whitespace-nowrap font-bold text-[var(--ink-primary)]">
        {formatPct(annual(side, convention), 2)}
        {side.warning && (
          <span aria-label={side.warning} className="ml-1 text-[var(--signal-warn)]">
            ≈
          </span>
        )}
      </span>
      <span className={`block whitespace-nowrap text-[0.625rem] ${byCall ? "text-[var(--signal-warn)]" : "text-[var(--ink-muted)]"}`}>
        <span className="font-sans">peor </span>
        {worst ? yieldText(worst, convention) : <span className="font-sans">sin verificar</span>}
      </span>
    </span>
  );
}

/** Ficha: precio de venta, comisión y rendimiento en MEP y en cable, lado a lado. */
export function CorporatePurchaseCard({
  item,
  purchase,
  convention,
  marketOpen,
  costs,
  onChangeCosts,
}: {
  item: CorporateBondItem;
  purchase: CorporatePurchase;
  convention: UsdYieldConvention;
  marketOpen: boolean;
  costs: ExecutionCostConfig;
  onChangeCosts: (next: ExecutionCostConfig) => void;
}) {
  const sides = [purchase.mep, purchase.cable];
  const muted = (text: string) => <span className="font-sans font-normal text-[var(--ink-muted)]">{text}</span>;
  const rows: Array<{ label: string; value: (side: CorporatePurchaseSide) => React.ReactNode }> = [
    { label: "Precio de venta", value: (s) => (s.ask === null ? muted(MISSING[s.missing ?? "NO_ASK"]) : formatMoney(s.ask, "USD")) },
    { label: "Con comisión", value: (s) => (s.paidPrice === null ? muted("—") : formatMoney(s.paidPrice, "USD")) },
    { label: usdYieldLabel(convention), value: (s) => (s.teaPct === null ? muted("—") : formatPct(annual(s, convention), 2)) },
    {
      label: "Peor TIR",
      value: (s) =>
        s.teaPct === null ? muted("—") : <WorstYield item={item} worst={s.yieldToWorst} convention={convention} />,
    },
  ];
  const warnings = sides.flatMap((s) => (s.warning ? [`${s.ticker}: ${s.warning.toLowerCase()}`] : []));
  const nearCall = sides.some((s) => s.yieldToWorst?.kind === "CALL" && s.yieldToWorst.daysToDate < MIN_DAYS_TO_ANNUALIZE);

  return (
    <section
      id="corporate-purchase-card"
      className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pb-3 pt-4">
        <div className="flex items-center gap-0.5">
          <h3 className="font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">Si comprás a la punta vendedora</h3>
          <InfoTip label="Si comprás a la punta vendedora">
            Un dólar cable vale más que un dólar MEP, así que las dos TIR no se comparan directo. No incluye impuestos.
            {nearCall && " En un rescate cercano se muestra el resultado directo, sin anualizar."}
          </InfoTip>
        </div>
        <div className="w-full sm:w-72">
          <CostProfileSelector costs={costs} onChange={onChangeCosts} variant="wide" idPrefix="corporate-cost" />
        </div>
      </div>
      <table id="corporate-purchase-table" className="w-full text-right">
        <thead>
          <tr className="border-y border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
            <th className="py-2 pl-4 pr-2" aria-label="Dato" />
            <th className="px-2 py-2 font-semibold">MEP{purchase.mep.ticker && ` · ${purchase.mep.ticker}`}</th>
            <th className="py-2 pl-2 pr-4 font-semibold">Cable{purchase.cable.ticker && ` · ${purchase.cable.ticker}`}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums text-[var(--ink-primary)]">
          {rows.map((r) => (
            <tr key={r.label}>
              <th scope="row" className="py-1.5 pl-4 pr-2 text-left font-sans font-normal text-[var(--ink-secondary)]">
                {r.label}
              </th>
              <td className="px-2 py-1.5 font-semibold">{r.value(purchase.mep)}</td>
              <td className="py-1.5 pl-2 pr-4 font-semibold">{r.value(purchase.cable)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="space-y-1 px-4 py-3 text-[0.6875rem] empty:hidden text-[var(--ink-muted)]">
        {!marketOpen && (
          <p className="text-[var(--signal-warn)]">Rueda cerrada: si hay puntas, son las últimas y pueden no estar al abrir.</p>
        )}
        {warnings.length > 0 && <p className="text-[var(--signal-warn)]">{warnings.join(" · ")}.</p>}
      </div>
    </section>
  );
}
