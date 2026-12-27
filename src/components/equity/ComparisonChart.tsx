"use client";

import { useId, useMemo } from "react";
import { CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CardNote, ChartFrame, DataTable, EmptyChart, GRID_PROPS, MAIN_COLOR, SourceIssue, TIME_AXIS_PROPS, TooltipBox, Y_AXIS_PROPS } from "@/components/macro/parts";
import { HowItWorks } from "@/components/macro/TrendBlock";
import { canUseLog, logTicks, measuredLevels, rebase, referencePoints } from "@/engine/equity/chartSeries";
import type { EquityCurrency } from "@/engine/equity/periodReturns";
import type { PricePoint } from "@/engine/equity/priceSeries";
import type { ReturnPanel } from "@/engine/portfolio/returnPanel";
import { buildLinearAxis } from "@/lib/axisTicks";
import type { ReferenceOption } from "@/lib/equity/references";
import { useEquityReference } from "@/lib/equity/useCompany";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import { monthTicks } from "./chartAxis";
import type { PriceBasis } from "./useTotalReturn";

/** Un color por lugar: el papel va siempre con el suyo. */
export const REFERENCE_COLORS = ["var(--data-series-2)", "var(--data-series-3)", "var(--data-series-5)"] as const;

const levelText = (value: number) => formatNumberAR(value, 1);

