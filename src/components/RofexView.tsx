"use client";

import { useMemo, useState } from "react";
import { RotateCcw } from "lucide-react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { BondValuation, RofexContractInput } from "@/types/turbonos";
import { computeRofexSyntheticComparison } from "@/engine/ecosystemEngine";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import { NumericInput } from "./NumericInput";

interface RofexViewProps {
  initialContracts: RofexContractInput[];
  spotA3500: number;
  valuations: BondValuation[];
  valuationDateISO: string;
  rofexSource: "live" | "reference";
  onSelectBond: (ticker: string) => void;
}

export function RofexView({
  initialContracts,
  spotA3500,
  valuations,
  valuationDateISO,
  rofexSource,
  onSelectBond,
}: RofexViewProps) {
  const [priceOverrides, setPriceOverrides] = useState<Record<string, number>>({});

  const contracts = useMemo(
    () =>
      initialContracts.map((c) => ({
        ...c,
        price: priceOverrides[c.symbol] ?? c.price,
      })),
    [initialContracts, priceOverrides]
  );

  const rows = useMemo(
    () =>
      computeRofexSyntheticComparison({
        contracts,
        spotA3500,
        valuations,
        valuationDateISO,
      }),
    [contracts, spotA3500, valuations, valuationDateISO]
  );

  const hasOverrides = Object.keys(priceOverrides).length > 0;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-violet-700">
                A3 / Matba-ROFEX · Sintético USD vs Dólar Linked
              </span>
              <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-slate-500">
                {rofexSource === "live" ? "En vivo" : "Ref. editable"}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              Compara tasa implícita del futuro contra spot A3500 (${formatNumberAR(spotA3500, 2)}), sintético (LECAP + venta futuro) y bono Dollar-Linked equivalente.
            </p>
          </div>

          {hasOverrides && (
            <button
              type="button"
              onClick={() => setPriceOverrides({})}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Restaurar futuros
            </button>
          )}
        </div>

        {rows.length > 0 ? (
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={rows} margin={{ top: 10, right: 16, left: -10, bottom: 2 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10, fill: "#475569", fontFamily: "var(--font-mono)" }}
                  tickLine={false}
                  axisLine={{ stroke: "#CBD5E1" }}
                />
                <YAxis
                  tick={{ fontSize: 10, fill: "#64748B", fontFamily: "var(--font-mono)" }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v: number) => `${formatNumberAR(v, 0)}%`}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const r = payload[0].payload as (typeof rows)[number];
                    return (
                      <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md font-mono tabular-nums space-y-0.5">
                        <div className="font-bold text-slate-900">
                          {r.symbol} · {r.daysToExpiry}d
                        </div>
                        <div className="flex justify-between gap-4 text-violet-700">
                          <span>Deval. Impl. TEA</span>
                          <span>{formatPct(r.impliedTeaPct, 2)}</span>
                        </div>
                        {r.syntheticUsdTirPct !== null && (
                          <div className="flex justify-between gap-4 text-[#0F4C81]">
                            <span>Sintético USD ({r.matchedArsTicker})</span>
                            <span>{formatPct(r.syntheticUsdTirPct, 2)}</span>
                          </div>
                        )}
                        {r.matchedDlUsdTirPct !== null && (
                          <div className="flex justify-between gap-4 text-amber-700">
                            <span>DL ({r.matchedDlTicker})</span>
                            <span>{formatPct(r.matchedDlUsdTirPct, 2)}</span>
                          </div>
                        )}
                      </div>
                    );
                  }}
                />
                <Bar
                  dataKey="impliedTeaPct"
                  name="Deval. Impl. TEA"
                  fill="#7C3AED"
                  fillOpacity={0.65}
                  radius={[3, 3, 0, 0]}
                  maxBarSize={30}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="syntheticUsdTirPct"
                  name="Sintético USD"
                  stroke="#0F4C81"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                  connectNulls
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="matchedDlUsdTirPct"
                  name="Dólar Linked"
                  stroke="#D97706"
                  strokeWidth={2}
                  strokeDasharray="4 3"
                  dot={{ r: 3 }}
                  connectNulls
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="py-8 text-center text-xs text-slate-400">
            Sin contratos futuros vigentes para comparar.
          </div>
        )}
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <table className="w-full min-w-[980px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              <th className="px-4 py-2.5">Símbolo</th>
              <th className="px-2 py-2.5 text-right">Vto.</th>
              <th className="px-2 py-2.5 text-right">Días</th>
              <th className="px-2 py-2.5 text-right">Futuro ($)</th>
              <th className="px-2 py-2.5 text-right">Deval. Dir.</th>
              <th className="px-2 py-2.5 text-right">TNA</th>
              <th className="px-2 py-2.5 text-right">TEA</th>
              <th className="px-2 py-2.5 text-right">LECAP Ref.</th>
              <th className="px-2 py-2.5 text-right">Sintético USD</th>
              <th className="px-2 py-2.5 text-right">DL Ref.</th>
              <th className="px-2 py-2.5 text-right">Arbitraje</th>
              <th className="px-4 py-2.5 text-center">Conviene</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
            {rows.map((r) => (
              <tr key={r.symbol} className="hover:bg-slate-50">
                <td className="px-4 py-2 font-bold text-slate-900">{r.symbol}</td>
                <td className="px-2 py-2 text-right text-slate-500">
                  {formatDateAR(r.expiryDate)}
                </td>
                <td className="px-2 py-2 text-right text-slate-500">
                  {r.daysToExpiry}
                </td>
                <td className="px-2 py-2 text-right w-28">
                  <NumericInput
                    value={r.futuresPrice}
                    decimals={0}
                    min={100}
                    highlighted={priceOverrides[r.symbol] !== undefined}
                    highlightTone="custom"
                    onChange={(val) => {
                      if (val !== undefined && val > 0) {
                        setPriceOverrides((prev) => ({ ...prev, [r.symbol]: val }));
                      }
                    }}
                    className="w-24 px-1.5 py-0.5 text-right text-xs font-semibold"
                    ariaLabel={`Precio futuro ${r.symbol}`}
                  />
                </td>
                <td className="px-2 py-2 text-right text-slate-700">
                  {formatPct(r.directDevalPct, 1)}
                </td>
                <td className="px-2 py-2 text-right text-slate-700">
                  {formatPct(r.impliedTnaPct, 1)}
                </td>
                <td className="px-2 py-2 text-right font-semibold text-violet-700">
                  {formatPct(r.impliedTeaPct, 1)}
                </td>
                <td className="px-2 py-2 text-right">
                  {r.matchedArsTicker ? (
                    <button
                      type="button"
                      onClick={() => onSelectBond(r.matchedArsTicker!)}
                      className="font-semibold text-[#0F4C81] hover:underline cursor-pointer"
                    >
                      {r.matchedArsTicker}
                    </button>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </td>
                <td className="px-2 py-2 text-right font-bold text-[#0F4C81]">
                  {formatPct(r.syntheticUsdTirPct, 2, true)}
                </td>
                <td className="px-2 py-2 text-right">
                  {r.matchedDlTicker ? (
                    <button
                      type="button"
                      onClick={() => onSelectBond(r.matchedDlTicker!)}
                      className="font-semibold text-amber-700 hover:underline cursor-pointer"
                    >
                      {r.matchedDlTicker} ({formatPct(r.matchedDlUsdTirPct, 1)})
                    </button>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </td>
                <td
                  className={`px-2 py-2 text-right font-semibold ${
                    (r.arbitrageBps ?? 0) > 25
                      ? "text-[#0F4C81]"
                      : (r.arbitrageBps ?? 0) < -25
                        ? "text-amber-700"
                        : "text-slate-500"
                  }`}
                >
                  {r.arbitrageBps !== null
                    ? `${r.arbitrageBps > 0 ? "+" : ""}${r.arbitrageBps} pb`
                    : "—"}
                </td>
                <td className="px-4 py-2 text-center">
                  {r.winner === "SYNTHETIC" ? (
                    <span className="rounded bg-[#0F4C81] px-1.5 py-0.5 text-[10px] font-bold text-white">
                      SINTÉTICO
                    </span>
                  ) : r.winner === "DL" ? (
                    <span className="rounded bg-amber-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      DL
                    </span>
                  ) : (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                      NEUTRO
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
