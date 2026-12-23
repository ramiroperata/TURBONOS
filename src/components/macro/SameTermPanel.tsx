"use client";

import type { ReactNode } from "react";
import { AssumedTermTable, assumedNote, useAssumedTerms } from "@/components/macro/AssumedTermTable";
import { shortDate } from "@/components/macro/ElectionPanel";
import { OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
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

const Dash = () => <span className="text-[var(--ink-muted)]">—</span>;
const WIDE = "hidden @2xl:table-cell";
const WIDEST = "hidden @4xl:table-cell";
const NARROW = "@2xl:hidden";
const TH = `${OVERVIEW_TH} pl-2.5 text-right`;
const CELL = `${OVERVIEW_NUM} py-1.5 align-top text-[var(--ink-primary)]`;

/** El nombre de un grupo de columnas, con una línea que las abarca. Donde entran, `ranged` suma la columna de las puntas. */
const GroupHead = ({ span, ranged = false, children }: { span: number; ranged?: boolean; children: ReactNode }) =>
  (ranged ? [`${WIDE} @4xl:hidden`, WIDEST] : [WIDE]).map((visible, i) => (
    <th key={visible} scope="colgroup" colSpan={span + i} className={`${visible} pb-1 pl-2.5 font-medium`}>
      <span className="block border-b border-[var(--border-hairline)] pb-0.5 text-right">{children}</span>
    </th>
  ));

/** Un bono y su tasa: "TZX27 6,11%". */
function BondCell({ bond, children }: { bond: { ticker: string | null; thin: boolean } | null; children?: ReactNode }) {
  return (
    <td className={`${CELL} ${WIDE}`}>
      {bond ? (
        <>
          <span className="mr-2 font-sans text-xs text-[var(--ink-secondary)]">
            {bond.ticker ?? "Curva"}
            {bond.thin && "*"}
          </span>
          {children}
        </>
      ) : (
        <Dash />
      )}
    </td>
  );
}

/** El empate, y en el celular, debajo, contra qué se compara. */
function TieCell({ value, compare }: { value: string | null; compare: string | null }) {
  return (
    <td className={CELL}>
      {value ? <span className="font-semibold">{value}</span> : <Dash />}
      {value && compare && <span className={`block font-sans text-xs text-[var(--ink-secondary)] ${NARROW}`}>{compare}</span>}
    </td>
  );
}

const CompareCell = ({ text, visible = WIDE }: { text: string | null; visible?: string }) => <td className={`${CELL} ${visible}`}>{text ?? <Dash />}</td>;

/** Con qué inflación y con qué dólar pagan lo mismo los bonos que vencen el mismo día. */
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
    <OverviewCard id="macro-panel-empates" title="Tasa fija, CER y linked al mismo vencimiento" note={`Precios medios del ${formatDayMonth(priceDate)}`} onOpen={onOpen} className={className}>
      {shared.length === 0 ? (
        <p className="py-6 text-center text-[0.8125rem] text-[var(--ink-secondary)]">Faltan los precios de los bonos en pesos para hacer la cuenta.</p>
      ) : (
        <>
          <table className="w-full border-collapse">
            <caption className="sr-only">Tasa de los bonos que vencen el mismo día, y con qué inflación y qué dólar pagan lo mismo</caption>
            <thead>
              <tr className="text-xs text-[var(--ink-secondary)]">
                <td />
                <GroupHead span={3}>Tasa de cada uno</GroupHead>
                <GroupHead span={2} ranged>Inflación, % mensual</GroupHead>
                <GroupHead span={3} ranged>Dólar oficial</GroupHead>
              </tr>
              <tr className="border-b border-[var(--border-strong)]">
                <th scope="col" className={`${OVERVIEW_TH} text-left align-bottom`}>
                  Vence
                </th>
                <th scope="col" className={`${TH} ${WIDE}`}>
                  Fija, TEM
                </th>
                <th scope="col" className={`${TH} ${WIDE}`}>
                  CER, TEA real
                </th>
                <th scope="col" className={`${TH} ${WIDE}`}>
                  Linked, TEA
                </th>
                <th scope="col" className={`${TH} align-bottom`}>
                  <span className={NARROW}>Inflación que empata</span>
                  <span className="hidden @2xl:inline">Empata</span>
                </th>
                <th scope="col" className={`${TH} ${WIDEST}`}>
                  Según las puntas
                </th>
                <th scope="col" className={`${TH} ${WIDE}`}>
                  REM
                </th>
                <th scope="col" className={`${TH} align-bottom`}>
                  <span className={NARROW}>Dólar que empata</span>
                  <span className="hidden @2xl:inline">Empata</span>
                </th>
                <th scope="col" className={`${TH} ${WIDEST}`}>
                  Según las puntas
                </th>
                <th scope="col" className={`${TH} ${WIDE}`}>
                  Futuro
                </th>
                <th scope="col" className={`${TH} ${WIDE}`}>
                  REM
                </th>
              </tr>
            </thead>
            <tbody>
              {shared.map((r) => {
                const rem = r.inflation && expectedText(r.inflation.rem, rateText);
                const future = r.dollar?.future ? pesosText(r.dollar.future) : null;
                return (
                  <tr key={r.date} className="border-b border-[var(--border-hairline)] last:border-b-0">
                    <th scope="row" className="py-1.5 text-left align-top text-[0.8125rem] font-normal text-[var(--ink-primary)]">
                      {shortDate(r.date)}
                      <span className={`block text-xs text-[var(--ink-secondary)] ${NARROW}`}>
                        {bondsOf(r)
                          .map((b) => `${b.ticker}${b.thin ? "*" : ""}`)
                          .join(", ")}
                      </span>
                    </th>
                    <BondCell bond={r.fixed}>{r.fixed && fixedText(r.fixed)}</BondCell>
                    <BondCell bond={r.cer}>{r.cer && rateText(r.cer.ratePct)}</BondCell>
                    <BondCell bond={r.linked}>{r.linked && rateText(r.linked.ratePct)}</BondCell>
                    <TieCell value={r.inflation && rateText(r.inflation.value)} compare={rem && `REM ${rem}`} />
                    <CompareCell text={r.inflation && rangeText(r.inflation.range, rateText)} visible={WIDEST} />
                    <CompareCell text={rem} />
                    <TieCell value={r.dollar && pesosText(r.dollar.value)} compare={future && `Futuro ${future}`} />
                    <CompareCell text={r.dollar && rangeText(r.dollar.range, pesosText)} visible={WIDEST} />
                    <CompareCell text={future} />
                    <CompareCell text={r.dollar && expectedText(r.dollar.rem, pesosText)} />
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
          <p className="mt-auto pt-3 text-xs leading-snug text-[var(--ink-secondary)]">
            La inflación que empata es el promedio de los datos que faltan publicar: con más, paga más el CER. Con un dólar más alto que el que empata, paga más el
            linked. ≈ es estimado.{hasThin && " * Poco operado."}
            {known.length > 0 && ` ${known.join(" y ")}: el CER que cobra ya está publicado.`} {futuresNote}
          </p>
        </>
      )}
    </OverviewCard>
  );
}
