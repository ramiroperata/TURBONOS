"use client";

import { shortDate } from "@/components/macro/ElectionPanel";
import { OVERVIEW_NUM, OVERVIEW_TH } from "@/components/macro/overviewParts";
import type { AuctionRow } from "@/engine/macro/pesoDebt";
import { formatNumberAR } from "@/lib/format";
import { formatDayMonth, signedText } from "@/lib/macro/formatMacro";

/** En qué se mide la tasa de cada tipo. Los duales licitados con su pata CER o dólar linked van con ellos. */
const RATE_UNIT: Readonly<Record<AuctionRow["family"], string>> = {
  FIXED: "Tasa fija, % mensual",
  TAMAR: "TAMAR, % mensual",
  CER: "CER, real, TEA",
  DOLLAR_LINKED: "Dólar linked, en dólares, TEA",
};

const rate = (value: number) => `${formatNumberAR(value, 2)}%`;

/** Qué se adjudicó en una licitación: monto, tasa de corte y la de hoy. */
export function AuctionTable({ rows, priceDate, change = false }: { rows: readonly AuctionRow[]; priceDate: string; change?: boolean }) {
  const families = [...new Set(rows.map((r) => r.family))];
  const head = `${OVERVIEW_TH} pl-2.5 text-right`;
  return (
    <table className="w-full border-collapse">
      <caption className="sr-only">Títulos adjudicados, con la tasa de corte y la de hoy</caption>
      <thead>
        <tr className="border-b border-[var(--border-strong)]">
          <th scope="col" className={`${OVERVIEW_TH} text-left`}>
            Bono
          </th>
          <th scope="col" className={`${OVERVIEW_TH} pl-2.5 text-left`}>
            Vence
          </th>
          <th scope="col" className={head}>
            $ bill.
          </th>
          <th scope="col" className={head}>
            Corte
          </th>
          <th scope="col" className={head}>
            {formatDayMonth(priceDate)}
          </th>
          {change && (
            <th scope="col" className={`${head} hidden @xl:table-cell`}>
              Cambio
            </th>
          )}
        </tr>
      </thead>
      {families.map((family) => (
        <tbody key={family}>
          <tr>
            <th scope="rowgroup" colSpan={change ? 6 : 5} className="pb-0.5 pt-1.5 text-left text-xs font-normal text-[var(--ink-secondary)]">
              {RATE_UNIT[family]}
            </th>
          </tr>
          {rows
            .filter((r) => r.family === family)
            .map((r) => (
              <tr key={r.ticker} className="border-b border-[var(--border-hairline)]">
                <th scope="row" className="py-1 text-left text-[0.8125rem] font-normal text-[var(--ink-primary)]">
                  {r.ticker}
                  {r.isNew && <span className="ml-1.5 text-xs text-[var(--ink-secondary)]">nuevo</span>}
                </th>
                <td className="whitespace-nowrap py-1 pl-2.5 text-[0.8125rem] text-[var(--ink-secondary)]">{shortDate(r.maturityDate)}</td>
                <td className={`${OVERVIEW_NUM} text-[var(--ink-primary)]`}>{formatNumberAR(r.awardedBillions, 2)}</td>
                <td className={`${OVERVIEW_NUM} text-[var(--ink-primary)]`}>{rate(r.cutoffPct)}</td>
                <td className={`${OVERVIEW_NUM} text-[var(--ink-primary)]`}>{r.nowPct === null ? "—" : rate(r.nowPct)}</td>
                {change && (
                  <td className={`${OVERVIEW_NUM} hidden text-[var(--ink-primary)] @xl:table-cell`}>{r.nowPct === null ? "—" : signedText((r.nowPct - r.cutoffPct) * 100, 0)}</td>
                )}
              </tr>
            ))}
        </tbody>
      ))}
    </table>
  );
}
