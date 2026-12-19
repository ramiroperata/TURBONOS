"use client";

import { useMemo, useState } from "react";
import type { BondValuation } from "@/types/turbonos";
import { formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import {
  DEFAULT_EXIT_YIELDS,
  DEFAULT_RESTRUCTURING,
  computeDistressedTable,
  type RestructuringTerms,
} from "@/engine/distressedEngine";
import {
  AFORO_PRESETS,
  DEFAULT_LEVERAGE,
  computeLeverage,
  leverageGrid,
} from "@/engine/leverageEngine";
import { NumericInput } from "./NumericInput";

const cardClass =
  "rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]";
const th = "px-2 py-2 text-right";

function tone(v: number | null): string {
  if (v === null) return "text-slate-400";
  if (v > 0.05) return "text-emerald-700";
  if (v < -0.05) return "text-rose-700";
  return "text-slate-600";
}

// ---------------------------------------------------------------------------
// Distressed: recupero ante un canje hipotético
// ---------------------------------------------------------------------------

export function DistressedPanel({
  valuations,
  onSelectBond,
}: {
  valuations: BondValuation[];
  onSelectBond: (ticker: string) => void;
}) {
  const [terms, setTerms] = useState<RestructuringTerms>(DEFAULT_RESTRUCTURING);
  const [exitYields, setExitYields] = useState<number[]>(DEFAULT_EXIT_YIELDS);

  const table = useMemo(
    () => computeDistressedTable(valuations, terms, exitYields),
    [valuations, terms, exitYields]
  );

  const setTerm = (k: keyof RestructuringTerms) => (v: number | undefined) => {
    if (v === undefined || !Number.isFinite(v)) return;
    setTerms((t) => ({ ...t, [k]: v }));
  };

  return (
    <section className={cardClass}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
            Escenario distressed: recupero ante un canje hipotético
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Si hubiera un default con aceleración, se negocia sobre el capital residual. El recupero es el
            valor de los bonos nuevos a la exit yield. Los bonos con menor precio por cada 100 de reclamo
            protegen mejor el capital. Escenario hipotético: no incluye lo cobrado antes del evento.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-500 sm:grid-cols-4">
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

      <div className="mb-3 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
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
        <span className="ml-2 font-mono text-slate-600">
          Recupero c/100 de reclamo:{" "}
          {table.recoveryPer100Claim.map((rv, i) => (
            <span key={i} className="mr-2">
              {formatPct(exitYields[i], 0)} → <strong>{formatNumberAR(rv, 2)}</strong>
            </span>
          ))}
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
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
          <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
            {table.rows.length === 0 ? (
              <tr>
                <td colSpan={4 + exitYields.length} className="py-4 text-center font-sans text-slate-400">
                  Sin soberanos con precio.
                </td>
              </tr>
            ) : (
              table.rows.map((r) => (
                <tr key={r.ticker} className="cursor-pointer hover:bg-slate-50" onClick={() => onSelectBond(r.ticker)}>
                  <td className="py-2 pl-3 pr-2 font-bold text-slate-900">{r.quoteTicker}</td>
                  <td className="px-2 py-2 text-right text-slate-700">{formatMoney(r.price, "USD")}</td>
                  <td className="px-2 py-2 text-right text-slate-500">{formatPct(r.claimPer100, 0)}</td>
                  <td className="px-2 py-2 text-right font-semibold text-slate-900">{formatNumberAR(r.pricePerClaim, 2)}</td>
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
  );
}

// ---------------------------------------------------------------------------
// Caución tomadora
// ---------------------------------------------------------------------------

export function LeveragePanel({
  valuations,
  caucion7dTna,
  caucion30dTna,
}: {
  valuations: BondValuation[];
  caucion7dTna: number | null;
  caucion30dTna: number | null;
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

  const inputs = {
    equity,
    leverage,
    assetTeaPct,
    caucionTnaPct,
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
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
          Apalancamiento con caución tomadora
        </h3>
        <p className="mt-0.5 text-[11px] text-slate-500">
          Tomar caución para comprar más del activo solo suma si su TEA supera el costo financiero total.
          El riesgo real no es solo la caída de precios: BYMA puede recortar aforos en picos de volatilidad.
          Solo para cuentas sofisticadas y con liquidez fuera de garantía.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4 lg:grid-cols-8">
        <label className="col-span-2 space-y-1">
          <span className="text-[10px] uppercase text-slate-400">Activo</span>
          <select
            value={selected?.bond.ticker ?? ""}
            onChange={(e) => {
              setAssetTicker(e.target.value);
              setManualTea(undefined);
            }}
            className="w-full rounded border border-slate-200 bg-white px-1.5 py-1 font-mono text-xs"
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
          <span className="text-[10px] uppercase text-slate-400">TEA activo</span>
          <NumericInput value={assetTeaPct} onChange={setManualTea} decimals={2} suffix="%" ariaLabel="TEA del activo" />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-slate-400">Capital propio</span>
          <NumericInput value={equity} onChange={(v) => v !== undefined && v > 0 && setEquity(v)} decimals={0} ariaLabel="Capital propio" />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-slate-400">Apalancamiento</span>
          <NumericInput value={leverage} onChange={(v) => v !== undefined && v >= 1 && setLeverage(v)} decimals={2} suffix="x" ariaLabel="Apalancamiento" />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-slate-400">Plazo (días)</span>
          <NumericInput value={days} onChange={(v) => v !== undefined && v >= 1 && setDays(Math.round(v))} decimals={0} ariaLabel="Plazo de la caución" />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-slate-400">Caución TNA</span>
          <NumericInput value={caucionTnaPct} onChange={setCaucionOverride} decimals={2} suffix="%" ariaLabel="Caución TNA" />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] uppercase text-slate-400">Comisión ALyC</span>
          <NumericInput value={brokerTnaPct} onChange={(v) => v !== undefined && setBrokerTnaPct(v)} decimals={2} suffix="% TNA" ariaLabel="Comisión del ALyC" />
        </label>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
        <span>Aforo</span>
        {AFORO_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setHaircutFactor(p.factor)}
            className={`rounded-md border px-2 py-0.5 font-semibold cursor-pointer ${
              Math.abs(haircutFactor - p.factor) < 1e-6 ? "border-indigo-300 bg-indigo-50 text-indigo-800" : "border-slate-200 bg-white text-slate-500"
            }`}
          >
            {p.label} ({formatPct(p.factor * 100, 0)})
          </button>
        ))}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-5">
        <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
          <div className="text-[10px] uppercase text-slate-400">CFT</div>
          <div className="mt-0.5 font-mono text-base font-bold text-slate-900">{formatPct(res.cftTnaPct, 2)} TNA</div>
        </div>
        <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
          <div className="text-[10px] uppercase text-slate-400">Spread vs CFT</div>
          <div className={`mt-0.5 font-mono text-base font-bold ${tone(res.carrySpreadPct)}`}>
            {formatPct(res.carrySpreadPct, 2, true)}
          </div>
        </div>
        <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
          <div className="text-[10px] uppercase text-slate-400">Rinde apalancado</div>
          <div className={`mt-0.5 font-mono text-base font-bold ${tone(res.roeTeaPct - res.unleveredTeaPct)}`}>
            {formatPct(res.roeTeaPct, 2)} TEA
          </div>
          <div className="font-mono text-[10px] text-slate-400">sin apalancar {formatPct(res.unleveredTeaPct, 2)}</div>
        </div>
        <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
          <div className="text-[10px] uppercase text-slate-400">Distancia a margin call</div>
          <div className={`mt-0.5 font-mono text-base font-bold ${res.immediateCall ? "text-rose-700" : "text-slate-900"}`}>
            {res.marginCallDropPct === null ? "Sin deuda" : res.immediateCall ? "Ya en margin call" : `−${formatNumberAR(res.marginCallDropPct, 2)}%`}
          </div>
        </div>
        <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
          <div className="text-[10px] uppercase text-slate-400">Con aforo −10 pts</div>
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
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              <th className="py-2 pl-3 pr-2 text-left">Apalancamiento</th>
              <th className={th}>Deuda</th>
              <th className={th}>Rinde (TEA)</th>
              <th className={th}>Margin call</th>
              <th className="py-2 pl-2 pr-3 text-right">Con aforo −10</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
            {grid.map((g) => (
              <tr key={g.leverage} className={Math.abs(g.leverage - leverage) < 1e-6 ? "bg-indigo-50/40" : ""}>
                <td className="py-2 pl-3 pr-2 font-bold text-slate-900">{formatNumberAR(g.leverage, 2)}x</td>
                <td className="px-2 py-2 text-right text-slate-600">{formatMoney(g.borrowed, "ARS")}</td>
                <td className={`px-2 py-2 text-right font-semibold ${tone(g.roeTeaPct - g.unleveredTeaPct)}`}>{formatPct(g.roeTeaPct, 2)}</td>
                <td className={`px-2 py-2 text-right ${g.immediateCall ? "text-rose-700 font-semibold" : "text-slate-700"}`}>
                  {g.marginCallDropPct === null ? "—" : g.immediateCall ? "inmediato" : `−${formatNumberAR(g.marginCallDropPct, 1)}%`}
                </td>
                <td
                  className={`py-2 pl-2 pr-3 text-right ${g.marginCallDropStressPct !== null && g.marginCallDropStressPct <= 0 ? "text-rose-700 font-semibold" : "text-slate-700"}`}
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
        <p className="mt-2 text-[11px] text-slate-400">
          Gasto de garantías 0,045% cada 30 días e IVA sobre comisión y gastos incluidos en el CFT. Riesgos:
          liquidación forzosa en mínimos, saltos de tasa de caución a fin de mes o en licitaciones y cupos
          máximos por especie.
        </p>
      </div>
    </section>
  );
}
