"use client";

import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  BACKTEST_GRID_WINDOWS,
  BACKTEST_GRID_Z,
  BACKTEST_MAX_HOLD,
  ROTATION_LATE_SESSIONS,
  rotationNetEdgePct,
  summarizeBacktest,
  type BacktestSummary,
  type BacktestVerdict,
  type RotationBacktest,
  type RotationPeriod,
  type SignalEvidence,
} from "@/engine/signalBacktestEngine";
import { formatNumberAR, formatShortDateAR } from "@/lib/format";
import type { MarketQuote } from "@/types/turbonos";

export const VERDICT_STYLE: Record<BacktestVerdict, { label: string; color: string; background: string }> = {
  proven: { label: "Rinde", color: "var(--signal-pos)", background: "var(--signal-pos-soft)" },
  faded: { label: "Dejó de rendir", color: "var(--signal-warn)", background: "var(--signal-warn-soft)" },
  chance: { label: "Puede ser azar", color: "var(--signal-warn)", background: "var(--signal-warn-soft)" },
  costs: { label: "No cubre costos", color: "var(--signal-neg)", background: "var(--signal-neg-soft)" },
  few: { label: "Pocas pruebas", color: "var(--ink-secondary)", background: "var(--surface-subtle)" },
  nodata: { label: "Sin historia", color: "var(--ink-secondary)", background: "var(--surface-subtle)" },
};

const signed = (v: number | null, decimals = 2, unit = "%") =>
  v === null || !Number.isFinite(v)
    ? "—"
    : Math.abs(v) < 0.5 / 10 ** decimals
      ? `${formatNumberAR(0, decimals)}${unit}` // evita "−0,0%"
      : `${v > 0 ? "+" : ""}${formatNumberAR(v, decimals)}${unit}`;
const tone = (v: number | null) =>
  v === null || Math.abs(v) < 0.005 ? "var(--ink-secondary)" : v > 0 ? "var(--signal-pos)" : "var(--signal-neg)";

/** Media diferencia entre puntas de hoy, en pb, de la especie D de cada bono. Sin dos puntas no figura. */
export function halfSpreadsFromQuotes(tickers: string[], quotes: Record<string, MarketQuote>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const tk of tickers) {
    const { bid, ask } = quotes[`${tk}D`] ?? {};
    if (bid && ask && bid > 0 && ask > bid) out[tk] = ((ask - bid) / (ask + bid)) * 10_000;
  }
  return out;
}

export function summarizeEvidence(
  evidence: SignalEvidence | undefined,
  oneWayBps: number,
  halfSpreads: Record<string, number>,
): BacktestSummary {
  return summarizeBacktest(evidence?.zScore, oneWayBps, halfSpreads, evidence?.significant ?? false);
}

function explain(s: BacktestSummary): string {
  const recent = `En los últimos dos años promedió ${signed(s.recent.avgNetPct)} en ${s.recent.trades} operaciones`;
  switch (s.verdict) {
    case "proven":
      return `Ganó después de costos, más que entrando al azar, y sigue ganando. ${recent}.`;
    case "faded":
      return `Ganó en el total, pero ya no: la ventaja quedó en los primeros años. ${recent}.`;
    case "chance":
      return `Ganó en promedio, pero no se distingue de entrar en fechas al azar. ${recent}.`;
    case "costs":
      return `Seguir esta señal perdió plata una vez pagados los costos. ${recent}.`;
    case "few":
      return "Hay muy pocas operaciones, en total o en los últimos dos años, para sacar una conclusión.";
    default:
      return "No hay historia suficiente para probar esta señal.";
  }
}

function Stat({ label, value, color, title }: { label: string; value: string; color?: string; title?: string }) {
  return (
    <div className="rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5" title={title}>
      <div className="text-[0.625rem] text-[var(--ink-secondary)]">{label}</div>
      <div className="font-mono text-sm font-semibold tabular-nums" style={{ color: color ?? "var(--ink-primary)" }}>
        {value}
      </div>
    </div>
  );
}

