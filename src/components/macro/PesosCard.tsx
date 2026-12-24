"use client";

import { useState } from "react";
import { Bar, CartesianGrid, Cell, ComposedChart, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ChartFrame,
  DataTable,
  EmptyChart,
  Figures,
  GRID_PROPS,
  Insight,
  Legend,
  MacroCard,
  MAIN_COLOR,
  monthTicksOf,
  REFERENCE_COLOR,
  Segmented,
  SESSION_AXIS_PROPS,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
} from "@/components/macro/parts";
import { buildPesosRows, rateStressByLiquidity, type PesosRow } from "@/engine/macro/chartRows";
import { COMFORTABLE_PCT_OF_BASE, PACE_SESSIONS, readPesoLiquidity } from "@/engine/macro/liquidity";
import { caucionLabel, type CaucionQuote } from "@/engine/macro/caucionQuote";
import { changeOverSessions, oneYearBefore } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildBarAxis, buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroChange, formatMacroValue, NBSP } from "@/lib/macro/formatMacro";

const RANGES = { "3 meses": 62, "12 meses": 246 } as const;
type Range = keyof typeof RANGES;

const bill = (value: number | null) => (value === null ? "—" : `$${NBSP}${formatNumberAR(value, 2)}${NBSP}bill.`);
const tna = (value: number | null) => (value === null ? "—" : `${formatNumberAR(value, 2)}%`);

