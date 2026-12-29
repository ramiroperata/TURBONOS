"use client";

import { useMemo, useState } from "react";
import {
  buildEquitySettlementDashboard,
  type EquitySettlementPairInput,
  type EquitySettlementRow,
} from "@/engine/equity/strategiesSettlement";
import type { EquitySettlementSpreadsResponse } from "@/lib/equity/settlementFeed";
import { formatCompactVolume, formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import type { EquityRow } from "@/types/equity";
import { OPTION_ON } from "../../segmented";
import { CARD, Stat, StatStrip, TableSkeleton, ThinTag, type EquitySession } from "../equityParts";

type UniverseFilter = "all" | "stocks" | "cedears";
type SortMode = "colocar" | "tomar" | "volume" | "mid";

const priceText = (v: number | null) =>
  v === null ? "—" : `$${formatNumberAR(v, v >= 1000 ? 0 : 2)}`;

const tnaText = (v: number | null) =>
  v === null || !Number.isFinite(v) ? "—" : `${formatNumberAR(v, 1)}%`;

function ppClass(v: number | null) {
  if (v === null || !Number.isFinite(v)) return "text-[var(--ink-muted)]";
  if (v >= 2) return "font-semibold text-[var(--signal-pos)]";
  if (v <= -5) return "text-[var(--signal-neg)]";
  return "text-[var(--ink-secondary)]";
}

function formatPp(v: number | null, suffix = "pp vs caución"): string {
  if (v === null || !Number.isFinite(v)) return "—";
  const sign = v > 0 ? "+" : "";
  return `${sign}${formatNumberAR(v, 1)} ${suffix}`;
}

export function SettlementSpreadsPanel({
  feed,
  isLoading,
  stockRows,
  cedearRows,
  session,
  caucionTnaPct,
  feeBps,
  onlyLiquid,
  onOpen,
}: {
  feed: EquitySettlementSpreadsResponse | null;
  isLoading: boolean;
  stockRows: readonly EquityRow[];
  cedearRows: readonly EquityRow[];
  session: EquitySession;
  caucionTnaPct: number | null;
  feeBps: number;
  onlyLiquid: boolean;
  onOpen: (symbol: string) => void;
}) {
  const [universe, setUniverse] = useState<UniverseFilter>("all");
  const [sortMode, setSortMode] = useState<SortMode>("colocar");

  const nameByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of stockRows) map.set(`stocks:${r.symbol}`, r.name);
    for (const r of cedearRows) map.set(`cedears:${r.symbol}`, r.name);
    return map;
  }, [stockRows, cedearRows]);

  const dashboard = useMemo(() => {
    const pairs: EquitySettlementPairInput[] = (feed?.pairs ?? []).map((p) => ({
      ...p,
      name: nameByKey.get(`${p.list}:${p.symbol}`) ?? p.symbol,
    }));
    return buildEquitySettlementDashboard({
      items: pairs,
      todayISO: session.iso,
      caucionTnaPct,
      feeBps,
      isTradingOnlyOverride: feed?.isTradingOnly,
    });
  }, [feed, nameByKey, session.iso, caucionTnaPct, feeBps]);

  const visibleRows = useMemo(() => {
    let list = dashboard.rows;
    if (onlyLiquid) list = list.filter((r) => r.isLiquid);
    if (universe !== "all") list = list.filter((r) => r.list === universe);

    const copy = [...list];
    const cleanRank = (r: EquitySettlementRow) => (r.hasCorporateCut || r.isOutlier ? 0 : 1);

    copy.sort((a, b) => {
      if (sortMode !== "volume") {
        const diff = cleanRank(b) - cleanRank(a);
        if (diff !== 0) return diff;
      }
      if (sortMode === "colocar") {
        const diff = (b.colocarTnaPct ?? -Infinity) - (a.colocarTnaPct ?? -Infinity);
        return diff !== 0 ? diff : b.ciVolumeArs - a.ciVolumeArs;
      }
      if (sortMode === "tomar") {
        const diff = (a.tomarTnaPct ?? Infinity) - (b.tomarTnaPct ?? Infinity);
        return diff !== 0 ? diff : b.ciVolumeArs - a.ciVolumeArs;
      }
      if (sortMode === "mid") {
        const diff = (b.midTnaPct ?? -Infinity) - (a.midTnaPct ?? -Infinity);
        return diff !== 0 ? diff : b.ciVolumeArs - a.ciVolumeArs;
      }
      return b.ciVolumeArs - a.ciVolumeArs;
    });

    return copy.slice(0, 80);
  }, [dashboard.rows, onlyLiquid, universe, sortMode]);

  if (isLoading && !feed) {
    return <TableSkeleton label="Cargando puntas CI y 24 hs desde BYMA Open Data" />;
  }

  return (
    <div className="space-y-3.5">
      <StatStrip label="Resumen de tasas implícitas CI vs 24 hs contra caución">
        <Stat
          label="Plazo CI → 24 hs"
          value={`${dashboard.settlementDays} ${dashboard.settlementDays === 1 ? "día" : "días"}`}
          hint={`${formatDateAR(dashboard.ciSettleISO)} → ${formatDateAR(dashboard.t24SettleISO)}`}
        />
        <Stat
          label="Caución ref. (TNA)"
          value={dashboard.caucionTnaPct === null ? "—" : `${formatNumberAR(dashboard.caucionTnaPct, 1)}%`}
          hint="Referencia 1 día BYMA"
        />
        <Stat
          label="Mediana implícita (mid)"
          value={tnaText(dashboard.medianMidTnaPct)}
          hint={`${dashboard.liquidCount} papeles líquidos`}
        />
        <Stat
          label="Mejor colocadora (neta)"
          value={
            dashboard.bestColocar
              ? `${dashboard.bestColocar.symbol} · ${tnaText(dashboard.bestColocar.colocarTnaPct)}`
              : "—"
          }
          hint={
            dashboard.bestColocar
              ? dashboard.bestColocar.colocarVsCaucionPp !== null
                ? formatPp(dashboard.bestColocar.colocarVsCaucionPp)
                : "ask CI → bid 24 hs"
              : "Sin puntas líquidas"
          }
        />
        <Stat
          label="Mejor tomadora (neta)"
          value={
            dashboard.bestTomar
              ? `${dashboard.bestTomar.symbol} · ${tnaText(dashboard.bestTomar.tomarTnaPct)}`
              : "—"
          }
          hint={
            dashboard.bestTomar
              ? dashboard.bestTomar.tomarSavingsVsCaucionPp !== null
                ? dashboard.bestTomar.tomarSavingsVsCaucionPp >= 0
                  ? `Ahorra ${formatNumberAR(dashboard.bestTomar.tomarSavingsVsCaucionPp, 1)} pp vs caución`
                  : `+${formatNumberAR(Math.abs(dashboard.bestTomar.tomarSavingsVsCaucionPp), 1)} pp sobre caución`
                : "bid CI → ask 24 hs"
              : "Sin puntas líquidas"
          }
        />
      </StatStrip>

      {dashboard.isTradingOnly && (
        <div className={`${CARD} border-[var(--signal-warn)] px-4 py-3 text-xs text-[var(--ink-secondary)]`}>
          Hoy es jornada de negociación sin liquidación bancaria: BYMA no opera contado inmediato ni caución. Los plazos vuelven a habilitarse el próximo día hábil.
        </div>
      )}

      {!dashboard.isTradingOnly && feed?.ciSession === "CLOSED" && session.isOpen && (
        <div className={`${CARD} border-[var(--signal-warn)] px-4 py-2.5 text-xs text-[var(--ink-secondary)]`}>
          Contado inmediato cerró a las 17:00 hs y 24 hs continúa hasta las 18:00 hs (BYMA Com. 19031). El diferencial mostrado compara el cierre de CI contra las puntas vivas de 24 hs.
        </div>
      )}

      {feed?.issue && (
        <div className={`${CARD} border-[var(--signal-warn)] px-4 py-2.5 text-xs text-[var(--ink-secondary)]`}>
          {feed.issue}
        </div>
      )}

      <section className={`${CARD} overflow-hidden`}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-3">
          <div>
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              Spread de plazos `CI` (T+0) vs `24 hs` (T+1) en acciones y CEDEARs
            </h3>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              Anualizado a {dashboard.settlementDays} {dashboard.settlementDays === 1 ? "día corrido" : "días corridos"} (base 365) descontando {formatNumberAR(feeBps / 100, 2)}% por pata.
              {dashboard.corporateCutCount > 0
                ? ` Se detectó corte ex-dividendo en ${dashboard.corporateCutCount} ${dashboard.corporateCutCount === 1 ? "especie" : "especies"} (excluida de los KPIs).`
                : ""}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1" role="group" aria-label="Universo plazos">
              {(
                [
                  { id: "all", label: "Todos" },
                  { id: "stocks", label: "Acciones AR" },
                  { id: "cedears", label: "CEDEARs" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setUniverse(opt.id)}
                  className={`min-h-7 cursor-pointer rounded-md border px-2 text-xs transition-colors ${
                    universe === opt.id
                      ? OPTION_ON
                      : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center gap-1" role="group" aria-label="Ordenar plazos">
              {(
                [
                  { id: "colocar", label: "Colocar" },
                  { id: "tomar", label: "Tomar" },
                  { id: "mid", label: "Mid TNA" },
                  { id: "volume", label: "Volumen CI" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSortMode(opt.id)}
                  className={`min-h-7 cursor-pointer rounded-md border px-2 text-xs transition-colors ${
                    sortMode === opt.id
                      ? OPTION_ON
                      : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {visibleRows.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
            {feed === null
              ? "No se pudo consultar BYMA Open Data para las puntas de CI y 24 hs."
              : "No hay papeles con puntas activas en CI y 24 hs para el filtro seleccionado."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="px-3 py-2 text-left font-semibold">Papel</th>
                  <th className="px-2 py-2 text-right font-semibold">CI (Bid / Ask)</th>
                  <th className="px-2 py-2 text-right font-semibold">24 hs (Bid / Ask)</th>
                  <th className="px-2 py-2 text-right font-semibold">Mid impl. TNA</th>
                  <th className="px-2 py-2 text-right font-semibold">Colocar (ask CI → bid 24h)</th>
                  <th className="px-2 py-2 text-right font-semibold">Tomar (bid CI → ask 24h)</th>
                  <th className="px-3 py-2 text-right font-semibold">Vol. CI ARS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {visibleRows.map((r) => (
                  <tr
                    key={`${r.list}:${r.symbol}`}
                    onClick={() => onOpen(r.symbol)}
                    className="cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]"
                  >
                    <td className="px-3 py-2 font-sans">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-[var(--ink-primary)]">{r.symbol}</span>
                        <span className="rounded bg-[var(--surface-muted)] px-1 py-0.5 text-[0.625rem] text-[var(--ink-muted)]">
                          {r.list === "stocks" ? (r.isLeader ? "Líder" : "General") : "CEDEAR"}
                        </span>
                        {r.hasCorporateCut && (
                          <span
                            title="Caída alineada con el ajuste de cierre anterior entre CI y 24 hs: corresponde a corte de dividendo o evento corporativo, no a tasa de financiamiento."
                            className="rounded border border-[var(--signal-warn)] px-1 py-0.5 text-[0.625rem] font-medium text-[var(--signal-warn)]"
                          >
                            Corte ex-div {r.corporateCutPct !== null ? formatPct(r.corporateCutPct, 1) : ""}
                          </span>
                        )}
                        {!r.isLiquid && <ThinTag />}
                      </div>
                      <span className="block max-w-[11rem] truncate text-[0.6875rem] text-[var(--ink-muted)]">
                        {r.name}
                      </span>
                    </td>
                    <td className="px-2 py-2 text-right">
                      <div className="text-[var(--ink-primary)]">
                        {priceText(r.ciBid)} / {priceText(r.ciAsk)}
                      </div>
                      <div className="text-[0.6875rem] text-[var(--ink-muted)]">
                        {r.ciSpreadPct === null ? "sin puntas" : `spr ${formatPct(r.ciSpreadPct, 2)}`}
                      </div>
                    </td>
                    <td className="px-2 py-2 text-right">
                      <div className="text-[var(--ink-primary)]">
                        {priceText(r.t24Bid)} / {priceText(r.t24Ask)}
                      </div>
                      <div className="text-[0.6875rem] text-[var(--ink-muted)]">
                        {r.t24SpreadPct === null ? "sin puntas" : `spr ${formatPct(r.t24SpreadPct, 2)}`}
                      </div>
                    </td>
                    <td className="px-2 py-2 text-right">
                      <div className="text-[var(--ink-primary)]">
                        {r.hasCorporateCut ? "—" : tnaText(r.midTnaPct)}
                      </div>
                      <div className="text-[0.6875rem] text-[var(--ink-muted)]">
                        {r.midSpreadPct === null ? "—" : formatPct(r.midSpreadPct, 2, true)}
                      </div>
                    </td>
                    <td className="px-2 py-2 text-right">
                      <div className={ppClass(r.colocarVsCaucionPp)}>
                        {r.hasCorporateCut ? "Corte ex-div" : tnaText(r.colocarTnaPct)}
                      </div>
                      <div className="text-[0.6875rem] text-[var(--ink-muted)]">
                        {r.hasCorporateCut
                          ? "no es tasa"
                          : r.colocarVsCaucionPp !== null
                            ? formatPp(r.colocarVsCaucionPp, "pp")
                            : r.colocarMaxArs !== null
                              ? `punta $${formatCompactVolume(r.colocarMaxArs)}`
                              : "sin puntas"}
                        {!r.hasCorporateCut && r.colocarVsCaucionPp !== null && r.colocarMaxArs !== null
                          ? ` · $${formatCompactVolume(r.colocarMaxArs)}`
                          : ""}
                      </div>
                    </td>
                    <td className="px-2 py-2 text-right">
                      <div className={ppClass(r.tomarSavingsVsCaucionPp)}>
                        {r.hasCorporateCut ? "Corte ex-div" : tnaText(r.tomarTnaPct)}
                      </div>
                      <div className="text-[0.6875rem] text-[var(--ink-muted)]">
                        {r.hasCorporateCut
                          ? "no es tasa"
                          : r.tomarSavingsVsCaucionPp !== null
                            ? `${r.tomarSavingsVsCaucionPp >= 0 ? "ahorra " : "+"}${formatNumberAR(Math.abs(r.tomarSavingsVsCaucionPp), 1)} pp`
                            : r.tomarMaxArs !== null
                              ? `punta $${formatCompactVolume(r.tomarMaxArs)}`
                              : "sin puntas"}
                        {!r.hasCorporateCut && r.tomarSavingsVsCaucionPp !== null && r.tomarMaxArs !== null
                          ? ` · $${formatCompactVolume(r.tomarMaxArs)}`
                          : ""}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right text-[var(--ink-secondary)]">
                      {r.ciVolumeArs > 0 ? `$${formatCompactVolume(r.ciVolumeArs)}` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
