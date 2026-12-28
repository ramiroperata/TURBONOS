"use client";

import { useMemo } from "react";
import { count, DASH, pct } from "@/components/futures/futuresParts";
import { CardNote, DataTable, MacroCard, MAIN_COLOR, REFERENCE_COLOR } from "@/components/macro/parts";
import { HowItWorks, plainTick, TrendBlock } from "@/components/macro/TrendBlock";
import type { FuturesCurve } from "@/engine/futures/curve";
import { comparePrices, type PriceReferenceRow } from "@/engine/futures/priceReference";
import { buildFuturesBand } from "@/engine/macro/bandProjection";
import { boardPoints, describeSourceIssue } from "@/engine/macro/boardStatus";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { describeAssumptions } from "@/lib/macro/bandAssumptions";
import { useMacroBoard } from "@/lib/macro/useMacroBoard";
import type { RemDefaults } from "@/types/turbonos";

const estimate = (value: number, estimated: boolean) => `${estimated ? "≈" : ""}${count(value)}`;

/** Los contratos en pesos, contra el dólar que espera el REM y la banda del día en que vencen. */
export function PriceSection({
  curve,
  spot,
  rem,
  marketInflation,
  note,
  issue,
}: {
  curve: FuturesCurve;
  /** A3500 de la rueda de los futuros. */
  spot: { value: number; date: string };
  rem: RemDefaults;
  /** Inflación que descuentan los bonos. null si no hay con qué despejarla. */
  marketInflation: ReadonlyArray<{ month: string; inflationMonthlyPct: number }> | null;
  note: string;
  issue: string | null;
}) {
  const { board, error } = useMacroBoard();
  const band = useMemo(() => {
    if (!board) return null;
    const series = boardPoints(board);
    return buildFuturesBand({
      floor: series["banda-piso"],
      ceiling: series["banda-techo"],
      published: series["inflacion-mensual"],
      market: marketInflation,
      rem: rem.monthly,
      futures: curve.points.map((p) => ({ symbol: p.symbol, maturityDate: p.maturityDate, settlement: p.midPrice })),
    });
  }, [board, curve, marketInflation, rem.monthly]);
  const rows = useMemo(
    () => comparePrices({ points: curve.points, spot: [spot.date, spot.value], remPath: rem.monthly, remSurveyDate: rem.remSurveyDate, bandRows: band?.rows ?? [] }),
    [curve, spot.date, spot.value, rem, band]
  );

  const hasRem = rows.some((r) => r.rem);
  const withoutRem = rows.filter((r) => !r.rem).map((r) => r.point.label);
  const hasBand = rows.some((r) => r.band);
  const firstEstimated = rows.find((r) => r.band?.projected)?.point.label;
  const ceilingLabel = firstEstimated ? `Techo, estimado desde ${firstEstimated}` : "Techo de la banda";
  const isBandPending = !board && !error;
  const bandIssue = board && describeSourceIssue(board, ["banda-techo", "banda-piso", "inflacion-mensual"]);
  const assumptionText = band && describeAssumptions(band.assumptions);
  const last = rows[rows.length - 1];
  const sources = `${note} ${rem.referenceLabel}. Banda: BCRA${band ? `, publicada hasta el ${formatDateAR(band.band.lastPublished)}` : ""}.`;
  const shownIssue = [issue, bandIssue].filter(Boolean).join(" ") || null;
  const missing = (
    <>
      {!hasBand && !isBandPending && <CardNote>Sin dato de la banda: no se pudieron traer las series del BCRA.</CardNote>}
      {withoutRem.length > 0 && <CardNote>Sin dólar del REM en {withoutRem.join(", ")}: la encuesta no llega hasta ahí.</CardNote>}
    </>
  );

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <MacroCard id="futuros-precio" title="Precio por vencimiento" note={`En pesos por dólar. ${sources}`} issue={shownIssue}>
        <TrendBlock
          rows={rows.map(({ point, rem, band }) => ({
            date: point.maturityDate,
            values: { futuro: point.midPrice, rem: rem?.price ?? null, techo: band?.ceiling ?? null, piso: band?.floor ?? null },
          }))}
          series={[
            { key: "futuro", label: "Futuros", color: MAIN_COLOR },
            ...(hasRem ? [{ key: "rem", label: "A3500 según el REM", color: "var(--ink-secondary)", mark: "dashed" as const }] : []),
            ...(hasBand ? [{ key: "techo", label: ceilingLabel, color: REFERENCE_COLOR }, { key: "piso", label: "Piso de la banda" }] : []),
          ]}
          frequency="M"
          upcoming
          caption="Futuros de dólar, dólar del REM y banda cambiaria por vencimiento, en pesos por dólar"
          summary={`Precio de los futuros por vencimiento contra el dólar del REM y el techo de la banda. ${last.point.label}: ${formatNumberAR(last.point.midPrice, 2)}.`}
          format={(v) => formatNumberAR(v, 1)}
          tick={plainTick}
          pad={30}
        />
        {missing}
      </MacroCard>
      <MacroCard id="futuros-referencias" title="Contra el REM y la banda" note={sources} issue={shownIssue}>
        <DataTable<PriceReferenceRow>
          caption="Cada contrato contra el dólar del REM y el techo de la banda"
          rows={rows}
          rowKey={(r) => r.point.symbol}
          columns={[
            { key: "contrato", header: "Contrato", align: "left", className: "whitespace-nowrap", cell: (r) => r.point.label },
            { key: "futuro", header: "Futuro", cell: (r) => count(r.point.midPrice) },
            { key: "rem", header: "REM", cell: (r) => (r.rem ? estimate(r.rem.price, r.rem.estimated) : DASH) },
            { key: "sobreRem", header: "Sobre REM", cell: (r) => (r.overRemPct === null ? DASH : `${r.overRemPct > 0 ? "+" : ""}${pct(r.overRemPct, 1)}`) },
            { key: "techo", header: "Techo", className: "hidden sm:table-cell", cell: (r) => (r.band ? estimate(r.band.ceiling, r.band.projected) : DASH) },
            { key: "margen", header: "Al techo", cell: (r) => (r.band ? pct(r.band.roomPct, 1) : DASH) },
          ]}
        />
        {missing}
        <HowItWorks>
          <p>
            El dólar del REM es el A3500 del {formatDateAR(spot.date)} subido al ritmo mensual que espera la encuesta, hasta el vencimiento. El REM releva el
            promedio de cada mes, no el último día: por eso se usa el ritmo y no el nivel. ≈ son meses que la encuesta no releva uno por uno y se completan
            con su pronóstico a 12 meses.
          </p>
          <p>&ldquo;Sobre REM&rdquo; es cuánto está el futuro por encima del dólar del REM. Junta lo que el mercado espera distinto y lo que cobra por el riesgo: no se pueden separar.</p>
          {band && (
            <p>
              &ldquo;Al techo&rdquo; es cuánto falta desde el futuro hasta el techo de la banda ese día.
              {assumptionText && ` ≈ es una estimación: después del ${formatDateAR(band.band.lastPublished)} el techo sube con ${assumptionText}.`}
              {band.alternative &&
                ` Con la del REM, el techo de ${last.point.label} sería ${count(band.alternative.ceiling)} y faltaría ${pct(band.alternative.roomPct, 1)}.`}
            </p>
          )}
        </HowItWorks>
      </MacroCard>
    </div>
  );
}
