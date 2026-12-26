"use client";

import { THIN_BALANCE_MEASURED_ISO, THIN_BALANCE_RECORD } from "@/data/credit/thinBalanceRecord";
import { THIN_BALANCE, isThinBalance, type IssuerCredit } from "@/engine/issuerCredit";
import { formatDateAR, formatMonthLabel, formatNumberAR, formatPct } from "@/lib/format";

const LIMIT_LIQUIDITY = `${formatNumberAR(THIN_BALANCE.liquidityToShortDebt, 1)}x`;
const LIMIT_EQUITY = formatPct(THIN_BALANCE.equityToAssetsPct, 0);
const HEAD_ROW =
  "border-y border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-right text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]";

/** Caja y patrimonio bajos a la vez, con lo que pasó antes con esa condición. Es un dato, no una alerta: va sin color. */
export function ThinBalanceCard({ credit }: { credit: IssuerCredit }) {
  const { issuer, points, latest } = credit;
  if (!latest || issuer.isBank) return null;

  const now = isThinBalance(issuer, latest);
  const measured = points.filter((p) => isThinBalance(issuer, p) !== null);
  const met = measured.filter((p) => isThinBalance(issuer, p));
  const answer = now === null ? "Sin dato para saberlo" : now ? "Se cumplen las dos" : "No se cumplen las dos";
  const conditions = [
    {
      label: `Caja e inversiones menores a ${LIMIT_LIQUIDITY} la deuda a 12 meses`,
      value: latest.liquidityToShortDebt === null ? "sin dato" : `${formatNumberAR(latest.liquidityToShortDebt, 2)}x`,
      met: latest.liquidityToShortDebt === null ? null : latest.liquidityToShortDebt < THIN_BALANCE.liquidityToShortDebt,
    },
    {
      label: `Patrimonio menor a ${LIMIT_EQUITY} del activo`,
      value: formatPct(latest.equityToAssetsPct, 1),
      met: latest.equityToAssetsPct < THIN_BALANCE.equityToAssetsPct,
    },
  ];

  return (
    <section
      id="thin-balance-card"
      className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-xs text-[var(--ink-secondary)]"
    >
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">Para revisar: caja y patrimonio juntos</h3>
          <span className="font-semibold text-[var(--ink-primary)]">
            {answer} · {formatMonthLabel(latest.closeISO.slice(0, 7))}
          </span>
        </div>
        <dl className="space-y-1.5">
          {conditions.map((c) => (
            <div key={c.label} className="flex items-baseline justify-between gap-4">
              <dt>{c.label}</dt>
              <dd className="whitespace-nowrap font-mono tabular-nums text-[var(--ink-primary)]">
                {c.value}
                {c.met !== null && <span className="ml-2 font-sans text-[var(--ink-muted)]">{c.met ? "sí" : "no"}</span>}
              </dd>
            </div>
          ))}
        </dl>
        {measured.length > 0 && (
          <p className="leading-relaxed">
            {met.length === 0
              ? `No se cumplieron juntas en ninguno de los ${measured.length} balances con dato.`
              : `Se cumplieron juntas en ${met.length} de los ${measured.length} balances con dato: ${met.map((p) => formatMonthLabel(p.closeISO.slice(0, 7))).join(", ")}.`}
          </p>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full">
          <caption className="px-4 pb-2 text-left font-semibold text-[var(--ink-primary)]">Qué pasó antes con esta condición</caption>
          <thead>
            <tr className={HEAD_ROW}>
              <th className="py-2 pl-4 pr-2 text-left font-semibold">Empresas no financieras con ONs</th>
              {THIN_BALANCE_RECORD.map((r) => (
                <th key={r.label} className="px-2 py-2 font-semibold last:pr-4">
                  {r.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hairline)] text-right font-mono tabular-nums">
            {(
              [
                ["Incumplimientos en los que se cumplía en el año previo", "defaultsFlagged", "defaults"],
                ["Empresas que la cumplieron sin incumplir en el año siguiente", "companiesFlagged", "companies"],
                ["Balances que la cumplían y terminaron en incumplimiento", "flaggedDefaulted", "flagged"],
              ] as const
            ).map(([label, part, total]) => (
              <tr key={part}>
                <td className="py-1.5 pl-4 pr-2 text-left font-sans">{label}</td>
                {THIN_BALANCE_RECORD.map((r) => (
                  <td key={r.label} className="whitespace-nowrap px-2 py-1.5 last:pr-4">
                    {r[part]} de {r[total]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="px-4 py-3 text-[0.6875rem] leading-relaxed text-[var(--ink-muted)]">
        No es un pronóstico: la mayoría de los balances que la cumplían no terminó en incumplimiento, y varios incumplimientos no se
        vieron venir. Son pocos casos, y los límites se eligieron con los de 2024 a 2026. Incumplimiento: no pagar una deuda, pedir
        concurso o reestructurar toda la deuda financiera dentro de los 12 meses. Medido el {formatDateAR(THIN_BALANCE_MEASURED_ISO)} con
        las planillas de la CNV.
      </p>
    </section>
  );
}
