"use client";

import { AssumedTermTable, assumedNote, useAssumedTerms } from "@/components/macro/AssumedTermTable";
import { shortDate } from "@/components/macro/ElectionPanel";
import { Folded, OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import type { Expected, SameTermRow, Tie } from "@/engine/macro/sameTerm";
import { formatNumberAR } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";

export const rateText = (value: number) => `${formatNumberAR(value, 2)}%`;
export const pesosText = (value: number) => formatNumberAR(value, 0);
export const expectedText = (expected: Expected | null, write: (value: number) => string) => (expected ? `${expected.estimated ? "≈" : ""}${write(expected.value)}` : null);
/** "1,63 a 1,65%" */
export const rangeText = (range: Tie["range"], write: (value: number) => string) => range && `${write(range.min).replace("%", "")} a ${write(range.max)}`;
/** Sin un bono a tasa fija que venza ese día, la tasa sale de la curva y va como estimada. */
export const fixedText = (fixed: NonNullable<SameTermRow["fixed"]>) => `${fixed.ticker ? "" : "≈"}${rateText(fixed.temPct)}`;

/** Los bonos que de verdad vencen ese día. */
export const bondsOf = ({ fixed, cer, linked }: SameTermRow) => [
  ...(fixed?.ticker ? [{ ticker: fixed.ticker, thin: fixed.thin }] : []),
  ...[cer, linked].flatMap((bond) => (bond ? [{ ticker: bond.ticker, thin: bond.thin }] : [])),
];

/** En la pantalla general, solo los vencimientos que comparten al menos dos bonos y que alcanza la tasa fija. */
const isShared = (row: SameTermRow) => row.fixed !== null && bondsOf(row).length > 1;

const HEAD = `${OVERVIEW_TH} pl-2.5 text-right align-bottom leading-tight`;

/** El número que empata y, debajo, contra qué se compara. */
function TieCell({ value, compare }: { value: string | null; compare: string | null }) {
  return (
    <td className={`${OVERVIEW_NUM} py-1 align-top text-[var(--ink-primary)]`}>
      {value ? <span className="font-semibold">{value}</span> : <span className="text-[var(--ink-muted)]">—</span>}
      {value && compare && <span className="block font-sans text-xs text-[var(--ink-secondary)]">{compare}</span>}
    </td>
  );
}

/** Con qué inflación y con qué dólar pagan lo mismo los bonos que vencen el mismo día. Las tasas y las puntas están en el tema. */
export function SameTermPanel({
  rows,
  priceDate,
  futuresNote,
  onOpen,
  className,
}: {
  rows: readonly SameTermRow[];
  /** Rueda de los precios de los bonos. */
  priceDate: string;
  futuresNote: string;
  onOpen: () => void;
  className?: string;
}) {
  const shared = rows.filter(isShared);
  const known = shared.filter((r) => r.cerKnown).map((r) => r.cer!.ticker);
  const hasThin = shared.some((r) => bondsOf(r).some((b) => b.thin));
  const assumed = useAssumedTerms(shared);
  return (
    <OverviewCard id="macro-panel-empates" title="Fija, CER y linked: qué los empata" onOpen={onOpen} className={`${className ?? ""} ${shared.length === 0 ? "self-start" : ""}`}>
      {shared.length === 0 ? (
        <p className="text-[0.8125rem] text-[var(--ink-secondary)]">Faltan los precios de los bonos en pesos para hacer la cuenta.</p>
      ) : (
        <>
          <table className="w-full border-collapse">
            <caption className="sr-only">Bonos que vencen el mismo día, y con qué inflación y qué dólar pagan lo mismo</caption>
            <thead>
              <tr className="border-b border-[var(--border-strong)]">
                <th scope="col" className={`${OVERVIEW_TH} text-left align-bottom`}>
                  Vence
                </th>
                <th scope="col" className={HEAD}>
                  Inflación mensual
                </th>
                <th scope="col" className={HEAD}>
                  Dólar oficial
                </th>
              </tr>
            </thead>
            <tbody>
              {shared.map((r) => {
                const rem = r.inflation && expectedText(r.inflation.rem, rateText);
                const future = r.dollar?.future ? pesosText(r.dollar.future) : null;
                return (
                  <tr key={r.date} className="border-b border-[var(--border-hairline)] last:border-b-0">
                    <th scope="row" className="py-1 text-left align-top text-[0.8125rem] font-normal text-[var(--ink-primary)]">
                      {shortDate(r.date)}
                      <span className="block text-xs text-[var(--ink-secondary)]">
                        {bondsOf(r)
                          .map((b) => `${b.ticker}${b.thin ? "*" : ""}`)
                          .join(", ")}
                      </span>
                    </th>
                    <TieCell value={r.inflation && rateText(r.inflation.value)} compare={rem && `REM ${rem}`} />
                    <TieCell value={r.dollar && pesosText(r.dollar.value)} compare={future && `Futuro ${future}`} />
                  </tr>
                );
              })}
            </tbody>
          </table>
          {assumed && (
            <div className="mt-3 border-t border-[var(--border-strong)] pt-3">
              <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3">
                <h4 className="text-[0.8125rem] font-semibold text-[var(--ink-primary)]">Si se cumplen los supuestos de la mesa</h4>
                <p className="text-xs text-[var(--ink-secondary)]">{assumedNote(assumed.assumptions)}</p>
              </div>
              <AssumedTermTable rows={assumed.rows} />
            </div>
          )}
          <Folded lead={<>Precios medios del {formatDayMonth(priceDate)}.{hasThin && " * Poco operado."}</>}>
            La inflación que empata es el promedio de los datos que faltan publicar: con más, paga más el CER. Con un dólar más alto que el que empata, paga más el
            linked. ≈ es estimado.
            {known.length > 0 && ` ${known.join(" y ")}: el CER que cobra ya está publicado.`} {futuresNote}
          </Folded>
        </>
      )}
    </OverviewCard>
  );
}
