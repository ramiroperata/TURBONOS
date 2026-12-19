"use client";

import { useMemo, useState } from "react";
import type { BondValuation, CostProfileId, SwitchSimulationResult } from "@/types/turbonos";
import { COST_PROFILES, oneWayCostBps } from "@/engine/executionEngine";
import { formatNumberAR, formatPct } from "@/lib/format";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { isArgBusinessDay, isArgHoliday } from "@/lib/calendarAR";
import {
  buildPreTradeChecklist,
  calendarDaysToNextBusinessDay,
  computeCiVs24,
  type ChecklistStatus,
  type SignalStatus,
  type StrategySignal,
} from "@/engine/decisionEngine";
import { NumericInput } from "./NumericInput";

const cardClass =
  "rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]";

const STATUS_STYLE: Record<SignalStatus, { dot: string; label: string; chip: string }> = {
  go: { dot: "bg-emerald-500", label: "Activa", chip: "border-emerald-200 bg-emerald-50 text-emerald-800" },
  watch: { dot: "bg-amber-400", label: "Vigilar", chip: "border-amber-200 bg-amber-50 text-amber-800" },
  off: { dot: "bg-slate-300", label: "No aplica", chip: "border-slate-200 bg-slate-50 text-slate-500" },
  nodata: { dot: "bg-slate-200", label: "Sin datos", chip: "border-slate-200 bg-white text-slate-400" },
};

const STATUS_ORDER: Record<SignalStatus, number> = { go: 0, watch: 1, off: 2, nodata: 3 };

// ---------------------------------------------------------------------------
// Semáforo
// ---------------------------------------------------------------------------

