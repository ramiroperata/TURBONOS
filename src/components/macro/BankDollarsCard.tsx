"use client";

import { DataTable, EmptyChart, Insight, MacroCard, SignedNumber, Sparkline } from "@/components/macro/parts";
import { convertToUsd } from "@/engine/macro/liquidity";
import { changeOverSessions, lastOnOrBefore, oneYearBefore } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { formatNumberAR } from "@/lib/format";
import { formatDayMonth, NBSP } from "@/lib/macro/formatMacro";
import type { MacroPoint } from "@/types/macro";

const SESSIONS = 20;

const perHundred = (part: number, whole: number) => `US$${NBSP}${formatNumberAR((part / whole) * 100, 0)}`;

export function BankDollarsCard({
  series,
  issue,
  className,
}: {
  series: MacroSeriesPoints;
  issue: string | null;
  className?: string;
}) {
  const treasury = convertToUsd(series["tesoro-dolares"], series["dolar-oficial"]);
  const rows = [
    { key: "depositos", label: "Depósitos de personas y empresas", points: series["depositos-dolares"] },
    { key: "prestamos", label: "Préstamos a personas y empresas", points: series["prestamos-dolares"] },
    { key: "encajes", label: "Guardados por los bancos en el BCRA", points: series["encajes-dolares"] },
    { key: "tesoro", label: "Del Tesoro en el BCRA", points: treasury },
  ].flatMap((row) => {
    const last = row.points.at(-1);
    if (!last) return [];
    const yearAgo = lastOnOrBefore(row.points, oneYearBefore(last[0]));
    return [
      {
        ...row,
        last,
        recent: changeOverSessions(row.points, SESSIONS)?.change ?? null,
        year: yearAgo ? last[1] - yearAgo[1] : null,
        spark: row.points.filter(([date]) => date >= oneYearBefore(last[0])) as MacroPoint[],
      },
    ];
  });
  const [deposits, loans, held] = ["depositos", "prestamos", "encajes"].map((key) => rows.find((r) => r.key === key)?.last[1]);

  return (
    <MacroCard
      id="macro-dolares"
      title="Dólares en los bancos y en el Tesoro"
      note="Millones de dólares. BCRA, series 108, 125, 1243 y 1266. Los del Tesoro se publican en pesos: van al A3500 del mismo día."
      issue={issue}
      className={className}
    >
      {rows.length === 0 ? (
        <EmptyChart text="Faltan datos del BCRA para esta tabla." />
      ) : (
        <DataTable
          caption="Depósitos, préstamos y encajes en dólares, en millones"
          rows={rows}
          rowKey={(r) => r.key}
          columns={[
            {
              key: "serie",
              header: "Serie",
              align: "left",
              cell: (r) => (
                <>
                  {r.label}
                  <Sparkline points={r.spark} className="mt-1.5 h-7 max-w-40" />
                </>
              ),
            },
            {
              key: "valor",
              header: "US$ M",
              cell: (r) => (
                <>
                  {formatNumberAR(r.last[1], 0)}
                  <span className="block font-sans text-xs text-[var(--ink-secondary)]">{formatDayMonth(r.last[0])}</span>
                </>
              ),
            },
            { key: "mes", header: `${SESSIONS} ruedas`, cell: (r) => (r.recent === null ? "—" : <SignedNumber value={r.recent} />) },
            { key: "anio", header: "12 meses", cell: (r) => (r.year === null ? "—" : <SignedNumber value={r.year} />) },
          ]}
        />
      )}
      {deposits && loans && held ? (
        <div className="mt-auto pt-3">
          <Insight>
            De cada {perHundred(1, 1)} depositados, los bancos tienen{" "}
            <strong className="font-semibold text-[var(--ink-primary)]">{perHundred(loans, deposits)} prestados</strong> y{" "}
            {perHundred(held, deposits)} guardados en el BCRA.
          </Insight>
        </div>
      ) : null}
    </MacroCard>
  );
}