export function PesosCard({
  series,
  caucion,
  issue,
  className,
}: {
  series: MacroSeriesPoints;
  /** Caución a 1 día. null si no hay dato de mercado. */
  /** null si no hay dato de mercado. */
  caucion: CaucionQuote | null;
  issue: string | null;
  className?: string;
}) {
  const [range, setRange] = useState<Range>("3 meses");
  const [showTable, setShowTable] = useState(false);
  const title = "Pesos: cuántos sobran y a qué tasa";
  const rows = buildPesosRows(series, RANGES[range]);
  const lastRepo = series["repo-saldo"].at(-1);
  if (rows.length < 2 || !lastRepo) {
    return (
      <MacroCard id="macro-pesos" title={title} note="BCRA, series 44, 146 y 198." issue={issue} className={className}>
        <EmptyChart text="Faltan datos del BCRA para mostrar los pesos de los bancos." />
      </MacroCard>
    );
  }

  const until = rows[rows.length - 1].date;
  const liquidity = readPesoLiquidity(series["repo-saldo"], series["base-monetaria"]);
  const baibar = series.baibar.at(-1);
  const tamar = series.tamar.at(-1);
  const stress = rateStressByLiquidity(series, oneYearBefore(until));
  return (
    <MacroCard
      id="macro-pesos"
      title={title}
      note={`Lo que los bancos dejan en el BCRA a 1 día (REPO) y las tasas cortas, hasta el ${formatDayMonth(until)}. BCRA, series 44, 146 y 198.`}
      issue={issue}
      className={className}
      controls={
        <Segmented
          label="Período de pesos y tasas"
          value={range}
          onChange={setRange}
          options={[
            { value: "3 meses", label: "3 meses" },
            { value: "12 meses", label: "12 meses" },
          ]}
        />
      }
    >
      <Figures
        items={[
          {
            label: "Saldo en el BCRA",
            value: formatMacroValue(lastRepo[1], "ARS_M", { short: true }),
            hint: liquidity?.pctOfBase != null ? `${formatNumberAR(liquidity.pctOfBase, 1)}% de la base monetaria` : undefined,
          },
          ...(baibar ? [{ label: "BAIBAR", value: tna(baibar[1]), hint: `Al ${formatDayMonth(baibar[0])}` }] : []),
          ...(tamar ? [{ label: "TAMAR", value: tna(tamar[1]), hint: `Al ${formatDayMonth(tamar[0])}` }] : []),
          ...(caucion ? [{ label: caucionLabel(caucion.days), value: tna(caucion.tna), hint: caucion.when }] : []),
        ]}
      />
      {showTable ? (
        <DataTable
          caption="Saldo de REPO y tasas cortas por rueda"
          minHeight="min-h-96"
          rows={[...rows].reverse()}
          rowKey={(r) => r.date}
          columns={[
            { key: "fecha", header: "Rueda", align: "left", cell: (r) => formatDateAR(r.date) },
            { key: "repo", header: "Saldo, billones", cell: (r) => formatNumberAR(r.repo, 2) },
            { key: "baibar", header: "BAIBAR", cell: (r) => tna(r.baibar) },
            { key: "tamar", header: "TAMAR", cell: (r) => tna(r.tamar) },
          ]}
        />
      ) : (
        <PesosCharts rows={rows} dense={range === "12 meses"} />
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />

      {stress.ample.total > 0 && stress.tight.total > 0 && (
        <div className="mt-3">
          <Insight>
            En 12 meses, con un saldo de {COMFORTABLE_PCT_OF_BASE}% de la base o más, la tasa entre bancos superó a la TAMAR en{" "}
            {stress.ample.tense} de {stress.ample.total} ruedas. Con menos,{" "}
            <strong className="font-semibold text-[var(--ink-primary)]">
              en {stress.tight.tense} de {stress.tight.total}
            </strong>
            .
          </Insight>
        </div>
      )}
    </MacroCard>
  );
}

/** Lo que mueve la cantidad de pesos: la base, la plata del Tesoro en el BCRA y la tasa entre bancos a un día. */
export function PesosFactsCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const rows = [
    { key: "base", label: "Base monetaria", points: series["base-monetaria"], unit: "ARS_M" as const },
    { key: "tesoro", label: "Depósitos del Tesoro en el BCRA", points: series["tesoro-pesos"], unit: "ARS_M" as const },
    { key: "rix", label: "REPO a 1 día entre bancos (RIX)", points: series["repo-terceros"], unit: "TNA_PCT" as const },
  ].flatMap((row) => {
    const last = row.points.at(-1);
    return last ? [{ ...row, last, recent: changeOverSessions(row.points, PACE_SESSIONS) }] : [];
  });
  return (
    <MacroCard id="macro-pesos-base" title="Base monetaria y pesos del Tesoro" note="BCRA, último dato publicado." issue={issue} className={className}>
      {rows.length === 0 ? (
        <EmptyChart text="Faltan datos del BCRA para esta tabla." />
      ) : (
        <DataTable
          caption="Base monetaria, depósitos del Tesoro en pesos y tasa RIX"
          rows={rows}
          rowKey={(r) => r.key}
          columns={[
            { key: "serie", header: "Serie", align: "left", cell: (r) => r.label },
            {
              key: "valor",
              header: "Último",
              className: "whitespace-nowrap",
              cell: (r) => (
                <>
                  {formatMacroValue(r.last[1], r.unit, { short: true })}
                  <span className="block font-sans text-xs text-[var(--ink-secondary)]">{formatDayMonth(r.last[0])}</span>
                </>
              ),
            },
            {
              key: "mes",
              header: `${PACE_SESSIONS} ruedas`,
              className: "whitespace-nowrap",
              cell: (r) => (r.recent ? formatMacroChange(r.recent.from[1], r.recent.to[1], r.unit) : "—"),
            },
          ]}
        />
      )}
    </MacroCard>
  );
}

/** Dos gráficos con las mismas ruedas en el eje: el saldo arriba y las tasas abajo, cada uno con su escala. */
function PesosCharts({ rows, dense }: { rows: PesosRow[]; dense: boolean }) {
  const ticks = monthTicksOf(rows);
  const balanceAxis = buildBarAxis(rows.map((r) => r.repo), 5);
  const rateAxis = buildLinearAxis(rows.flatMap((r) => [r.baibar, r.tamar]).filter((v): v is number => v !== null), { pad: 0.5, min: 0, targetCount: 5 });
  const last = rows[rows.length - 1];
  const barColor = (r: PesosRow) => (r.repo !== null && r.repo < 0 ? "var(--signal-neg)" : MAIN_COLOR);
  return (
    <>
      <p className="mb-1 text-[0.8125rem] font-medium text-[var(--ink-primary)]">Saldo en el BCRA, en billones de pesos</p>
      <ChartFrame
        className="min-h-44"
        label={`Pesos que los bancos dejan en el BCRA por rueda, desde el ${formatDateAR(rows[0].date)}. El ${formatDateAR(last.date)}: ${bill(last.repo)}.`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} syncId="macro-pesos" margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap={dense ? 0 : "20%"} accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} ticks={ticks} />
            <YAxis {...Y_AXIS_PROPS} domain={balanceAxis.domain} ticks={balanceAxis.ticks} tickFormatter={(v: number) => formatNumberAR(v, balanceAxis.decimals)} />
            <ReferenceLine y={0} stroke="var(--border-strong)" />
            <Tooltip
              cursor={{ fill: "var(--surface-subtle)" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as PesosRow | undefined) : undefined;
                return row ? <TooltipBox date={row.date} rows={[{ label: "Saldo", value: bill(row.repo), color: barColor(row) }]} /> : null;
              }}
            />
            <Bar dataKey="repo" isAnimationActive={false}>
              {rows.map((r) => (
                <Cell key={r.date} fill={barColor(r)} />
              ))}
            </Bar>
          </ComposedChart>
        </ResponsiveContainer>
      </ChartFrame>

      <p className="mb-1 mt-4 text-[0.8125rem] font-medium text-[var(--ink-primary)]">Tasas en pesos, TNA %</p>
      <Legend
        items={[
          ...(rows.some((r) => r.baibar !== null) ? [{ label: "BAIBAR, entre bancos hasta 15 días", color: MAIN_COLOR, mark: "line" as const }] : []),
          ...(rows.some((r) => r.tamar !== null) ? [{ label: "TAMAR, plazo fijo mayorista a 30 días", color: REFERENCE_COLOR, mark: "line" as const }] : []),
        ]}
      />
      <ChartFrame
        className="min-h-44"
        label={`BAIBAR y TAMAR por rueda, desde el ${formatDateAR(rows[0].date)}. El ${formatDateAR(last.date)}: BAIBAR ${tna(last.baibar)}, TAMAR ${tna(last.tamar)}.`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} syncId="macro-pesos" margin={{ top: 4, right: 4, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} ticks={ticks} padding={{ left: 4, right: 4 }} />
            <YAxis {...Y_AXIS_PROPS} domain={rateAxis.domain} ticks={rateAxis.ticks} tickFormatter={(v: number) => formatNumberAR(v, rateAxis.decimals)} />
            <Tooltip
              cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as PesosRow | undefined) : undefined;
                return row ? (
                  <TooltipBox
                    date={row.date}
                    rows={[
                      { label: "BAIBAR", value: tna(row.baibar), color: MAIN_COLOR },
                      { label: "TAMAR", value: tna(row.tamar), color: REFERENCE_COLOR },
                    ]}
                  />
                ) : null;
              }}
            />
            <Line dataKey="tamar" stroke={REFERENCE_COLOR} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
            <Line dataKey="baibar" stroke={MAIN_COLOR} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}