/** Ventaja anual de la regla fija sobre la mejor tenencia quieta: total, reciente y ejecutada tarde. */
export function RotationEvidenceTable({
  rows,
  oneWayBps,
  quotes,
}: {
  rows: Array<{ ny: string; arg: string; rotation: RotationBacktest }>;
  oneWayBps: number;
  quotes: Record<string, MarketQuote>;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[0.6875rem]">
        <thead>
          <tr className="text-[0.625rem] text-[var(--ink-secondary)]">
            <th className="py-1 pr-2 text-left font-medium">Par</th>
            <th className="px-1.5 py-1 text-right font-medium">5 años</th>
            <th className="px-1.5 py-1 text-right font-medium">Últimos 2</th>
            <th
              className="px-1.5 py-1 text-right font-medium"
              title={`Últimos dos años, operando ${ROTATION_LATE_SESSIONS} ruedas después de la señal en lugar de la siguiente`}
            >
              2, con demora
            </th>
            <th className="py-1 pl-1.5 text-right font-medium" title="Rotaciones en cinco años y en los últimos dos">
              Cambios
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
          {rows.map(({ ny, arg, rotation }) => {
            const half = halfSpreadsFromQuotes([ny, arg], quotes);
            const edge = (p: RotationPeriod | null) =>
              p ? rotationNetEdgePct(p, oneWayBps, [half[ny] ?? 0, half[arg] ?? 0]) : null;
            const cells = [edge(rotation.full), edge(rotation.recent), edge(rotation.late.recent)];
            return (
              <tr key={ny}>
                <td className="py-1 pr-2 font-sans font-semibold text-[var(--ink-primary)]">
                  {ny}/{arg}
                </td>
                {cells.map((v, i) => (
                  <td key={i} className="whitespace-nowrap px-1.5 py-1 text-right" style={{ color: tone(v) }}>
                    {signed(v, 1, " pp")}
                  </td>
                ))}
                <td className="py-1 pl-1.5 text-right text-[var(--ink-secondary)]">
                  {rotation.full.switches} / {rotation.recent?.switches ?? "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Evidencia de la regla fija para la tarjeta de legislación del semáforo. Si falla la carga, lo dice. */
export function LegislationRuleEvidence({
  oneWayBps,
  quotes,
}: {
  oneWayBps: number;
  quotes: Record<string, MarketQuote>;
}) {
  /** null: todavía carga. Vacío: no llegó la prueba. */
  const [rotation, setRotation] = useState<Record<string, RotationBacktest> | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    fetch("/api/relative-value?view=rotation", { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { rotation?: Record<string, RotationBacktest> } | null) => setRotation(json?.rotation ?? {}))
      .catch(() => {
        if (!ctrl.signal.aborted) setRotation({});
      });
    return () => ctrl.abort();
  }, []);
  const rows = Object.entries(rotation ?? {}).map(([id, r]) => {
    const [, ny, arg] = id.split("-");
    return { ny, arg, rotation: r };
  });
  if (rotation === null) return null;
  if (rows.length === 0) {
    return (
      <p id="legislation-rule-evidence" className="mt-2 text-[0.6875rem] text-[var(--ink-secondary)]">
        No se pudo cargar la prueba histórica de esta regla.
      </p>
    );
  }
  return (
    <div id="legislation-rule-evidence" className="mt-2 rounded-lg bg-[var(--surface-subtle)] px-2.5 py-2">
      <p className="text-[0.6875rem] text-[var(--ink-secondary)]">
        <strong className="font-semibold text-[var(--ink-primary)]">¿Funcionó esta regla?</strong> Ventaja anual sobre
        quedarse quieto en el mejor de los dos bonos, después de tus costos.
      </p>
      <RotationEvidenceTable rows={rows} oneWayBps={oneWayBps} quotes={quotes} />
      <p className="mt-1 text-[0.625rem] text-[var(--ink-secondary)]">
        Si con demora la ventaja se va, dependía de operar justo al día siguiente. Son pocos cambios: tomalo como
        indicio.
      </p>
    </div>
  );
}

export function SignalEvidenceCard({
  label,
  legs,
  evidence,
  oneWayBps,
  quotes,
  windowDays,
}: {
  label: string;
  legs: string[];
  evidence: SignalEvidence;
  oneWayBps: number;
  quotes: Record<string, MarketQuote>;
  windowDays: number;
}) {
  const half = useMemo(() => halfSpreadsFromQuotes(legs, quotes), [legs, quotes]);
  const s = useMemo(() => summarizeEvidence(evidence, oneWayBps, half), [evidence, oneWayBps, half]);
  const bt = evidence.zScore;
  const badge = VERDICT_STYLE[s.verdict];

  const curve = useMemo(
    () => [
      { t: Date.parse(bt.from), total: 0, net: null as number | null },
      ...bt.trades.map((t, i) => ({
        t: Date.parse(t.exitDate),
        total: s.nets.slice(0, i + 1).reduce((a, x) => a + x, 0),
        net: s.nets[i],
      })),
    ],
    [bt, s.nets],
  );
  const recentFrom = Date.parse(`${Number(bt.to.slice(0, 4)) - 2}${bt.to.slice(4)}`);
  const halfAvg = legs.reduce((a, tk) => a + (half[tk] ?? 0), 0) / legs.length;
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  const position = (w: Record<string, number>) =>
    Object.entries(w)
      .sort((a, b) => b[1] - a[1])
      .map(([tk, x]) => `${x > 0 ? "+" : "−"}${tk}${bt.isSwitch ? "" : ` ${formatNumberAR(Math.abs(x) * 100, 0)}`}`)
      .join(" ");

  const rotationBlock = evidence.rotation && (
    <div className="sm:col-span-2">
      <div className="text-[0.6875rem] text-[var(--ink-secondary)]">
        La otra regla, la del semáforo (≥ 150 pb a Ley ARG, ≤ 50 pb a Ley NY): ventaja anual neta sobre quedarse quieto
        en el mejor de los dos
      </div>
      <RotationEvidenceTable
        rows={[{ ny: legs[0], arg: legs[1], rotation: evidence.rotation }]}
        oneWayBps={oneWayBps}
        quotes={quotes}
      />
    </div>
  );

  return (
    <div
      id="rv-evidence"
      className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-xs font-semibold text-[var(--ink-primary)]">{label}: ¿seguir la señal ganó plata?</h4>
        <span
          className="rounded px-1.5 py-0.5 text-[0.625rem] font-semibold"
          style={{ backgroundColor: badge.background, color: badge.color }}
        >
          {badge.label}
        </span>
      </div>
      <p className="mt-1 text-[0.6875rem] text-[var(--ink-secondary)]">{explain(s)}</p>

      {s.trades > 0 && (
        <div className="mt-2 grid grid-cols-1 gap-x-6 gap-y-3 xl:grid-cols-2">
          <div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              <Stat
                label={`Neto por operación (${s.trades})`}
                value={signed(s.avgNetPct)}
                color={tone(s.avgNetPct)}
                title="Promedio en % de lo comprado, después de comisiones y puntas"
              />
              <Stat
                label={`Últimos 2 años (${s.recent.trades})`}
                value={signed(s.recent.avgNetPct)}
                color={tone(s.recent.avgNetPct)}
              />
              <Stat
                label="Ganadoras"
                value={s.winRatePct === null ? "—" : `${formatNumberAR(s.winRatePct, 0)}%`}
                title={`Peor operación: ${signed(s.worstNetPct)}`}
              />
              <Stat
                label="Chance de que sea azar"
                value={bt.pValue === null ? "—" : bt.pValue < 0.01 ? "< 1%" : `${formatNumberAR(bt.pValue * 100, 0)}%`}
                title="Cuántas de 1.000 pruebas con fechas de entrada sorteadas rindieron igual o más que la señal"
              />
            </div>

            <div className="mt-3 text-[0.6875rem] text-[var(--ink-secondary)]">
              Ganancia neta acumulada, sumando operaciones (% de lo comprado en cada una)
            </div>
            <div className="h-[10.625rem] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={curve} margin={{ top: 8, right: 12, bottom: 0, left: -7 }}>
                  <CartesianGrid stroke="var(--border-hairline)" vertical={false} />
                  <XAxis
                    dataKey="t"
                    type="number"
                    scale="time"
                    domain={["dataMin", "dataMax"]}
                    tick={{ fill: "var(--ink-rail-muted)", fontSize: "0.625rem" }}
                    stroke="var(--border-strong)"
                    tickFormatter={(t: number) => iso(t).slice(0, 4)}
                    ticks={[2022, 2023, 2024, 2025, 2026, 2027]
                      .map((y) => Date.parse(`${y}-01-01`))
                      .filter((t) => t >= curve[0].t && t <= curve[curve.length - 1].t)}
                  />
                  <YAxis
                    tick={{ fill: "var(--ink-rail-muted)", fontSize: "0.625rem" }}
                    stroke="var(--border-strong)"
                    tickFormatter={(v: number) => `${formatNumberAR(v, 0)}%`}
                  />
                  <ReferenceLine y={0} stroke="var(--border-strong)" />
                  <ReferenceLine
                    x={recentFrom}
                    stroke="var(--ink-secondary)"
                    strokeDasharray="3 3"
                    label={{
                      value: "últimos 2 años",
                      position: "insideTopLeft",
                      fontSize: "0.625rem",
                      fill: "var(--ink-secondary)",
                    }}
                  />
                  <Tooltip
                    contentStyle={{
                      background: "var(--surface-elevated)",
                      border: "1px solid var(--border-hairline)",
                      borderRadius: 8,
                      fontSize: "0.75rem",
                    }}
                    labelFormatter={(t) => `Cierre ${formatShortDateAR(iso(Number(t)))} ${iso(Number(t)).slice(0, 4)}`}
                    formatter={(v, _name, item) => [
                      `${signed(Number(v))} (esta operación: ${signed((item?.payload as { net: number | null }).net)})`,
                      "Acumulado",
                    ]}
                  />
                  <Line
                    type="stepAfter"
                    dataKey="total"
                    stroke="var(--brand-accent)"
                    strokeWidth={2}
                    dot={false}
                    activeDot={{ r: 4 }}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="grid grid-cols-1 content-start gap-x-5 gap-y-3 sm:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
            <div>
              <div className="text-[0.6875rem] text-[var(--ink-secondary)]">
                Neto por operación con otras reglas: {s.gridWins} de {s.gridCells} ganan
              </div>
              <table className="mt-1 w-full text-[0.6875rem]">
                <thead>
                  <tr className="text-[0.625rem] text-[var(--ink-secondary)]">
                    <th className="py-1 text-left font-medium">Ventana</th>
                    {BACKTEST_GRID_Z.map((z) => (
                      <th key={z} className="py-1 text-right font-medium">
                        ±{formatNumberAR(z, 1)}σ
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                  {BACKTEST_GRID_WINDOWS.map((w) => (
                    <tr key={w}>
                      <td className="py-1 text-[var(--ink-secondary)]">{w}d</td>
                      {BACKTEST_GRID_Z.map((z) => {
                        const c = bt.grid.find((g) => g.windowDays === w && g.entryZ === z);
                        const net =
                          c && c.avgGrossPct !== null && c.avgTurnover !== null
                            ? c.avgGrossPct - (2 * c.avgTurnover * (oneWayBps + halfAvg)) / 100
                            : null;
                        return (
                          <td
                            key={z}
                            className="py-1 text-right"
                            style={{ color: tone(net) }}
                            title={`${c?.trades ?? 0} operaciones`}
                          >
                            {signed(net, 1)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <div className="text-[0.6875rem] text-[var(--ink-secondary)]">Últimas operaciones</div>
              <table className="mt-1 w-full text-[0.6875rem]">
                <thead>
                  <tr className="text-[0.625rem] text-[var(--ink-secondary)]">
                    <th className="py-1 text-left font-medium">Entrada → salida</th>
                    <th className="px-2 py-1 text-left font-medium">Posición</th>
                    <th className="py-1 text-right font-medium">Neto</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                  {bt.openTrade && (
                    <tr>
                      <td className="py-1 text-[var(--ink-secondary)]">
                        {formatShortDateAR(bt.openTrade.entryDate)} → abierta
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-[var(--ink-primary)]">{position(bt.openTrade.weights)}</td>
                      <td className="py-1 text-right text-[var(--ink-secondary)]">—</td>
                    </tr>
                  )}
                  {bt.trades
                    .map((t, i) => ({ t, net: s.nets[i] }))
                    .slice(bt.openTrade ? -3 : -4)
                    .reverse()
                    .map(({ t, net }) => (
                      <tr key={t.entryDate}>
                        <td className="whitespace-nowrap py-1 text-[var(--ink-secondary)]">
                          {formatShortDateAR(t.entryDate).replace(/ \d+$/, "")} → {formatShortDateAR(t.exitDate)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1 text-[var(--ink-primary)]">{position(t.weights)}</td>
                        <td className="py-1 text-right" style={{ color: tone(net) }}>
                          {signed(net)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            {rotationBlock}
          </div>
        </div>
      )}
      {s.trades === 0 && rotationBlock}

      <details className="mt-2 text-[0.6875rem] text-[var(--ink-secondary)]">
        <summary className="cursor-pointer font-semibold">Cómo se prueba</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          <li>
            {formatNumberAR(bt.sessions, 0)} ruedas con operaciones en todas las patas, desde{" "}
            {formatShortDateAR(bt.from)} de {bt.from.slice(0, 4)}. Media de {windowDays} ruedas previas.
          </li>
          <li>
            Entra al cierre siguiente a pasar ±1,5σ y sale al siguiente a volver a la media, o a las {BACKTEST_MAX_HOLD}{" "}
            ruedas. Incluye cupones y amortizaciones.
          </li>
          <li>
            Costos: {formatNumberAR(oneWayBps, 1)} pb por punta y media diferencia entre puntas de hoy
            {legs.some((tk) => half[tk] === undefined) ? " (en los bonos sin dos puntas ahora, no se suma)" : ""}. Las
            puntas de años anteriores eran más anchas: el resultado viejo real fue peor.
          </li>
          {!bt.isSwitch && (
            <li>Requiere vender en corto una pata; el costo del préstamo de títulos no está descontado.</li>
          )}
          <li>El veredicto corrige por haber mirado todos los pares a la vez.</li>
        </ul>
      </details>
    </div>
  );
}