export function StrategySignalsBoard({ signals }: { signals: StrategySignal[] }) {
  const sorted = [...signals].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
  const active = signals.filter((s) => s.status === "go").length;
  const watch = signals.filter((s) => s.status === "watch").length;

  return (
    <section className={cardClass}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
            Semáforo de estrategias
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Cada estrategia con su ratio gatillo calculado en vivo. {active} activas y {watch} para
            vigilar. Es una guía para decidir qué mirar, no una recomendación de inversión.
          </p>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {sorted.map((s) => {
          const st = STATUS_STYLE[s.status];
          return (
            <article
              key={s.id}
              className={`rounded-lg border p-3 ${s.status === "go" ? "border-emerald-200 bg-emerald-50/30" : s.status === "watch" ? "border-amber-200 bg-amber-50/30" : "border-slate-200 bg-white"}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${st.dot}`} />
                  <h4 className="text-xs font-bold text-slate-900">{s.name}</h4>
                </div>
                <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${st.chip}`}>
                  {st.label}
                </span>
              </div>
              <div className="mt-1.5 font-mono text-[11px] text-slate-800">{s.metric}</div>
              <p className="mt-1 text-[11px] text-slate-600">{s.action}</p>
              <div className="mt-2 grid grid-cols-1 gap-0.5 text-[10px] text-slate-400">
                <span>
                  <strong className="font-semibold text-slate-500">Gatillo:</strong> {s.trigger}
                </span>
                <span>
                  <strong className="font-semibold text-slate-500">Horizonte:</strong> {s.horizon} ·{" "}
                  <strong className="font-semibold text-slate-500">Riesgo:</strong> {s.risk}
                </span>
              </div>
              <div className="mt-1 text-[10px] uppercase tracking-wider text-slate-300">{s.family}</div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Checklist pre-operación
// ---------------------------------------------------------------------------

const CHECK_STYLE: Record<ChecklistStatus, { icon: string; tone: string }> = {
  ok: { icon: "✓", tone: "text-emerald-700 bg-emerald-50 border-emerald-200" },
  warn: { icon: "!", tone: "text-amber-800 bg-amber-50 border-amber-200" },
  fail: { icon: "✕", tone: "text-rose-700 bg-rose-50 border-rose-200" },
  manual: { icon: "?", tone: "text-slate-600 bg-slate-50 border-slate-200" },
};

export function PreTradeChecklist({
  result,
  sellVal,
  buyVal,
  canjePct,
}: {
  result: SwitchSimulationResult;
  sellVal: BondValuation;
  buyVal: BondValuation;
  canjePct: number | null;
}) {
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  const items = useMemo(
    () =>
      buildPreTradeChecklist({
        result,
        sellVal,
        buyVal,
        canjePct,
        isHoliday: isArgHoliday(getTodayBuenosAiresISO()),
      }),
    [result, sellVal, buyVal, canjePct]
  );

  const fails = items.filter((i) => i.status === "fail").length;
  const warns = items.filter((i) => i.status === "warn").length;
  const pendingManual = items.filter((i) => i.status === "manual" && !confirmed[i.id]).length;

  const verdict =
    fails > 0
      ? { text: `${fails} bloqueante${fails > 1 ? "s" : ""}: no ejecutar así`, tone: "text-rose-700" }
      : warns > 0 || pendingManual > 0
        ? {
            text: `${warns} advertencia${warns === 1 ? "" : "s"} y ${pendingManual} verificación${pendingManual === 1 ? "" : "es"} pendiente${pendingManual === 1 ? "" : "s"}`,
            tone: "text-amber-800",
          }
        : { text: "Todo verificado", tone: "text-emerald-700" };

  return (
    <section className={cardClass}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
            Checklist pre-operación
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Se revisa solo lo que la app puede medir; lo demás lo confirmás vos.
          </p>
        </div>
        <span className={`text-xs font-semibold ${verdict.tone}`}>{verdict.text}</span>
      </div>
      <ul className="space-y-2">
        {items.map((it) => {
          const st = CHECK_STYLE[it.status];
          const isConfirmed = it.status === "manual" && confirmed[it.id];
          return (
            <li key={it.id} className="flex items-start gap-2.5 text-xs">
              {it.status === "manual" ? (
                <input
                  type="checkbox"
                  checked={!!confirmed[it.id]}
                  onChange={(e) => setConfirmed((prev) => ({ ...prev, [it.id]: e.target.checked }))}
                  aria-label={it.question}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-emerald-600"
                />
              ) : (
                <span
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-bold ${st.tone}`}
                >
                  {st.icon}
                </span>
              )}
              <div>
                <div className={`font-semibold ${isConfirmed ? "text-slate-400 line-through" : "text-slate-800"}`}>
                  {it.question}
                </div>
                <div className="text-[11px] text-slate-500">{it.detail}</div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Contado Inmediato vs 24 hs
// ---------------------------------------------------------------------------

const COST_PRESETS: Array<{ id: string; label: string; costPerLegPct: number }> = [
  { id: "inst", label: "Institucional (Simultáneas)", costPerLegPct: 0.02 },
  ...(Object.entries(COST_PROFILES) as Array<[CostProfileId, (typeof COST_PROFILES)[CostProfileId]]>)
    .filter(([id]) => id !== "institucional")
    .map(([id, p]) => ({
      id,
      label: p.label,
      costPerLegPct: oneWayCostBps({ ...p, shortBorrowTnaPct: 0, shortHorizonDays: 1 }) / 100,
    })),
];

export function CiVs24Calculator({
  caucion1dTna,
  caucion7dTna,
  defaultCostPerLegPct = 0.02,
}: {
  caucion1dTna: number | null;
  caucion7dTna: number | null;
  /** Costo por punta del perfil de costos activo (en %). */
  defaultCostPerLegPct?: number;
}) {
  const todayISO = getTodayBuenosAiresISO();
  const autoDays = calendarDaysToNextBusinessDay(todayISO, isArgBusinessDay);
  const [priceCI, setPriceCI] = useState<number | undefined>(86970);
  const [price24, setPrice24] = useState<number | undefined>(87200);
  const [days, setDays] = useState<number | undefined>(autoDays);
  const [costPerLegPct, setCostPerLegPct] = useState<number>(
    Number(defaultCostPerLegPct.toFixed(4))
  );
  const defaultCaucion = caucion1dTna ?? caucion7dTna ?? null;
  const [caucionOverride, setCaucionOverride] = useState<number | undefined>(undefined);
  const caucionTna = caucionOverride ?? defaultCaucion;

  const res = useMemo(
    () =>
      priceCI && price24 && days
        ? computeCiVs24({ priceCI, price24, days, costPerLegPct, caucionTnaPct: caucionTna })
        : null,
    [priceCI, price24, days, costPerLegPct, caucionTna]
  );

  const presetRows = useMemo(
    () =>
      priceCI && price24 && days
        ? COST_PRESETS.map((p) => ({
            ...p,
            r: computeCiVs24({ priceCI, price24, days, costPerLegPct: p.costPerLegPct, caucionTnaPct: caucionTna }),
          }))
        : [],
    [priceCI, price24, days, caucionTna]
  );

  return (
    <section className={cardClass}>
      <div className="mb-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
          Arbitraje de plazos: Contado Inmediato vs 24 hs
        </h3>
        <p className="mt-0.5 text-[11px] text-slate-500">
          La diferencia de precio entre CI y 24 hs es una tasa de financiamiento. Si, neta de costos,
          supera a la caución del mismo plazo, conviene comprar CI y vender 24 hs. Cargá las puntas de
          tu pantalla: comprás CI al ask y vendés 24 hs al bid. CI cierra a las 16 hs. Los precios
          precargados son el ejemplo del AL30 del 18/12: reemplazalos.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-5">
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-slate-400">Precio CI (ask)</span>
          <NumericInput value={priceCI} onChange={setPriceCI} ariaLabel="Precio Contado Inmediato" />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-slate-400">Precio 24 hs (bid)</span>
          <NumericInput value={price24} onChange={setPrice24} ariaLabel="Precio 24 horas" />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-slate-400">Días corridos</span>
          <NumericInput value={days} onChange={setDays} decimals={0} min={1} ariaLabel="Días corridos" />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-slate-400">Caución TNA</span>
          <NumericInput
            value={caucionTna ?? undefined}
            onChange={setCaucionOverride}
            decimals={2}
            suffix="%"
            ariaLabel="Caución TNA"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-slate-400">Costo por punta</span>
          <NumericInput
            value={costPerLegPct}
            onChange={(v) => v !== undefined && setCostPerLegPct(v)}
            decimals={3}
            suffix="%"
            ariaLabel="Costo por punta"
          />
        </label>
      </div>

      {res && (
        <div className="mt-4 grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-4">
          <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
            <div className="text-[10px] uppercase text-slate-400">TNA bruta</div>
            <div className="mt-0.5 font-mono text-base font-bold text-slate-900">{formatPct(res.grossTnaPct, 2)}</div>
          </div>
          <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
            <div className="text-[10px] uppercase text-slate-400">TNA neta</div>
            <div className="mt-0.5 font-mono text-base font-bold text-slate-900">{formatPct(res.netTnaPct, 2)}</div>
          </div>
          <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
            <div className="text-[10px] uppercase text-slate-400">vs caución</div>
            <div
              className={`mt-0.5 font-mono text-base font-bold ${(res.spreadVsCaucionBps ?? 0) > 0 ? "text-emerald-700" : "text-rose-700"}`}
            >
              {res.spreadVsCaucionBps !== null
                ? `${res.spreadVsCaucionBps > 0 ? "+" : ""}${Math.round(res.spreadVsCaucionBps)} pb`
                : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
            <div className="text-[10px] uppercase text-slate-400">Qué hacer</div>
            <div className="mt-0.5 text-[11px] font-semibold text-slate-800">
              {res.direction === "buy_ci"
                ? "Comprar CI, vender 24 hs y fondear con caución"
                : res.direction === "sell_ci"
                  ? "Vender CI, recomprar 24 hs y colocar en caución"
                  : res.caucionTnaPct === null
                    ? "Cargá la caución"
                    : "No hay arbitraje después de costos"}
            </div>
          </div>
        </div>
      )}

      {presetRows.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-2 pl-3 pr-2 text-left">Perfil de costos</th>
                <th className="px-2 py-2 text-right">Costo/punta</th>
                <th className="px-2 py-2 text-right">TNA neta</th>
                <th className="py-2 pl-2 pr-3 text-right">vs caución</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {presetRows.map((p) => (
                <tr key={p.id}>
                  <td className="py-2 pl-3 pr-2 font-sans text-slate-700">{p.label}</td>
                  <td className="px-2 py-2 text-right text-slate-500">{formatNumberAR(p.costPerLegPct, 2)}%</td>
                  <td className="px-2 py-2 text-right text-slate-800">{formatPct(p.r?.netTnaPct ?? null, 2)}</td>
                  <td
                    className={`py-2 pl-2 pr-3 text-right font-semibold ${(p.r?.spreadVsCaucionBps ?? 0) > 0 ? "text-emerald-700" : "text-rose-700"}`}
                  >
                    {p.r?.spreadVsCaucionBps != null
                      ? `${p.r.spreadVsCaucionBps > 0 ? "+" : ""}${Math.round(p.r.spreadVsCaucionBps)} pb`
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-[11px] text-slate-400">
            El mismo arbitraje que le deja tasa a una mesa institucional puede perder plata con costos
            minoristas. Hoy {autoDays === 1 ? "es 1 día corrido" : `son ${autoDays} días corridos`} hasta T+1.
          </p>
        </div>
      )}
    </section>
  );
}