/** El papel y hasta tres referencias, todos en 100 en la primera rueda que tienen en común. */
export function ComparisonChart({
  symbol,
  points,
  panel,
  chosen,
  currency,
  currencyText,
  basis,
  isLog,
  from,
  showTable,
}: {
  symbol: string;
  /** Del papel, en la moneda elegida, con toda su historia. */
  points: readonly PricePoint[];
  panel: ReturnPanel | null;
  /** Hasta tres. */
  chosen: readonly ReferenceOption[];
  currency: EquityCurrency;
  currencyText: string;
  basis: PriceBasis;
  isLog: boolean;
  /** Primera rueda del rango elegido. */
  from: string;
  showTable: boolean;
}) {
  const id = useId();
  const a = useEquityReference(chosen[0]?.keys ?? null);
  const b = useEquityReference(chosen[1]?.keys ?? null);
  const c = useEquityReference(chosen[2]?.keys ?? null);

  const loaded = useMemo(
    () =>
      [a, b, c].slice(0, chosen.length).map(({ data, status }, i) => {
        const values = data && (basis === "total" ? data.total : data.price);
        return {
          option: chosen[i],
          color: REFERENCE_COLORS[i],
          status,
          points: panel && data && values ? measuredLevels(panel, referencePoints(panel, { dates: data.dates, values }, currency), currency) : null,
          hasPrice: data !== null,
          leftOut: basis === "total" ? (data?.leftOut ?? []) : [],
        };
      }),
    [a, b, c, chosen, basis, panel, currency]
  );
  const drawn = useMemo(() => loaded.filter((l) => l.points !== null), [loaded]);
  const { dates, levels: based } = useMemo(() => rebase([panel ? measuredLevels(panel, points, currency) : [], ...drawn.map((d) => d.points!)], from), [panel, points, currency, drawn, from]);

  const isWaiting = loaded.some((l) => l.points === null && l.status === "loading");
  const failed = loaded.filter((l) => l.points === null && l.status !== "loading");
  const issues = failed.map((l) => (l.hasPrice ? `${l.option.label}: faltan sus dividendos. Con "Solo precio" se puede comparar.` : `No llegó la historia de ${l.option.label}.`));
  if (dates.length < 2) {
    return (
      <>
        <EmptyChart text={isWaiting ? "Cargando las referencias…" : "No hay ruedas en común para comparar."} />
        {issues.map((text) => (
          <SourceIssue key={text} text={text} />
        ))}
      </>
    );
  }

  const series = [{ key: "l0", label: symbol, color: MAIN_COLOR }, ...drawn.map((d, i) => ({ key: `l${i + 1}`, label: d.option.label, color: d.color }))];
  const rows = dates.map((date, i) => ({ date, ts: Date.parse(date), ...Object.fromEntries(series.map((s, k) => [s.key, based[k][i]])) }) as { date: string; ts: number } & Record<string, number | string>);
  const all = based.flat();
  const [low, high] = [Math.min(...all), Math.max(...all)];
  const useLog = isLog && canUseLog(all);
  const linear = buildLinearAxis(all, { pad: (high - low) * 0.06 || 1, min: 0, targetCount: 5 });
  const [bottom, top] = [low / 1.04, high * 1.04];
  const marks = useLog ? logTicks(bottom, top) : [];
  const axis = useLog ? { domain: [bottom, top], ticks: marks.length > 0 ? marks : linear.ticks.filter((t) => t >= bottom && t <= top) } : linear;
  const tick = (v: number) => formatNumberAR(v, Number.isInteger(v) ? 0 : 1);
  const change = (k: number) => based[k][dates.length - 1] - 100;
  const title = `Base 100 el ${formatDateAR(dates[0])}, ${currencyText}${basis === "total" ? " y con dividendos" : ", solo el precio"}`;
  const leftOut = drawn.flatMap((d) => (d.leftOut.some((date) => date > dates[0]) ? [d.option.label] : []));

  return (
    <>
      {showTable ? (
        <DataTable
          caption={`${title}: ${series.map((s) => s.label).join(", ")}`}
          minHeight="min-h-80"
          rows={[...rows].reverse()}
          rowKey={(r) => r.date}
          columns={[
            { key: "fecha", header: "Rueda", align: "left", className: "whitespace-nowrap", cell: (r) => formatDateAR(r.date) },
            ...series.map((s) => ({ key: s.key, header: s.label, cell: (r: (typeof rows)[number]) => levelText(r[s.key] as number) })),
          ]}
        />
      ) : (
        <ChartFrame className="min-h-80" label={`${title}. ${series.map((s, k) => `${s.label}: ${formatPct(change(k), 1, true)}`).join(". ")}.`}>
          <div className="flex h-full flex-col">
            <p className="mb-0.5 text-xs text-[var(--ink-secondary)]">{title}</p>
            <div className="min-h-0 flex-1">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart id={id} data={rows} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} accessibilityLayer={false}>
                  <CartesianGrid {...GRID_PROPS} />
                  <XAxis {...TIME_AXIS_PROPS} ticks={monthTicks(dates).map((d) => Date.parse(d))} padding={{ left: 6, right: 8 }} />
                  <YAxis {...Y_AXIS_PROPS} scale={useLog ? "log" : "linear"} domain={axis.domain} ticks={axis.ticks} tickFormatter={tick} allowDataOverflow />
                  <ReferenceLine y={100} stroke="var(--border-strong)" />
                  <Tooltip
                    cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
                    content={({ active, label }) => {
                      const row = active ? rows.find((r) => r.ts === label) : undefined;
                      return row ? <TooltipBox date={row.date} rows={series.map((s) => ({ label: s.label, value: levelText(row[s.key] as number), color: s.color }))} /> : null;
                    }}
                  />
                  {[...series].reverse().map((s) => (
                    <Line
                      key={s.key}
                      dataKey={s.key}
                      stroke={s.color}
                      strokeWidth={s.key === "l0" ? 2 : 1.5}
                      strokeLinejoin="round"
                      dot={false}
                      activeDot={{ r: 3.5, fill: s.color, stroke: "var(--surface-panel)", strokeWidth: 2 }}
                      isAnimationActive={false}
                    />
                  ))}
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>
        </ChartFrame>
      )}
      <ul aria-label="Cambio en el período" className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[0.8125rem] text-[var(--ink-secondary)]">
        {series.map((s, k) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span aria-hidden className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
            {s.label}
            <span className="font-mono tabular-nums text-[var(--ink-primary)]">{formatPct(change(k), 1, true)}</span>
          </li>
        ))}
      </ul>
      {isWaiting && <p className="mt-2 text-[0.8125rem] text-[var(--ink-secondary)]">Cargando las referencias que faltan…</p>}
      {issues.map((text) => (
        <SourceIssue key={text} text={text} />
      ))}
      <HowItWorks>
        Solo las {formatNumberAR(dates.length, 0)} ruedas en que todos tienen precio, hasta el {formatDateAR(dates.at(-1)!)}.
        {chosen.filter((o) => !o.isPeer).map((o) => ` ${o.label}: ${o.detail}.`).join("")}
      </HowItWorks>
      {leftOut.length > 0 && <CardNote>Hay pagos sin confirmar que no están sumados en {leftOut.join(", ")}.</CardNote>}
    </>
  );
}
