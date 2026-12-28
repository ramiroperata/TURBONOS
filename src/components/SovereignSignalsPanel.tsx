"use client";

import { useMemo, useState } from "react";
import type {
  BondValuation,
  HistoricalPoint,
  MarketQuote,
} from "@/types/turbonos";
import { formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import {
  LEGISLATION_THRESHOLDS,
  computeImpliedFxDispersion,
  computeLegislationSpreads,
  computeParityRatios,
  computeTargetYieldCompression,
  type LegislationSignal,
} from "@/engine/marketSignalsEngine";
import { isUnreliableQuote } from "@/lib/quoteMid";
import { NumericInput } from "./NumericInput";
import { InfoTip } from "./InfoTip";

interface SovereignSignalsPanelProps {
  /** Valuaciones de toda la app (se filtran HARD_DOLLAR / BOPREAL adentro). */
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  seriesByTicker?: Record<string, HistoricalPoint[]>;
  usdYieldConvention: "tea" | "sa";
  defaultCostPerLegPct?: number;
  onSelectBond: (ticker: string) => void;
}

const cardClass =
  "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]";
const thClass = "px-2 py-2 text-right";

function signalLabel(s: LegislationSignal): { text: string; tone: string } {
  if (s === "to_arg") {
    return {
      text: "Sumar nominales en Ley ARG",
      tone: "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--brand-accent)]",
    };
  }
  if (s === "to_ny") {
    return {
      text: "Pasar a Ley NY barato",
      tone: "border-[var(--border-strong)] bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]",
    };
  }
  return { text: "Neutral", tone: "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]" };
}

function returnTone(val: number | null): string {
  if (val === null) return "text-[var(--ink-muted)]";
  if (val > 0.05) return "text-[var(--signal-pos)]";
  if (val < -0.05) return "text-[var(--signal-neg)]";
  return "text-[var(--ink-secondary)]";
}

export function SovereignSignalsPanel({
  valuations,
  quotes,
  seriesByTicker,
  usdYieldConvention,
  defaultCostPerLegPct = 0.25,
  onSelectBond,
}: SovereignSignalsPanelProps) {
  const [toArgBps, setToArgBps] = useState<number>(LEGISLATION_THRESHOLDS.toArgBps);
  const [toNyBps, setToNyBps] = useState<number>(LEGISLATION_THRESHOLDS.toNyBps);
  const [costPerLegOverride, setCostPerLegOverride] = useState<number | null>(null);
  const costPerLegPct = costPerLegOverride ?? defaultCostPerLegPct;
  const setCostPerLegPct = (v: number) => setCostPerLegOverride(v);
  const [targets, setTargets] = useState<number[]>([12, 10, 8]);

  const legislation = useMemo(
    () =>
      computeLegislationSpreads({
        valuations,
        seriesByTicker,
        costPerLegPct,
        thresholds: { toArgBps, toNyBps },
      }),
    [valuations, seriesByTicker, costPerLegPct, toArgBps, toNyBps]
  );

  const parity = useMemo(() => computeParityRatios(valuations), [valuations]);

  const compression = useMemo(
    () => computeTargetYieldCompression(valuations, targets),
    [valuations, targets]
  );

  const unreliableTickers = useMemo(
    () => new Set(valuations.filter((v) => isUnreliableQuote(v.quoteQuality)).map((v) => v.bond.ticker)),
    [valuations]
  );

  const usdCatalog = useMemo(
    () =>
      valuations
        .map((v) => v.bond)
        .filter((b) => b.type === "HARD_DOLLAR" || b.type === "BOPREAL"),
    [valuations]
  );
  const fxDispersion = useMemo(
    () => computeImpliedFxDispersion(quotes, usdCatalog),
    [quotes, usdCatalog]
  );

  const setTargetAt = (idx: number, val: number | undefined) => {
    if (val === undefined || !Number.isFinite(val)) return;
    setTargets((prev) => prev.map((t, i) => (i === idx ? val : t)));
  };

  return (
    <div className="space-y-4">
      {/* Spread de legislación */}
      <section className={cardClass}>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-0.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                Spread de legislación (Ley NY vs Ley ARG)
              </h3>
              <InfoTip label="Spread de legislación">
                <p>
                  Spread de TIR de Ley ARG sobre Ley NY (la señal se mide en TIR para que no dependa de
                  la duration). Spread alto: vender GD y comprar AL suma nominales. Spread bajo: pasar a
                  Ley NY sale barato.
                </p>
                <p className="mt-1.5">
                  GD38 y GD41 se rigen por el Indenture 2005 (CACs más exigentes), así que parte de su
                  prima es contractual y no revierte. El swap a Ley ARG suma nominales a cambio de asumir
                  riesgo jurisdiccional.
                </p>
              </InfoTip>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[0.6875rem] text-[var(--ink-muted)]">
            <label className="flex items-center gap-1">
              Ley ARG si ≥
              <NumericInput
                value={toArgBps}
                onChange={(v) => v !== undefined && setToArgBps(v)}
                decimals={0}
                suffix="pb"
                className="w-16"
                ariaLabel="Umbral para pasar a Ley ARG"
              />
            </label>
            <label className="flex items-center gap-1">
              Ley NY si ≤
              <NumericInput
                value={toNyBps}
                onChange={(v) => v !== undefined && setToNyBps(v)}
                decimals={0}
                suffix="pb"
                className="w-16"
                ariaLabel="Umbral para pasar a Ley NY"
              />
            </label>
            <label className="flex items-center gap-1">
              Costo/punta
              <NumericInput
                value={costPerLegPct}
                onChange={(v) => v !== undefined && setCostPerLegPct(v)}
                decimals={3}
                suffix="%"
                className="w-20"
                ariaLabel="Costo por punta"
              />
            </label>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[45rem] border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <th className="py-2 pl-3 pr-2 text-left">Par</th>
                <th className={thClass}>Precio AL</th>
                <th className={thClass}>Precio GD</th>
                <th className={thClass}>Spread precio</th>
                <th className={thClass}>Spread TIR</th>
                <th className={thClass} title="Percentil del spread actual contra la historia real guardada">
                  Percentil
                </th>
                <th className={thClass}>Nominales netos</th>
                <th className="py-2 pl-2 pr-3 text-left">Señal</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {legislation.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-4 text-center text-[var(--ink-muted)]">
                    Sin precios de pares AL/GD.
                  </td>
                </tr>
              ) : (
                legislation.map((r) => {
                  const sig = signalLabel(r.signal);
                  return (
                    <tr key={r.arg} className="hover:bg-[var(--surface-hover)]">
                      <td className="py-2 pl-3 pr-2 font-mono font-bold text-[var(--ink-primary)]">
                        <button
                          type="button"
                          className="cursor-pointer hover:underline"
                          onClick={() => onSelectBond(r.ny)}
                        >
                          {r.ny}/{r.arg}
                        </button>
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                        {formatMoney(r.argPrice, "USD")}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                        {formatMoney(r.nyPrice, "USD")}
                      </td>
                      <td className="px-2 py-2 text-right font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                        {formatPct(r.priceSpreadPct, 2, true)}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                        {r.tirSpreadBps !== null
                          ? `${r.tirSpreadBps > 0 ? "+" : ""}${Math.round(r.tirSpreadBps)} pb`
                          : "—"}
                      </td>
                      <td
                        className="px-2 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]"
                        title={
                          r.percentile === null
                            ? `Hacen falta 20 ruedas reales de ambos bonos (hay ${r.historyPoints}).`
                            : `${r.historyPoints} ruedas reales`
                        }
                      >
                        {r.percentile !== null ? `P${Math.round(r.percentile)}` : "s/ hist."}
                      </td>
                      <td
                        className="px-2 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]"
                        title={
                          r.signal === "to_ny"
                            ? `Vender ${r.arg} y comprar ${r.ny}, neto de costos`
                            : `Vender ${r.ny} y comprar ${r.arg}, neto de costos`
                        }
                      >
                        {formatPct(r.nominalGainPct, 2, true)}
                        <span className="ml-1 text-[0.625rem] text-[var(--ink-muted)]">
                          {r.signal === "to_ny" ? `${r.arg}→${r.ny}` : `${r.ny}→${r.arg}`}
                        </span>
                      </td>
                      <td className="py-2 pl-2 pr-3">
                        {r.isUnreliable ? (
                          <span
                            title="Una de las dos especies tiene puntas muy abiertas o sin actividad: el spread no se puede operar."
                            className="rounded-md border border-[var(--border-hairline)] px-1.5 py-0.5 text-[0.625rem] font-semibold text-[var(--ink-muted)]"
                          >
                            Precio no operable
                          </span>
                        ) : (
                          <span
                            className={`rounded-md border px-1.5 py-0.5 text-[0.625rem] font-semibold ${sig.tone}`}
                          >
                            {sig.text}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Ratios precio vs paridad */}
        <section className={cardClass}>
          <div className="flex items-center gap-0.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              Ratios entre nodos: precio vs paridad
            </h3>
            <InfoTip label="Ratios entre nodos">
              En bonos amortizables el ratio de precios engaña: los 2029/2030 ya devolvieron capital.
              Compará siempre el ratio de paridades.
            </InfoTip>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="py-2 pl-3 pr-2 text-left">Ratio</th>
                  <th className={thClass}>Precio</th>
                  <th className={thClass}>Paridad</th>
                  <th className="py-2 pl-2 pr-3 text-right" title="Paridad A / Paridad B">
                    Ratio paridad
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {parity.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-4 text-center font-sans text-[var(--ink-muted)]">
                      Sin datos.
                    </td>
                  </tr>
                ) : (
                  parity.map((r) => (
                    <tr key={`${r.a}-${r.b}`}>
                      <td className="py-2 pl-3 pr-2 font-bold text-[var(--ink-primary)]">
                        {r.a}/{r.b}
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                        {formatNumberAR(r.priceRatio, 4)}
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-muted)]">
                        {formatPct(r.parityA, 1)} / {formatPct(r.parityB, 1)}
                      </td>
                      <td className="py-2 pl-2 pr-3 text-right font-semibold text-[var(--ink-primary)]">
                        {formatNumberAR(r.parityRatio, 4)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* MEP / CCL implícito por especie */}
        <section className={cardClass}>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
            Dólar implícito por especie
          </h3>
          <p className="mt-0.5 mb-3 text-[0.6875rem] text-[var(--ink-muted)]">
            {fxDispersion.bestBuyMep && fxDispersion.bestSellMep ? (
              <>
                A puntas reales, el dólar más barato se compra por{" "}
                <strong className="font-mono">{fxDispersion.bestBuyMep.ticker}</strong> a{" "}
                {formatMoney(fxDispersion.bestBuyMep.mep, "ARS")} y el que mejor se vende es por{" "}
                <strong className="font-mono">{fxDispersion.bestSellMep.ticker}</strong> a{" "}
                {formatMoney(fxDispersion.bestSellMep.mep, "ARS")}.{" "}
                {(fxDispersion.roundTripPct ?? 0) > 0
                  ? `Comprar y vender deja ${formatPct(fxDispersion.roundTripPct, 2, true)} antes de las cuatro comisiones.`
                  : "Comprar por una y vender por otra no deja ganancia."}
              </>
            ) : (
              "Sin suficientes especies con precio para comparar."
            )}
          </p>
          <div className="max-h-72 overflow-auto">
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 bg-[var(--surface-panel)]">
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="py-2 pl-3 pr-2 text-left">Bono</th>
                  <th className={thClass}>MEP</th>
                  <th className={thClass} title="Pesos por dólar comprando hoy: ask en pesos sobre bid en D">
                    A comprar
                  </th>
                  <th className={thClass}>vs med.</th>
                  <th className={thClass}>CCL</th>
                  <th className="py-2 pl-2 pr-3 text-right">vs med.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {fxDispersion.rows.map((r) => (
                  <tr key={r.ticker}>
                    <td className="py-1.5 pl-3 pr-2 font-bold text-[var(--ink-primary)]">{r.ticker}</td>
                    <td className="px-2 py-1.5 text-right text-[var(--ink-secondary)]">
                      {r.mep !== null ? formatMoney(r.mep, "ARS") : "—"}
                    </td>
                    <td className="px-2 py-1.5 text-right text-[var(--ink-primary)]">
                      {r.mepBuy !== null ? formatMoney(r.mepBuy, "ARS") : "—"}
                    </td>
                    <td className={`px-2 py-1.5 text-right ${returnTone(r.mepVsMedianPct !== null ? -r.mepVsMedianPct : null)}`}>
                      {formatPct(r.mepVsMedianPct, 2, true)}
                    </td>
                    <td className="px-2 py-1.5 text-right text-[var(--ink-secondary)]">
                      {r.ccl !== null ? formatMoney(r.ccl, "ARS") : "—"}
                    </td>
                    <td className={`py-1.5 pl-2 pr-3 text-right ${returnTone(r.cclVsMedianPct !== null ? -r.cclVsMedianPct : null)}`}>
                      {formatPct(r.cclVsMedianPct, 2, true)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Compresión a TIR objetivo */}
      <section className={cardClass}>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-0.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                Compresión a TIR objetivo
              </h3>
              <InfoTip label="Compresión a TIR objetivo">
                Ganancia de precio si cada bono pasa a rendir la TIR objetivo (DCF exacto con
                convexidad, TEA, sin contar cupones cobrados en el camino).
                {usdYieldConvention === "sa" && " Los objetivos se miden en TEA."}
              </InfoTip>
            </div>
          </div>
          <div className="flex items-center gap-2 text-[0.6875rem] text-[var(--ink-muted)]">
            Objetivos
            {targets.map((t, i) => (
              <NumericInput
                key={i}
                value={t}
                onChange={(v) => setTargetAt(i, v)}
                decimals={2}
                suffix="%"
                className="w-16"
                ariaLabel={`TIR objetivo ${i + 1}`}
              />
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[35rem] border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <th className="py-2 pl-3 pr-2 text-left">Bono</th>
                <th className={thClass}>TIR hoy</th>
                <th className={thClass}>MD</th>
                {targets.map((t, i) => (
                  <th key={i} className={i === targets.length - 1 ? "py-2 pl-2 pr-3 text-right" : thClass}>
                    a {formatPct(t, 1)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
              {compression.map((r) => (
                <tr
                  key={r.ticker}
                  title={unreliableTickers.has(r.ticker) ? "Puntas muy abiertas: la TIR de partida no es operable." : undefined}
                  className={`cursor-pointer hover:bg-[var(--surface-hover)] ${unreliableTickers.has(r.ticker) ? "opacity-50" : ""}`}
                  onClick={() => onSelectBond(r.ticker)}
                >
                  <td className="py-2 pl-3 pr-2 font-bold text-[var(--ink-primary)]">{unreliableTickers.has(r.ticker) ? "≈ " : ""}{r.quoteTicker}</td>
                  <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                    {formatPct(r.currentTeaPct, 2)}
                  </td>
                  <td className="px-2 py-2 text-right text-[var(--ink-muted)]">
                    {r.modifiedDuration !== null ? formatNumberAR(r.modifiedDuration, 2) : "—"}
                  </td>
                  {r.returnsPct.map((ret, i) => (
                    <td
                      key={i}
                      className={`${i === r.returnsPct.length - 1 ? "py-2 pl-2 pr-3" : "px-2 py-2"} text-right font-semibold ${returnTone(ret)}`}
                    >
                      {formatPct(ret, 1, true)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
