import { computeCallScenarios, DEFAULT_CALL_NOTICE_BDAYS, MIN_DAYS_TO_ANNUALIZE } from "@/engine/yieldToWorstEngine";
import { formatDateAR, formatPct } from "@/lib/format";
import type { CorporateBondItem, CorporateBondRow, UsdYieldConvention, YieldToWorst } from "@/types/turbonos";
import { SourceLink } from "./SourceLink";

const signed = (pct: number) => `${pct > 0 ? "+" : ""}${formatPct(pct, 2)}`;

/** Anualizado si el plazo lo admite; en rescates a pocos días, el resultado directo. */
export function yieldText(s: YieldToWorst, convention: UsdYieldConvention): string {
  const annual = convention === "sa" ? s.saPct : s.teaPct;
  if (annual === null || (s.kind === "CALL" && s.daysToDate < MIN_DAYS_TO_ANNUALIZE)) {
    return `${signed(s.directReturnPct)} directo`;
  }
  return formatPct(annual, 2);
}

export function YieldToWorstCell({ row, convention }: { row: CorporateBondRow; convention: UsdYieldConvention }) {
  if (row.impliedTirTeaPct === null) return <>—</>;
  return <WorstYield item={row.item} worst={row.yieldToWorst} convention={convention} />;
}

export function WorstYield({
  item,
  worst,
  convention,
}: {
  item: CorporateBondItem;
  worst: YieldToWorst | null;
  convention: UsdYieldConvention;
}) {
  if (!worst) {
    return (
      <span className="font-sans text-[0.625rem] text-[var(--ink-muted)]" title="No pudimos leer la cláusula de rescate de esta ON: puede ser rescatable.">
        sin verificar
      </span>
    );
  }
  if (worst.kind === "MATURITY") {
    return (
      <span
        className="text-[var(--ink-muted)]"
        title={
          item.callTerms?.steps.length === 0
            ? "El emisor no puede rescatarla a su opción."
            : "Ningún rescate rinde menos que llegar al vencimiento."
        }
      >
        {yieldText(worst, convention)}
      </span>
    );
  }
  return (
    <span title={`Si el emisor la rescata el ${formatDateAR(worst.date)} al ${formatPct(worst.callPricePct, 2)} del capital.`}>
      <span className="whitespace-nowrap font-bold text-[var(--signal-warn)]">{yieldText(worst, convention)}</span>
      <span className="block whitespace-nowrap font-sans text-[0.625rem] text-[var(--ink-muted)]">rescate {formatDateAR(worst.date)}</span>
    </span>
  );
}

/** Ficha: qué rinde la ON en cada rescate posible, contra el vencimiento. */
export function CallScenariosCard({
  row,
  settlementDate,
  convention,
}: {
  row: CorporateBondRow;
  settlementDate: string;
  convention: UsdYieldConvention;
}) {
  const { callTerms } = row.item;
  const scenarios = callTerms && row.price !== null ? computeCallScenarios(row.item, settlementDate, row.price) : [];
  const worst = row.yieldToWorst;
  return (
    <section
      id="corporate-call-card"
      className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-xs"
    >
      <h3 className="px-4 pb-2 pt-4 font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">Rescate anticipado</h3>
      {!callTerms ? (
        <p className="px-4 pb-4 text-[var(--signal-warn)]">
          Cláusula sin verificar: no pudimos leer el prospecto. La TIR supone que llega al vencimiento, y el emisor podría rescatarla antes.
        </p>
      ) : callTerms.steps.length === 0 ? (
        <p className="px-4 pb-4 text-[var(--ink-secondary)]">
          El emisor no puede rescatarla a su opción antes del vencimiento; solo si cambian los impuestos. Fuente: <SourceLink name={callTerms.source} url={callTerms.sourceUrl} />.
        </p>
      ) : (
        <>
          <p className={`px-4 pb-3 ${worst?.kind === "CALL" ? "text-[var(--signal-warn)]" : "text-[var(--ink-secondary)]"}`}>
            {worst?.kind === "CALL"
              ? `A este precio, el peor caso es que el emisor la rescate el ${formatDateAR(worst.date)}: ${yieldText(worst, convention)}.`
              : worst === null
                ? "El emisor puede rescatarla antes del vencimiento. Sin precio no se puede medir cuánto rinde en cada rescate."
                : "A este precio, ningún rescate rinde menos que llegar al vencimiento."}
          </p>
          {scenarios.length > 0 && (
            <table id="corporate-call-table" className="w-full text-right">
              <thead>
                <tr className="border-y border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="py-2 pl-4 pr-2 text-left font-semibold">Escenario</th>
                  <th className="px-2 py-2 font-semibold">Fecha</th>
                  <th className="px-2 py-2 font-semibold">Precio</th>
                  <th className="py-2 pl-2 pr-4 font-semibold">Rinde</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums text-[var(--ink-secondary)]">
                {scenarios.map((s) => (
                  <tr key={`${s.kind}-${s.date}`} className={worst && s.date === worst.date ? "font-bold text-[var(--ink-primary)]" : ""}>
                    <td className="py-1.5 pl-4 pr-2 text-left font-sans">{s.kind === "CALL" ? "Rescate" : "Vencimiento"}</td>
                    <td className="px-2 py-1.5">{formatDateAR(s.date)}</td>
                    <td className="px-2 py-1.5">{formatPct(s.callPricePct ?? 100, 3)}</td>
                    <td className="py-1.5 pl-2 pr-4">{yieldText(s, convention)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="px-4 py-3 text-[0.6875rem] text-[var(--ink-muted)]">
            Precio en % del capital, más el interés corrido.
            {callTerms.makeWholeBeforeFirst &&
              settlementDate < callTerms.steps[0].from &&
              ` Antes del ${formatDateAR(callTerms.steps[0].from)} solo puede rescatarla compensando al tenedor.`}
            {callTerms.minNoticeBdays === undefined && callTerms.minNoticeDays === undefined && ` Preaviso supuesto: ${DEFAULT_CALL_NOTICE_BDAYS} días hábiles.`}{" "}
            Fuente: <SourceLink name={callTerms.source} url={callTerms.sourceUrl} />.
          </p>
        </>
      )}
    </section>
  );
}
