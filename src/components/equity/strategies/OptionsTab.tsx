"use client";

import { useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { LevelPoint } from "@/engine/equity/riskProfile";
import {
  buildOptionsDashboard,
  parseBymaOptionSymbol,
  type OptionQuoteRow,
  type UnderlyingSpot,
} from "@/engine/equity/strategiesOptions";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import { OPTION_ON, SEGMENT_ON } from "../../segmented";
import { CARD, Stat, StatStrip, TableSkeleton } from "../equityParts";

type OptView = "covered" | "skew" | "parity";
const FEE_PRESETS = [0, 25, 50, 80] as const;

function spreadTone(v: number | null) {
  if (v === null || !Number.isFinite(v)) return "text-[var(--ink-muted)]";
  if (v >= 5) return "font-semibold text-[var(--signal-pos)]";
  if (v < 0) return "text-[var(--signal-neg)]";
  return "text-[var(--ink-primary)]";
}

export function OptionsTab({
  options,
  spotsBySymbol,
  arsSeriesBySymbol,
  todayISO,
  caucionTnaPct,
  issue,
  isLoading,
  onOpen,
}: {
  options: readonly OptionQuoteRow[];
  spotsBySymbol: ReadonlyMap<string, UnderlyingSpot>;
  arsSeriesBySymbol: ReadonlyMap<string, readonly LevelPoint[]>;
  todayISO: string;
  caucionTnaPct: number | null;
  issue: string | null;
  isLoading: boolean;
  onOpen: (symbol: string) => void;
}) {
  const [view, setView] = useState<OptView>("covered");
  const [feeBps, setFeeBps] = useState<number>(50);
  const [customRateTna, setCustomRateTna] = useState<number | null>(null);
  const [onlyLiquid, setOnlyLiquid] = useState<boolean>(true);
  const [selectedUnderlying, setSelectedUnderlying] = useState<string>("GGAL");
  const [selectedExpiry, setSelectedExpiry] = useState<string | null>(null);

  const riskFreeTnaPct = customRateTna ?? caucionTnaPct ?? 30;

  // Subyacentes disponibles ordenados por cantidad total de operaciones
  const underlyings = useMemo(() => {
    const counts = new Map<string, { ops: number; contracts: number }>();
    for (const q of options) {
      const parsed = parseBymaOptionSymbol(q.symbol, todayISO);
      if (!parsed || parsed.daysToExpiry <= 0) continue;
      const prev = counts.get(parsed.underlying) ?? { ops: 0, contracts: 0 };
      prev.ops += q.operations ?? 0;
      prev.contracts += 1;
      counts.set(parsed.underlying, prev);
    }
    return [...counts.entries()]
      .map(([symbol, info]) => ({ symbol, ...info }))
      .sort((a, b) => b.ops - a.ops || b.contracts - a.contracts);
  }, [options, todayISO]);

  const activeUnderlying = underlyings.some((u) => u.symbol === selectedUnderlying)
    ? selectedUnderlying
    : (underlyings[0]?.symbol ?? "GGAL");

  const spot = useMemo<UnderlyingSpot>(
    () =>
      spotsBySymbol.get(activeUnderlying) ?? {
        symbol: activeUnderlying,
        last: null,
        bid: null,
        ask: null,
      },
    [spotsBySymbol, activeUnderlying]
  );

  const dashboard = useMemo(
    () =>
      buildOptionsDashboard({
        underlying: activeUnderlying,
        spot,
        options,
        todayISO,
        selectedExpiryCode: selectedExpiry,
        riskFreeTnaPct,
        feeBps,
        seriesArs: arsSeriesBySymbol.get(activeUnderlying) ?? [],
      }),
    [activeUnderlying, spot, options, todayISO, selectedExpiry, riskFreeTnaPct, feeBps, arsSeriesBySymbol]
  );

  const visibleCovered = useMemo(() => {
    const base = onlyLiquid
      ? dashboard.coveredCalls.filter((r) => (r.operations ?? 0) >= 3 || (r.bid !== null && r.ask !== null))
      : dashboard.coveredCalls;
    return base;
  }, [dashboard.coveredCalls, onlyLiquid]);

  // Mejor lanzamiento cercano al dinero (-10% a +10% moneyness) con liquidez
  const bestAtmCovered = useMemo(() => {
    const candidates = visibleCovered.filter((r) => r.moneynessPct >= -12 && r.moneynessPct <= 10);
    if (candidates.length === 0) return visibleCovered[0] ?? null;
    return [...candidates].sort((a, b) => b.tnaPct - a.tnaPct)[0];
  }, [visibleCovered]);

  if (isLoading && options.length === 0) {
    return <TableSkeleton label="Cargando cadena de opciones BYMA y calculando Black-Scholes" />;
  }

  return (
    <div className="space-y-3.5">
      {issue && (
        <div className={`${CARD} bg-[var(--signal-warn-soft)] px-3.5 py-2 text-xs text-[var(--ink-primary)]`}>
          {issue}
        </div>
      )}

      <StatStrip label="Resumen de opciones del subyacente elegido">
        <Stat
          label={`${activeUnderlying} spot ARS`}
          value={spot.last === null ? "—" : `$${formatNumberAR(spot.last, 2)}`}
          hint={
            spot.bid && spot.ask
              ? `Puntas $${formatNumberAR(spot.bid, 1)} / $${formatNumberAR(spot.ask, 1)}`
              : undefined
          }
        />
        <Stat
          label="Vencimiento activo"
          value={dashboard.expiryCode ? `${dashboard.expiryCode} (${dashboard.daysToExpiry} d)` : "—"}
          hint={dashboard.expiryISO ? `Ejercicio ${formatDateAR(dashboard.expiryISO)}` : undefined}
        />
        <Stat
          label="Vol. realizada ARS (HV20 / HV60)"
          value={
            dashboard.hv20Pct === null
              ? "—"
              : `${formatPct(dashboard.hv20Pct, 0)} / ${dashboard.hv60Pct === null ? "—" : formatPct(dashboard.hv60Pct, 0)}`
          }
          hint="Anualizada en pesos (misma moneda)"
        />
        <Stat
          label="Tasa ref. ARS (TNA)"
          value={formatPct(riskFreeTnaPct, 1)}
          hint={customRateTna !== null ? "Cargada a mano" : caucionTnaPct !== null ? "Caución en vivo" : "Referencia editable"}
        />
        <Stat
          label="Mejor lanzamiento ATM/ITM"
          value={bestAtmCovered ? `${bestAtmCovered.symbol} · ${formatPct(bestAtmCovered.tnaPct, 1)}` : "—"}
          hint={
            bestAtmCovered
              ? `Colchón ${formatPct(bestAtmCovered.downsideCushionPct, 1)} · TEA ${formatPct(bestAtmCovered.teaPct, 1)}`
              : undefined
          }
        />
      </StatStrip>

      {/* Controles */}
      <div className={`${CARD} space-y-2.5 p-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Subyacente de opciones">
            {underlyings.slice(0, 10).map((u) => (
              <button
                key={u.symbol}
                type="button"
                onClick={() => {
                  setSelectedUnderlying(u.symbol);
                  setSelectedExpiry(null);
                }}
                className={`min-h-7 cursor-pointer rounded-md border px-2 text-xs font-medium transition-colors ${
                  activeUnderlying === u.symbol
                    ? OPTION_ON
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {u.symbol}
              </button>
            ))}
            {underlyings.length > 10 && (
              <select
                aria-label="Otros subyacentes con opciones"
                value={activeUnderlying}
                onChange={(e) => {
                  setSelectedUnderlying(e.target.value);
                  setSelectedExpiry(null);
                }}
                className="min-h-7 rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 text-xs text-[var(--ink-primary)]"
              >
                {underlyings.map((u) => (
                  <option key={u.symbol} value={u.symbol}>
                    {u.symbol} ({u.contracts})
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[var(--ink-muted)]">Ejercicio:</span>
            {dashboard.availableExpiries.map((exp) => (
              <button
                key={exp.code}
                type="button"
                onClick={() => setSelectedExpiry(exp.code)}
                className={`min-h-7 cursor-pointer rounded-md border px-2 font-mono text-xs transition-colors ${
                  dashboard.expiryCode === exp.code
                    ? OPTION_ON
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {exp.code} ({exp.daysToExpiry}d)
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border-hairline)] pt-2.5">
          <div className="inline-flex flex-wrap rounded-lg bg-[var(--surface-subtle)] p-0.5" role="group" aria-label="Vista de opciones">
            {(
              [
                { id: "covered", label: `Lanzamiento Cubierto (${visibleCovered.length})` },
                { id: "skew", label: `Skew IV vs HV (${dashboard.skew.length})` },
                { id: "parity", label: `Paridad Put-Call (${dashboard.parity.length})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setView(opt.id)}
                className={`min-h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors ${
                  view === opt.id ? SEGMENT_ON : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-1">
              <span className="text-[var(--ink-muted)]">Comisión:</span>
              {FEE_PRESETS.map((bps) => (
                <button
                  key={bps}
                  type="button"
                  onClick={() => setFeeBps(bps)}
                  className={`min-h-7 cursor-pointer rounded-md border px-2 font-mono text-xs transition-colors ${
                    feeBps === bps
                      ? OPTION_ON
                      : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {bps === 0 ? "0%" : `${formatNumberAR(bps / 100, 2)}%`}
                </button>
              ))}
            </div>

            <label className="flex items-center gap-1 text-[var(--ink-muted)]">
              <span>TNA ref.:</span>
              <input
                type="number"
                min={0}
                max={200}
                step={1}
                aria-label="Tasa de referencia en pesos TNA"
                value={Number(riskFreeTnaPct.toFixed(1))}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0 && v <= 200) setCustomRateTna(v);
                }}
                className="w-16 rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-xs text-[var(--ink-primary)]"
              />
              <span>%</span>
            </label>

            {view === "covered" && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={onlyLiquid}
                  onChange={(e) => setOnlyLiquid(e.target.checked)}
                  className="h-3.5 w-3.5 cursor-pointer accent-[var(--brand-accent)]"
                />
                <span>Con puntas/ops</span>
              </label>
            )}
          </div>
        </div>
      </div>

      {/* Vista 1: Lanzamiento Cubierto */}
      {view === "covered" && (
        <section className={`${CARD} overflow-hidden`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                Tasa de Lanzamiento Cubierto —{" "}
                <button
                  type="button"
                  onClick={() => onOpen(activeUnderlying)}
                  className="cursor-pointer underline decoration-[var(--border-strong)] underline-offset-2"
                >
                  {activeUnderlying}
                </button>{" "}
                ({dashboard.expiryCode ?? "—"})
              </h3>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                Compra subyacente al ask (o último) + venta call al bid (o último), neto de {formatNumberAR(feeBps / 100, 2)}% por pata. Colchón indica cuánto puede caer el papel hasta el breakeven.
              </p>
            </div>
          </div>
          {visibleCovered.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
              Sin bases de call con cotización válida para este vencimiento.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                    <th className="px-3 py-2 text-left font-semibold">Base</th>
                    <th className="px-2 py-2 text-right font-semibold">Strike</th>
                    <th className="px-2 py-2 text-right font-semibold">Mny.</th>
                    <th className="px-2 py-2 text-right font-semibold">Prima usada</th>
                    <th className="px-2 py-2 text-right font-semibold">Desembolso</th>
                    <th className="px-2 py-2 text-right font-semibold">Directa</th>
                    <th className="px-2 py-2 text-right font-semibold">TNA / TEA</th>
                    <th className="px-2 py-2 text-right font-semibold">vs Ref.</th>
                    <th className="px-2 py-2 text-right font-semibold">Colchón</th>
                    <th className="px-2 py-2 text-right font-semibold">IV (VRP)</th>
                    <th className="px-2 py-2 text-right font-semibold">Delta</th>
                    <th className="px-3 py-2 text-right font-semibold">Ops</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                  {visibleCovered.map((r) => (
                    <tr key={r.symbol} className="hover:bg-[var(--surface-subtle)]">
                      <td className="px-3 py-2 font-semibold text-[var(--ink-primary)]">{r.symbol}</td>
                      <td className="px-2 py-2 text-right text-[var(--ink-primary)]">
                        ${formatNumberAR(r.strike, r.strike < 100 ? 1 : 0)}
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                        {formatPct(r.moneynessPct, 1, true)}
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="text-[var(--ink-primary)]">${formatNumberAR(r.premiumUsed, 2)}</div>
                        <div className="text-[0.625rem] text-[var(--ink-muted)]">{r.premiumBasis}</div>
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                        ${formatNumberAR(r.netOutlay, 1)}
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-primary)]">
                        {formatPct(r.directReturnPct, 2, true)}
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="font-semibold text-[var(--ink-primary)]">{formatPct(r.tnaPct, 1)}</div>
                        <div className="text-[0.6875rem] text-[var(--ink-muted)]">TEA {formatPct(r.teaPct, 1)}</div>
                      </td>
                      <td className={`px-2 py-2 text-right ${spreadTone(r.vsRateTnaPp)}`}>
                        {r.vsRateTnaPp === null
                          ? "—"
                          : `${r.vsRateTnaPp > 0 ? "+" : ""}${formatNumberAR(r.vsRateTnaPp, 1)} pp`}
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                        {formatPct(r.downsideCushionPct, 1)}
                      </td>
                      <td className="px-2 py-2 text-right">
                        {r.ivPct === null ? (
                          <span className="text-[var(--ink-muted)]">—</span>
                        ) : (
                          <>
                            <div className="text-[var(--ink-primary)]">{formatPct(r.ivPct, 0)}</div>
                            {r.vrpVsHv20Pp !== null && (
                              <div
                                className={`text-[0.6875rem] ${
                                  r.vrpVsHv20Pp >= 10
                                    ? "text-[var(--signal-pos)]"
                                    : r.vrpVsHv20Pp <= -10
                                      ? "text-[var(--signal-warn)]"
                                      : "text-[var(--ink-muted)]"
                                }`}
                              >
                                {r.vrpVsHv20Pp > 0 ? "+" : ""}
                                {formatNumberAR(r.vrpVsHv20Pp, 0)} pp
                              </div>
                            )}
                          </>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                        {r.delta === null ? "—" : formatNumberAR(r.delta, 2)}
                      </td>
                      <td className="px-3 py-2 text-right text-[var(--ink-muted)]">{r.operations ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t border-[var(--border-hairline)] px-4 py-2.5 text-[0.6875rem] text-[var(--ink-muted)]">
            Volatilidad implícita y griegas Black-Scholes europeas (en opciones americanas de BYMA sobre acciones sin dividendo próximo el Call coincide con el europeo; en Puts la IV europea es cota inferior). No contempla dividendos intermedios ni riesgo de ejercicio anticipado.
          </p>
        </section>
      )}

      {/* Vista 2: Skew IV vs HV */}
      {view === "skew" && (
        <section className={`${CARD} space-y-4 p-4`}>
          <div>
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              Skew de Volatilidad Implícita (IV) vs Volatilidad Realizada en ARS ({activeUnderlying} · {dashboard.expiryCode})
            </h3>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              Cuando la IV de Calls/Puts cotiza por encima de HV20/HV60 hay prima de riesgo de volatilidad positiva (opciones caras).
            </p>
          </div>
          {dashboard.skew.length < 2 ? (
            <p className="py-8 text-center text-xs text-[var(--ink-secondary)]">
              No hay suficientes bases con volatilidad implícita resoluble para graficar el skew.
            </p>
          ) : (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={dashboard.skew} margin={{ top: 10, right: 20, bottom: 6, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                  <XAxis
                    dataKey="strike"
                    tick={{ fill: "var(--ink-muted)", fontSize: "0.6875rem" }}
                    stroke="var(--border-hairline)"
                    tickFormatter={(v: number) => `$${formatNumberAR(v, 0)}`}
                  />
                  <YAxis
                    tick={{ fill: "var(--ink-muted)", fontSize: "0.6875rem" }}
                    stroke="var(--border-hairline)"
                    width={46}
                    tickFormatter={(v: number) => `${formatNumberAR(v, 0)}%`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "var(--surface-panel)",
                      borderColor: "var(--border-strong)",
                      borderRadius: "0.5rem",
                      fontSize: "0.75rem",
                      color: "var(--ink-primary)",
                    }}
                    labelFormatter={(strike) => `Strike $${formatNumberAR(Number(strike), 1)}`}
                    formatter={(value, name) => {
                      const n = typeof value === "number" ? value : Number(value);
                      return [Number.isFinite(n) ? formatPct(n, 1) : "—", String(name)];
                    }}
                  />
                  {dashboard.hv20Pct !== null && (
                    <ReferenceLine
                      y={dashboard.hv20Pct}
                      stroke="var(--signal-warn)"
                      strokeDasharray="4 4"
                      label={{ value: `HV20 ${formatNumberAR(dashboard.hv20Pct, 0)}%`, fill: "var(--signal-warn)", fontSize: "0.6875rem", position: "insideTopRight" }}
                    />
                  )}
                  {dashboard.hv60Pct !== null && (
                    <ReferenceLine
                      y={dashboard.hv60Pct}
                      stroke="var(--ink-muted)"
                      strokeDasharray="2 4"
                      label={{ value: `HV60 ${formatNumberAR(dashboard.hv60Pct, 0)}%`, fill: "var(--ink-muted)", fontSize: "0.6875rem", position: "insideBottomRight" }}
                    />
                  )}
                  <Line
                    type="monotone"
                    dataKey="callIvPct"
                    name="Call IV"
                    stroke="var(--data-series-1)"
                    strokeWidth={2}
                    dot={{ r: 3 }}
                    connectNulls
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="putIvPct"
                    name="Put IV"
                    stroke="var(--data-series-2)"
                    strokeWidth={2}
                    dot={{ r: 3 }}
                    connectNulls
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      )}

      {/* Vista 3: Paridad Put-Call */}
      {view === "parity" && (
        <section className={`${CARD} overflow-hidden`}>
          <div className="border-b border-[var(--border-hairline)] px-4 py-3">
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              Paridad Put-Call y Tasa Sintética ({activeUnderlying} · {dashboard.expiryCode})
            </h3>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              Conversión (`Long Acción + Long Put + Short Call`) fija el cobro del Strike al vencimiento. Compara la TNA sintética punta a punta (neta de {formatNumberAR(feeBps / 100, 2)}% por pata) contra la tasa de referencia.
            </p>
          </div>
          {dashboard.parity.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
              No hay strikes con puntas activas simultáneas de Call y Put en este vencimiento.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                    <th className="px-3 py-2 text-right font-semibold">Strike</th>
                    <th className="px-2 py-2 text-left font-semibold">Call / Put</th>
                    <th className="px-2 py-2 text-right font-semibold">Call Bid/Ask</th>
                    <th className="px-2 py-2 text-right font-semibold">Put Bid/Ask</th>
                    <th className="px-2 py-2 text-right font-semibold">Outlay Conv.</th>
                    <th className="px-2 py-2 text-right font-semibold">TNA Conversión</th>
                    <th className="px-2 py-2 text-right font-semibold">vs Ref.</th>
                    <th className="px-3 py-2 text-right font-semibold">TNA Reversión</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                  {dashboard.parity.map((r) => (
                    <tr key={r.strike} className="hover:bg-[var(--surface-subtle)]">
                      <td className="px-3 py-2 text-right font-semibold text-[var(--ink-primary)]">
                        ${formatNumberAR(r.strike, 0)}
                      </td>
                      <td className="px-2 py-2 text-left text-[var(--ink-secondary)]">
                        {r.callSymbol} / {r.putSymbol}
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                        {r.callBid ? formatNumberAR(r.callBid, 1) : "—"} / {r.callAsk ? formatNumberAR(r.callAsk, 1) : "—"}
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                        {r.putBid ? formatNumberAR(r.putBid, 1) : "—"} / {r.putAsk ? formatNumberAR(r.putAsk, 1) : "—"}
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-primary)]">
                        {r.conversionOutlay === null ? "—" : `$${formatNumberAR(r.conversionOutlay, 1)}`}
                      </td>
                      <td className="px-2 py-2 text-right font-semibold text-[var(--ink-primary)]">
                        {r.conversionTnaPct === null ? "—" : formatPct(r.conversionTnaPct, 1)}
                      </td>
                      <td className={`px-2 py-2 text-right ${spreadTone(r.conversionVsRatePp)}`}>
                        {r.conversionVsRatePp === null
                          ? "—"
                          : `${r.conversionVsRatePp > 0 ? "+" : ""}${formatNumberAR(r.conversionVsRatePp, 1)} pp`}
                      </td>
                      <td className="px-3 py-2 text-right text-[var(--ink-secondary)]">
                        {r.reversalTnaPct === null ? "—" : formatPct(r.reversalTnaPct, 1)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
