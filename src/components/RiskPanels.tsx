"use client";

import { useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import emComparablesData from "@/data/em_comparables.json";
import historyAnchorsData from "@/data/history_anchors.json";
import type { BondValuation, CaucionRates, UstCurvePoint } from "@/types/turbonos";
import { formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import {
  DEFAULT_EXIT_YIELDS,
  DEFAULT_RESTRUCTURING,
  computeDistressedTable,
  type RestructuringTerms,
} from "@/engine/distressedEngine";
import { computeImpliedDefaultAnalysis } from "@/engine/defaultProbabilityEngine";
import { ModelTransparencyStrip } from "./ModelTransparencyStrip";
import {
  AFORO_PRESETS,
  DEFAULT_LEVERAGE,
  computeLeverage,
  leverageGrid,
} from "@/engine/leverageEngine";
import { CaucionTakerBreakdown, CaucionTakerMarginField, useCaucionTakerMargin } from "./CaucionTakerMargin";
import { NumericInput } from "./NumericInput";

const DEFAULT_UST_CURVE = (historyAnchorsData as { ustCurve: UstCurvePoint[] }).ustCurve;

const cardClass =
  "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)]";
const th = "px-2 py-2 text-right";

function tone(v: number | null): string {
  if (v === null) return "text-[var(--ink-rail-muted)]";
  if (v > 0.05) return "text-[var(--signal-pos)]";
  if (v < -0.05) return "text-[var(--signal-neg)]";
  return "text-[var(--ink-secondary)]";
}

function medianNum(vals: number[]): number | null {
  const s = vals.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (s.length === 0) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

// ---------------------------------------------------------------------------
// Distressed: recupero ante un canje hipotético + PD implícita + EM Peers
// ---------------------------------------------------------------------------

export function DistressedPanel({
  valuations,
  ustCurve,
  onSelectBond,
}: {
  valuations: BondValuation[];
  ustCurve?: UstCurvePoint[];
  onSelectBond: (ticker: string) => void;
}) {
  const [terms, setTerms] = useState<RestructuringTerms>(DEFAULT_RESTRUCTURING);
  const [exitYields, setExitYields] = useState<number[]>(DEFAULT_EXIT_YIELDS);
  const [recoveryPct, setRecoveryPct] = useState<number>(35);
  const [refHazardOverride, setRefHazardOverride] = useState<number | null>(null);

  const table = useMemo(
    () => computeDistressedTable(valuations, terms, exitYields),
    [valuations, terms, exitYields]
  );

  const effectiveUst = ustCurve && ustCurve.length >= 2 ? ustCurve : DEFAULT_UST_CURVE;

  const defaultAnalysis = useMemo(
    () =>
      computeImpliedDefaultAnalysis({
        valuations,
        ustCurve: effectiveUst,
        recoveryPct,
        referenceHazardPct: refHazardOverride,
      }),
    [valuations, effectiveUst, recoveryPct, refHazardOverride]
  );

  const argMedianNyTir = useMemo(
    () =>
      medianNum(
        defaultAnalysis.rows
          .filter((r) => r.law === "NY" && r.impliedTeaPct !== null)
          .map((r) => r.impliedTeaPct!)
      ),
    [defaultAnalysis.rows]
  );

  const argMedianArgTir = useMemo(
    () =>
      medianNum(
        defaultAnalysis.rows
          .filter((r) => r.law === "ARG" && r.impliedTeaPct !== null)
          .map((r) => r.impliedTeaPct!)
      ),
    [defaultAnalysis.rows]
  );

  const setTerm = (k: keyof RestructuringTerms) => (v: number | undefined) => {
    if (v === undefined || !Number.isFinite(v)) return;
    setTerms((t) => ({ ...t, [k]: v }));
  };

  const recoveryFromExit12 = table.recoveryPer100Claim[table.baseExitIndex ?? 0] ?? null;

  return (
    <div className="space-y-4">
      <section className={cardClass}>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-2xl">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              Escenario distressed: recupero ante un canje hipotético
            </h3>
            <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
              Si hubiera un default con aceleración, se negocia sobre el capital residual. El recupero es el
              valor de los bonos nuevos a la exit yield. Los bonos con menor precio por cada 100 de reclamo
              protegen mejor el capital. Escenario hipotético: no incluye lo cobrado antes del evento.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11px] text-[var(--ink-secondary)] sm:grid-cols-4">
            <label className="space-y-0.5">
              <span className="block">Quita capital</span>
              <NumericInput value={terms.haircutPct} onChange={setTerm("haircutPct")} decimals={1} suffix="%" ariaLabel="Quita de capital" />
            </label>
            <label className="space-y-0.5">
              <span className="block">Cupón nuevo</span>
              <NumericInput value={terms.couponPct} onChange={setTerm("couponPct")} decimals={2} suffix="%" ariaLabel="Cupón del bono nuevo" />
            </label>
            <label className="space-y-0.5">
              <span className="block">Gracia (años)</span>
              <NumericInput value={terms.graceYears} onChange={setTerm("graceYears")} decimals={1} ariaLabel="Años de gracia" />
            </label>
            <label className="space-y-0.5">
              <span className="block">Amortiza (años)</span>
              <NumericInput value={terms.amortYears} onChange={setTerm("amortYears")} decimals={1} ariaLabel="Años de amortización" />
            </label>
          </div>
        </div>

        <div className="mb-3 flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-secondary)]">
          <span>Exit yields</span>
          {exitYields.map((y, i) => (
            <NumericInput
              key={i}
              value={y}
              onChange={(v) =>
                v !== undefined && Number.isFinite(v) && setExitYields((prev) => prev.map((p, j) => (j === i ? v : p)))
              }
              decimals={1}
              suffix="%"
              className="w-16"
              ariaLabel={`Exit yield ${i + 1}`}
            />
          ))}
          <span className="ml-2 font-mono text-[var(--ink-primary)]">
            Recupero c/100 de reclamo:{" "}
            {table.recoveryPer100Claim.map((rv, i) => (
              <span key={i} className="mr-2">
                {formatPct(exitYields[i], 0)} → <strong>{formatNumberAR(rv, 2)}</strong>
              </span>
            ))}
          </span>
        </div>

        <ModelTransparencyStrip transparency={table.transparency} className="mb-3" />

        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                <th className="py-2 pl-3 pr-2 text-left">Bono</th>
                <th className={th}>Precio</th>
                <th className={th}>Residual</th>
                <th className={th} title="Precio pagado por cada 100 de capital reclamable">
                  Precio c/100 reclamo
                </th>
                {exitYields.map((y, i) => (
                  <th key={i} className={i === exitYields.length - 1 ? "py-2 pl-2 pr-3 text-right" : th}>
                    Exit {formatPct(y, 0)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
              {table.rows.length === 0 ? (
                <tr>
                  <td colSpan={4 + exitYields.length} className="py-4 text-center font-sans text-[var(--ink-rail-muted)]">
                    Sin soberanos con precio.
                  </td>
                </tr>
              ) : (
                table.rows.map((r) => (
                  <tr key={r.ticker} className="cursor-pointer hover:bg-[var(--surface-subtle)]" onClick={() => onSelectBond(r.ticker)}>
                    <td className="py-2 pl-3 pr-2 font-bold text-[var(--ink-primary)]">{r.quoteTicker}</td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">{formatMoney(r.price, "USD")}</td>
                    <td className="px-2 py-2 text-right text-[var(--ink-rail-muted)]">{formatPct(r.claimPer100, 0)}</td>
                    <td className="px-2 py-2 text-right font-semibold text-[var(--ink-primary)]">{formatNumberAR(r.pricePerClaim, 2)}</td>
                    {r.outcomePct.map((o, i) => (
                      <td
                        key={i}
                        className={`${i === r.outcomePct.length - 1 ? "py-2 pl-2 pr-3" : "px-2 py-2"} text-right font-semibold ${tone(o)}`}
                        title={`Recupero ${formatNumberAR(r.recoveryPer100[i], 2)} por cada 100 VN`}
                      >
                        {formatPct(o, 1, true)}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Probabilidad de default implícita (hazard rate & recupero implícito) */}
      <section id="implied-default-section" className={cardClass}>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-2xl">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              Probabilidad de default implícita y recupero de mercado (RFV)
            </h3>
            <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
              Lectura inversa sobre la curva cero cupón del Tesoro de EE.UU.: dado un recupero supuesto R,
              calcula el hazard rate anual λ y la probabilidad acumulada de evento crediticio por horizonte.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2 text-[11px] text-[var(--ink-secondary)]">
            <div>
              <span className="mb-0.5 block text-[10px] uppercase tracking-wider">Recupero supuesto (R)</span>
              <div className="flex items-center gap-1">
                {[30, 35, 40].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRecoveryPct(r)}
                    className={`cursor-pointer rounded border px-2 py-1 font-mono font-semibold ${
                      Math.abs(recoveryPct - r) < 0.01
                        ? "border-[var(--brand-accent)] bg-[var(--brand-soft)] text-[var(--brand-accent)]"
                        : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
                    }`}
                  >
                    {r}%
                  </button>
                ))}
                <NumericInput
                  value={recoveryPct}
                  onChange={(v) => v !== undefined && Number.isFinite(v) && setRecoveryPct(Math.max(0, Math.min(90, v)))}
                  decimals={1}
                  suffix="%"
                  className="w-16"
                  ariaLabel="Recupero supuesto R"
                />
                {recoveryFromExit12 !== null && (
                  <button
                    id="btn-use-exit12-recovery"
                    type="button"
                    onClick={() => setRecoveryPct(Number(Math.min(90, Math.max(5, recoveryFromExit12)).toFixed(1)))}
                    className="cursor-pointer rounded border border-[var(--border-hairline)] px-2 py-1 text-[10.5px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]"
                  >
                    Usar canje ({formatNumberAR(recoveryFromExit12, 0)}%)
                  </button>
                )}
              </div>
            </div>
            <label className="space-y-0.5">
              <span className="block text-[10px] uppercase tracking-wider">λ ref. (recup. impl.)</span>
              <div className="flex items-center gap-1">
                <NumericInput
                  value={refHazardOverride ?? defaultAnalysis.summary.nyHazardPct ?? undefined}
                  onChange={(v) => setRefHazardOverride(v !== undefined && Number.isFinite(v) ? v : null)}
                  decimals={2}
                  suffix="%"
                  className="w-20"
                  ariaLabel="Hazard rate de referencia"
                />
                {refHazardOverride !== null && (
                  <button
                    type="button"
                    onClick={() => setRefHazardOverride(null)}
                    className="cursor-pointer rounded border border-[var(--border-hairline)] px-1.5 py-1 text-[10px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  >
                    Med. NY
                  </button>
                )}
              </div>
            </label>
          </div>
        </div>

        {/* 4 KPIs */}
        <div className="mb-4 grid grid-cols-2 gap-2.5 lg:grid-cols-4 font-mono tabular-nums">
          {[
            { label: "PD 1A Ley NY", value: defaultAnalysis.summary.pd1yNyPct, sub: `λ med. ${formatPct(defaultAnalysis.summary.nyHazardPct, 2)}` },
            { label: "PD 3A Ley NY", value: defaultAnalysis.summary.pd3yNyPct, sub: `R supuesto ${formatPct(recoveryPct, 1)}` },
            { label: "PD 5A Ley NY", value: defaultAnalysis.summary.pd5yNyPct, sub: "Acumulada 5 años" },
            { label: "PD 5A Ley ARG", value: defaultAnalysis.summary.pd5yArgPct, sub: `λ med. ${formatPct(defaultAnalysis.summary.argHazardPct, 2)}` },
          ].map((k) => (
            <div key={k.label} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3 py-2.5">
              <div className="font-sans text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
                {k.label}
              </div>
              <div className="mt-1 text-xl font-bold text-[var(--ink-primary)]">
                {formatPct(k.value, 1)}
              </div>
              <div className="font-sans text-[10.5px] text-[var(--ink-secondary)]">{k.sub}</div>
            </div>
          ))}
        </div>
        <ModelTransparencyStrip transparency={defaultAnalysis.transparency} className="mb-4" />

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          {/* Gráfico PD acumulada por horizonte */}
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3 xl:col-span-4">
            <div className="mb-2 flex items-center justify-between text-[11px]">
              <span className="font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                PD acumulada por horizonte
              </span>
              <div className="flex items-center gap-3 text-[10.5px] text-[var(--ink-secondary)]">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-[var(--brand-accent)]" />
                  Ley NY
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-[var(--signal-pos)]" />
                  Ley ARG
                </span>
              </div>
            </div>
            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={defaultAnalysis.termStructure} margin={{ top: 8, right: 12, bottom: 4, left: -8 }}>
                  <CartesianGrid stroke="var(--border-hairline)" strokeDasharray="3 3" />
                  <XAxis dataKey="label" tick={{ fill: "var(--ink-rail-muted)", fontSize: 11 }} stroke="var(--border-strong)" />
                  <YAxis
                    domain={[0, 100]}
                    tick={{ fill: "var(--ink-rail-muted)", fontSize: 11 }}
                    stroke="var(--border-strong)"
                    tickFormatter={(v: number) => `${v}%`}
                  />
                  <Tooltip
                    contentStyle={{
                      background: "var(--surface-elevated)",
                      border: "1px solid var(--border-hairline)",
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                    formatter={(val) => [`${formatNumberAR(Number(val), 1)}%`, ""]}
                  />
                  <Line type="monotone" dataKey="pdNyPct" name="Ley NY" stroke="var(--brand-accent)" strokeWidth={2.2} dot={{ r: 3 }} isAnimationActive={false} />
                  <Line type="monotone" dataKey="pdArgPct" name="Ley ARG" stroke="var(--signal-pos)" strokeWidth={2.2} dot={{ r: 3 }} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Tabla detallada por bono */}
          <div className="overflow-x-auto xl:col-span-8">
            <table className="w-full min-w-[480px] border-collapse text-[11px]">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                  <th className="py-2 pl-2 pr-1 text-left">Bono</th>
                  <th className="px-1.5 py-2 text-right">Ley</th>
                  <th className="px-1.5 py-2 text-right">Vto (a)</th>
                  <th className="px-1.5 py-2 text-right">λ anual</th>
                  <th className="px-1.5 py-2 text-right">PD 1A</th>
                  <th className="px-1.5 py-2 text-right">PD 3A</th>
                  <th className="px-1.5 py-2 text-right">PD 5A</th>
                  <th className="px-1.5 py-2 text-right">PD vto.</th>
                  <th className="py-2 pl-1.5 pr-2 text-right" title="Recupero implícito usando λ de referencia">
                    R impl.
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {defaultAnalysis.rows.map((r) => (
                  <tr
                    key={r.ticker}
                    className="cursor-pointer hover:bg-[var(--surface-subtle)]"
                    onClick={() => onSelectBond(r.ticker)}
                  >
                    <td className="py-1.5 pl-2 pr-1 font-bold text-[var(--ink-primary)]">{r.quoteTicker}</td>
                    <td className="px-1.5 py-1.5 text-right text-[var(--ink-secondary)]">{r.law}</td>
                    <td className="px-1.5 py-1.5 text-right text-[var(--ink-secondary)]">{formatNumberAR(r.maturityYears, 1)}</td>
                    <td className="px-1.5 py-1.5 text-right font-semibold text-[var(--brand-accent)]">{formatPct(r.annualHazardPct, 2)}</td>
                    <td className="px-1.5 py-1.5 text-right text-[var(--ink-primary)]">{formatPct(r.pd1yPct, 1)}</td>
                    <td className="px-1.5 py-1.5 text-right text-[var(--ink-primary)]">{formatPct(r.pd3yPct, 1)}</td>
                    <td className="px-1.5 py-1.5 text-right text-[var(--ink-primary)]">{formatPct(r.pd5yPct, 1)}</td>
                    <td className="px-1.5 py-1.5 text-right text-[var(--ink-secondary)]">{formatPct(r.pdToMaturityPct, 1)}</td>
                    <td className="py-1.5 pl-1.5 pr-2 text-right font-semibold text-[var(--ink-primary)]">
                      {formatPct(r.impliedRecoveryPct, 1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Comparables emergentes y ratings de referencia */}
      <section id="em-comparables-section" className={cardClass}>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              Comparables soberanos emergentes y anclas por rating
            </h3>
            <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
              {emComparablesData.asOfLabel}. Referencia para dimensionar a qué TIR podrían comprimir los soberanos si sube la nota.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 font-mono text-[11px] tabular-nums">
            <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1 text-[var(--ink-primary)]">
              ARG NY med.: <strong>{formatPct(argMedianNyTir, 2)}</strong>
            </span>
            <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1 text-[var(--ink-primary)]">
              ARG Local med.: <strong>{formatPct(argMedianArgTir, 2)}</strong>
            </span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[660px] border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                <th className="py-2 pl-3 pr-2 text-left">País</th>
                <th className="px-2 py-2 text-left">Rating</th>
                <th className={th}>EMBI ref.</th>
                <th className={th}>TIR 5A</th>
                <th className={th}>TIR 10A</th>
                <th className={th}>Spread ARG NY vs 5A</th>
                <th className="py-2 pl-3 pr-2 text-left">Nota</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] tabular-nums">
              {emComparablesData.peers.map((peer) => {
                const spreadBps =
                  argMedianNyTir !== null
                    ? Math.round((argMedianNyTir - peer.yield5yPct) * 100)
                    : null;
                return (
                  <tr key={peer.country} className="hover:bg-[var(--surface-subtle)]">
                    <td className="py-2 pl-3 pr-2 font-semibold text-[var(--ink-primary)]">{peer.country}</td>
                    <td className="px-2 py-2 font-mono text-[var(--brand-accent)]">{peer.rating}</td>
                    <td className="px-2 py-2 text-right font-mono text-[var(--ink-secondary)]">{formatNumberAR(peer.embiBps, 0)} pb</td>
                    <td className="px-2 py-2 text-right font-mono text-[var(--ink-primary)]">{formatPct(peer.yield5yPct, 1)}</td>
                    <td className="px-2 py-2 text-right font-mono text-[var(--ink-secondary)]">{formatPct(peer.yield10yPct, 1)}</td>
                    <td className={`px-2 py-2 text-right font-mono font-semibold ${spreadBps === null ? "text-[var(--ink-rail-muted)]" : spreadBps >= 0 ? "text-[var(--brand-accent)]" : "text-[var(--signal-pos)]"}`}>
                      {spreadBps !== null ? `${spreadBps > 0 ? "+" : ""}${formatNumberAR(spreadBps, 0)} pb` : "—"}
                    </td>
                    <td className="py-2 pl-3 pr-2 text-[11px] text-[var(--ink-secondary)]">{peer.note}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Caución tomadora
// ---------------------------------------------------------------------------

export function LeveragePanel({
  valuations,
  caucion7dTna,
  caucion30dTna,
  caucionSource = null,
}: {
  valuations: BondValuation[];
  caucion7dTna: number | null;
  caucion30dTna: number | null;
  caucionSource?: CaucionRates["source"] | null;
}) {
  const assets = useMemo(
    () =>
      valuations
        .filter((v) => v.bond.type === "FIXED" && !v.isAnomalousQuote && v.impliedTEA !== null && v.daysToMaturity >= 15)
        .sort((a, b) => a.daysToMaturity - b.daysToMaturity),
    [valuations]
  );
  const [assetTicker, setAssetTicker] = useState<string>("");
  const selected = assets.find((v) => v.bond.ticker === assetTicker) ?? assets[assets.length - 1] ?? null;
  const [manualTea, setManualTea] = useState<number | undefined>(undefined);
  const assetTeaPct = manualTea ?? selected?.impliedTEA ?? 30;

  const [equity, setEquity] = useState<number>(DEFAULT_LEVERAGE.equity);
  const [leverage, setLeverage] = useState<number>(DEFAULT_LEVERAGE.leverage);
  const [days, setDays] = useState<number>(DEFAULT_LEVERAGE.days);
  const [brokerTnaPct, setBrokerTnaPct] = useState<number>(DEFAULT_LEVERAGE.brokerTnaPct);
  const [haircutFactor, setHaircutFactor] = useState<number>(DEFAULT_LEVERAGE.haircutFactor);
  const defaultCaucion = (days >= 20 ? caucion30dTna : caucion7dTna) ?? caucion7dTna ?? caucion30dTna ?? 22;
  const [caucionOverride, setCaucionOverride] = useState<number | undefined>(undefined);
  const caucionTnaPct = caucionOverride ?? defaultCaucion;
  const takerMarginPct = useCaucionTakerMargin();

  const inputs = {
    equity,
    leverage,
    assetTeaPct,
    caucionTnaPct,
    takerMarginPct,
    brokerTnaPct,
    guaranteeFeePct30d: DEFAULT_LEVERAGE.guaranteeFeePct30d,
    days,
    haircutFactor,
  };
  const res = computeLeverage(inputs);
  const grid = leverageGrid(inputs);

  return (
    <section className={cardClass}>
      <div className="mb-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
          Apalancamiento con caución tomadora
        </h3>
        <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
          Tomar caución para comprar más del activo solo suma si su TEA supera el costo financiero total.
          El riesgo real no es solo la caída de precios: BYMA puede recortar aforos en picos de volatilidad.
          Solo para cuentas sofisticadas y con liquidez fuera de garantía.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4 lg:grid-cols-9">
        <label className="col-span-2 space-y-1">
          <span className="text-[10px] uppercase text-[var(--ink-muted)]">Activo</span>
          <select
            value={selected?.bond.ticker ?? ""}
            onChange={(e) => {
              setAssetTicker(e.target.value);
              setManualTea(undefined);
            }}
            className="w-full rounded border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-1.5 py-1 font-mono text-xs"
            aria-label="Activo a apalancar"
          >
            {assets.map((v) => (
              <option key={v.bond.ticker} value={v.bond.ticker}>
                {v.quoteTicker} · {formatPct(v.impliedTEA, 1)} TEA
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-[var(--ink-muted)]">TEA activo</span>
          <NumericInput value={assetTeaPct} onChange={setManualTea} decimals={2} suffix="%" ariaLabel="TEA del activo" />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-[var(--ink-muted)]">Capital propio</span>
          <NumericInput value={equity} onChange={(v) => v !== undefined && v > 0 && setEquity(v)} decimals={0} ariaLabel="Capital propio" />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-[var(--ink-muted)]">Apalancamiento</span>
          <NumericInput value={leverage} onChange={(v) => v !== undefined && v >= 1 && setLeverage(v)} decimals={2} suffix="x" ariaLabel="Apalancamiento" />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-[var(--ink-muted)]">Plazo (días)</span>
          <NumericInput value={days} onChange={(v) => v !== undefined && v >= 1 && setDays(Math.round(v))} decimals={0} ariaLabel="Plazo de la caución" />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-[var(--ink-muted)]">Colocadora TNA</span>
          <NumericInput value={caucionTnaPct} onChange={setCaucionOverride} decimals={2} suffix="%" ariaLabel="Caución colocadora TNA" />
        </label>
        <CaucionTakerMarginField value={takerMarginPct} />
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-[var(--ink-muted)]">Comisión ALyC</span>
          <NumericInput value={brokerTnaPct} onChange={(v) => v !== undefined && setBrokerTnaPct(v)} decimals={2} suffix="% TNA" ariaLabel="Comisión del ALyC" />
        </label>
      </div>
      <CaucionTakerBreakdown
        placementTnaPct={caucionTnaPct}
        takerMarginPct={takerMarginPct}
        source={caucionOverride === undefined ? caucionSource : null}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-muted)]">
        <span>Aforo</span>
        {AFORO_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setHaircutFactor(p.factor)}
            className={`rounded-md border px-2 py-0.5 font-semibold cursor-pointer ${
              Math.abs(haircutFactor - p.factor) < 1e-6 ? "border-[var(--brand-accent)] bg-[var(--brand-soft)] text-[var(--brand-accent)]" : "border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-muted)]"
            }`}
          >
            {p.label} ({formatPct(p.factor * 100, 0)})
          </button>
        ))}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-5">
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
          <div className="text-[10px] uppercase text-[var(--ink-muted)]">CFT</div>
          <div className="mt-0.5 font-mono text-base font-bold text-[var(--ink-primary)]">{formatPct(res.cftTnaPct, 2)} TNA</div>
        </div>
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
          <div className="text-[10px] uppercase text-[var(--ink-muted)]">Spread vs CFT</div>
          <div className={`mt-0.5 font-mono text-base font-bold ${tone(res.carrySpreadPct)}`}>
            {formatPct(res.carrySpreadPct, 2, true)}
          </div>
        </div>
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
          <div className="text-[10px] uppercase text-[var(--ink-muted)]">Rinde apalancado</div>
          <div className={`mt-0.5 font-mono text-base font-bold ${tone(res.roeTeaPct - res.unleveredTeaPct)}`}>
            {formatPct(res.roeTeaPct, 2)} TEA
          </div>
          <div className="font-mono text-[10px] text-[var(--ink-muted)]">sin apalancar {formatPct(res.unleveredTeaPct, 2)}</div>
        </div>
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
          <div className="text-[10px] uppercase text-[var(--ink-muted)]">Distancia a margin call</div>
          <div className={`mt-0.5 font-mono text-base font-bold ${res.immediateCall ? "text-rose-700" : "text-[var(--ink-primary)]"}`}>
            {res.marginCallDropPct === null ? "Sin deuda" : res.immediateCall ? "Ya en margin call" : `−${formatNumberAR(res.marginCallDropPct, 2)}%`}
          </div>
        </div>
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
          <div className="text-[10px] uppercase text-[var(--ink-muted)]">Con aforo −10 pts</div>
          <div
            className={`mt-0.5 font-mono text-base font-bold ${
              res.marginCallDropStressPct !== null && res.marginCallDropStressPct <= 0 ? "text-rose-700" : "text-amber-800"
            }`}
          >
            {res.marginCallDropStressPct === null
              ? "—"
              : res.marginCallDropStressPct <= 0
                ? "Margin call inmediato"
                : `−${formatNumberAR(res.marginCallDropStressPct, 2)}%`}
          </div>
        </div>
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              <th className="py-2 pl-3 pr-2 text-left">Apalancamiento</th>
              <th className={th}>Deuda</th>
              <th className={th}>Rinde (TEA)</th>
              <th className={th}>Margin call</th>
              <th className="py-2 pl-2 pr-3 text-right">Con aforo −10</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
            {grid.map((g) => (
              <tr key={g.leverage} className={Math.abs(g.leverage - leverage) < 1e-6 ? "bg-indigo-50/40" : ""}>
                <td className="py-2 pl-3 pr-2 font-bold text-[var(--ink-primary)]">{formatNumberAR(g.leverage, 2)}x</td>
                <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">{formatMoney(g.borrowed, "ARS")}</td>
                <td className={`px-2 py-2 text-right font-semibold ${tone(g.roeTeaPct - g.unleveredTeaPct)}`}>{formatPct(g.roeTeaPct, 2)}</td>
                <td className={`px-2 py-2 text-right ${g.immediateCall ? "text-rose-700 font-semibold" : "text-[var(--ink-secondary)]"}`}>
                  {g.marginCallDropPct === null ? "—" : g.immediateCall ? "inmediato" : `−${formatNumberAR(g.marginCallDropPct, 1)}%`}
                </td>
                <td
                  className={`py-2 pl-2 pr-3 text-right ${g.marginCallDropStressPct !== null && g.marginCallDropStressPct <= 0 ? "text-rose-700 font-semibold" : "text-[var(--ink-secondary)]"}`}
                >
                  {g.marginCallDropStressPct === null
                    ? "—"
                    : g.marginCallDropStressPct <= 0
                      ? "inmediato"
                      : `−${formatNumberAR(g.marginCallDropStressPct, 1)}%`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-[11px] text-[var(--ink-muted)]">
          Gasto de garantías 0,045% cada 30 días e IVA sobre comisión y gastos incluidos en el CFT. Riesgos:
          liquidación forzosa en mínimos, saltos de tasa de caución a fin de mes o en licitaciones y cupos
          máximos por especie.
        </p>
      </div>
    </section>
  );
}
