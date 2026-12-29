"use client";

import { useMemo, useState } from "react";
import {
  buildArbitrageDashboard,
  type ParityArbitrageInput,
  type SpeciesArbitrageInput,
} from "@/engine/equity/strategiesArbitrage";
import { STOCKS_WITH_ADR } from "@/lib/equity/catalog";
import { cedearRatio, newYorkSymbol } from "@/lib/equity/cedears";
import { useEquitySettlementSpreads } from "@/lib/equity/useCompany";
import type { EquityMarket } from "@/lib/equity/useEquityMarket";
import { formatCompactVolume, formatNumberAR, formatPct } from "@/lib/format";
import type { EquityRow } from "@/types/equity";
import { OPTION_ON, SEGMENT_ON } from "../../segmented";
import { CARD, Stat, StatStrip, TableSkeleton, ThinTag, type EquitySession } from "../equityParts";
import { SettlementSpreadsPanel } from "./SettlementSpreadsPanel";

type ArbView = "species" | "parity" | "plazos";
const FEE_PRESETS = [0, 10, 25, 50, 80] as const;

const fxText = (v: number | null) => (v === null ? "—" : `$${formatNumberAR(v, 1)}`);

function edgeClass(v: number | null) {
  if (v === null || !Number.isFinite(v)) return "text-[var(--ink-muted)]";
  if (v >= 0.3) return "font-semibold text-[var(--signal-pos)]";
  if (v <= -0.3) return "text-[var(--signal-neg)]";
  return "text-[var(--ink-secondary)]";
}

export function ArbitrageTab({
  stocks,
  cedears,
  stockRows,
  cedearRows,
  fx,
  session,
  caucionTnaPct = null,
  onOpen,
}: {
  stocks: EquityMarket;
  cedears: EquityMarket;
  stockRows: readonly EquityRow[];
  cedearRows: readonly EquityRow[];
  fx: { mep: number | null; ccl: number | null };
  session: EquitySession;
  caucionTnaPct?: number | null;
  onOpen: (symbol: string) => void;
}) {
  const [view, setView] = useState<ArbView>("species");
  const [feeBps, setFeeBps] = useState<number>(50);
  const [onlyLiquid, setOnlyLiquid] = useState(true);
  const [parityFilter, setParityFilter] = useState<"all" | "stocks" | "cedears">("all");
  const settlementFeed = useEquitySettlementSpreads(view === "plazos");

  const sessionState = session.isOpen ? "OPEN" : "CLOSED";

  const dashboard = useMemo(() => {
    const speciesInputs: SpeciesArbitrageInput[] = [];
    const cedearPanel = cedears.panel;
    if (cedearPanel) {
      const bySym = new Map(cedearRows.map((r) => [r.symbol, r]));
      for (const [symbol, species] of Object.entries(cedearPanel.dollarSpecies)) {
        const quote = cedearPanel.quotes[symbol];
        if (!quote) continue;
        const row = bySym.get(symbol);
        speciesInputs.push({
          symbol,
          name: row?.name ?? symbol,
          ars: { last: quote.last, bid: quote.bid, ask: quote.ask, operations: quote.operations },
          mep: species.mep,
          ccl: species.ccl,
          medianUsd: row?.normalUsd ?? null,
          isThin: row?.isThin ?? false,
        });
      }
    }

    const parityInputs: ParityArbitrageInput[] = [];
    if (stocks.panel) {
      const byStock = new Map(stockRows.map((r) => [r.symbol, r]));
      for (const item of STOCKS_WITH_ADR) {
        if (!item.adr) continue;
        const row = byStock.get(item.ticker);
        const quote = stocks.panel.quotes[item.ticker];
        const ny = stocks.panel.newYork[item.adr.symbol];
        if (!quote || !ny?.last) continue;
        parityInputs.push({
          list: "stocks",
          symbol: item.ticker,
          name: row?.name ?? item.company,
          usSymbol: item.adr.symbol,
          ratio: item.adr.ratio,
          arsLast: quote.last,
          arsBid: quote.bid,
          arsAsk: quote.ask,
          nyLast: ny.last,
          operations: quote.operations,
          medianUsd: row?.normalUsd ?? null,
          isThin: row?.isThin ?? false,
          priceDate: row?.priceDate ?? null,
        });
      }
    }
    if (cedearPanel) {
      for (const row of cedearRows) {
        const usSym = newYorkSymbol(row.symbol);
        if (!usSym) continue;
        const ny = cedearPanel.newYork[usSym];
        const ratio = cedearRatio(row.symbol, session.iso)?.ratio ?? null;
        const quote = cedearPanel.quotes[row.symbol];
        if (!quote || !ny?.last || !ratio) continue;
        parityInputs.push({
          list: "cedears",
          symbol: row.symbol,
          name: row.name,
          usSymbol: usSym,
          ratio,
          arsLast: quote.last,
          arsBid: quote.bid,
          arsAsk: quote.ask,
          nyLast: ny.last,
          operations: quote.operations,
          medianUsd: row.normalUsd,
          isThin: row.isThin,
          priceDate: row.priceDate,
        });
      }
    }

    return buildArbitrageDashboard({
      species: speciesInputs,
      parity: parityInputs,
      bondMep: fx.mep,
      bondCcl: fx.ccl,
      session: sessionState,
      feeBps,
    });
  }, [stocks.panel, cedears.panel, stockRows, cedearRows, fx.mep, fx.ccl, session.iso, sessionState, feeBps]);

  const isLoading = (stocks.panelStatus === "loading" && !stocks.panel) || (cedears.panelStatus === "loading" && !cedears.panel);

  const visibleSpecies = useMemo(
    () => (onlyLiquid ? dashboard.speciesRows.filter((r) => !r.isThin) : dashboard.speciesRows),
    [dashboard.speciesRows, onlyLiquid]
  );

  const visibleParity = useMemo(() => {
    let rows = dashboard.parityRows;
    if (onlyLiquid) rows = rows.filter((r) => !r.isThin);
    if (parityFilter !== "all") rows = rows.filter((r) => r.list === parityFilter);
    return rows.slice(0, 60);
  }, [dashboard.parityRows, onlyLiquid, parityFilter]);

  if (isLoading && view !== "plazos") {
    return <TableSkeleton label="Calculando paridades y arbitraje de especies" />;
  }

  return (
    <div className="space-y-3.5">
      {/* Controles */}
      <div className={`${CARD} flex flex-wrap items-center justify-between gap-3 p-3`}>
        <div className="inline-flex flex-wrap rounded-lg bg-[var(--surface-subtle)] p-0.5" role="group" aria-label="Tipo de arbitraje">
          {(
            [
              { id: "species", label: `Especies ARS/D/C y Canje (${visibleSpecies.length})` },
              { id: "parity", label: `Paridad Local vs NY (${visibleParity.length})` },
              {
                id: "plazos",
                label: settlementFeed.data
                  ? `Plazos CI vs 24h (${settlementFeed.data.pairs.length})`
                  : "Plazos CI vs 24h",
              },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setView(opt.id)}
              className={`min-h-8 cursor-pointer rounded-md px-3 text-xs font-medium transition-colors ${
                view === opt.id ? SEGMENT_ON : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {view === "parity" && (
            <div className="inline-flex items-center gap-1" role="group" aria-label="Universo paridad">
              {(
                [
                  { id: "all", label: "Todos" },
                  { id: "stocks", label: "ADRs" },
                  { id: "cedears", label: "CEDEARs" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setParityFilter(opt.id)}
                  className={`min-h-7 cursor-pointer rounded-md border px-2 text-xs transition-colors ${
                    parityFilter === opt.id
                      ? OPTION_ON
                      : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-[var(--ink-muted)]">Comisión/pata:</span>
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

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
            <input
              type="checkbox"
              checked={onlyLiquid}
              onChange={(e) => setOnlyLiquid(e.target.checked)}
              className="h-3.5 w-3.5 cursor-pointer accent-[var(--brand-accent)]"
            />
            <span>Solo líquidos</span>
          </label>
        </div>
      </div>

      {view !== "plazos" && (
        <StatStrip label="Referencias de bonos y mejores rutas ejecutables">
          <Stat label="MEP bonos" value={fxText(dashboard.bondMep)} />
          <Stat label="CCL bonos" value={fxText(dashboard.bondCcl)} />
          <Stat
            label="Canje bonos (C↔D)"
            value={dashboard.bondCanjePct === null ? "—" : formatPct(dashboard.bondCanjePct, 2, true)}
            hint="CCL / MEP − 1"
          />
          <Stat
            label="Mejor compra MEP (CEDEAR)"
            value={
              dashboard.bestBuyMep && dashboard.bestBuyMep.netBuyMep !== null
                ? `${dashboard.bestBuyMep.symbol} · ${fxText(dashboard.bestBuyMep.netBuyMep)}`
                : "—"
            }
            hint={
              dashboard.bestBuyMep?.buyMepEdgePct != null
                ? `${formatPct(dashboard.bestBuyMep.buyMepEdgePct, 2, true)} vs bonos neto`
                : "Sin puntas activas en ARS y D"
            }
          />
          <Stat
            label="Mejor canje MEP→Cable"
            value={
              dashboard.bestCanjeMepToCcl && dashboard.bestCanjeMepToCcl.canjeMepToCclPct !== null
                ? `${dashboard.bestCanjeMepToCcl.symbol} · ${formatPct(dashboard.bestCanjeMepToCcl.canjeMepToCclPct, 2, true)}`
                : "—"
            }
            hint={
              dashboard.bestCanjeMepToCcl?.canjeMepToCclEdgePp != null
                ? `${formatNumberAR(dashboard.bestCanjeMepToCcl.canjeMepToCclEdgePp, 2)} pp vs bonos`
                : "Sin especie D y C con puntas"
            }
          />
        </StatStrip>
      )}

      {/* Tabla principal */}
      {view === "plazos" ? (
        <SettlementSpreadsPanel
          feed={settlementFeed.data}
          isLoading={settlementFeed.status === "loading"}
          stockRows={stockRows}
          cedearRows={cedearRows}
          session={session}
          caucionTnaPct={caucionTnaPct}
          feeBps={feeBps}
          onlyLiquid={onlyLiquid}
          onOpen={onOpen}
        />
      ) : view === "species" ? (
        <section className={`${CARD} overflow-hidden`}>
          <div className="border-b border-[var(--border-hairline)] px-4 py-3">
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              Arbitraje de especies CEDEAR (`ARS` / `D` / `C`) y Canje implícito
            </h3>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              Solo entran papeles con al menos 20 operaciones en las dos especies. Las puntas ejecutables descuentan {formatNumberAR(feeBps / 100, 2)}% por pata en compra y venta.
            </p>
          </div>
          {visibleSpecies.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
              No hay CEDEARs con volumen suficiente en especies D o C en este momento.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                    <th className="px-3 py-2 text-left font-semibold">CEDEAR</th>
                    <th className="px-2 py-2 text-right font-semibold">MEP impl.</th>
                    <th className="px-2 py-2 text-right font-semibold">Comprar MEP (neto)</th>
                    <th className="px-2 py-2 text-right font-semibold">Vender MEP (neto)</th>
                    <th className="px-2 py-2 text-right font-semibold">CCL impl.</th>
                    <th className="px-2 py-2 text-right font-semibold">Canje C↔D mid</th>
                    <th className="px-2 py-2 text-right font-semibold">MEP→Cable (neto)</th>
                    <th className="px-2 py-2 text-right font-semibold">Cable→MEP (neto)</th>
                    <th className="px-3 py-2 text-right font-semibold">Normal US$</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                  {visibleSpecies.map((r) => (
                    <tr
                      key={r.symbol}
                      onClick={() => onOpen(r.symbol)}
                      className="cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]"
                    >
                      <td className="px-3 py-2 font-sans">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-[var(--ink-primary)]">{r.symbol}</span>
                          {r.isThin && <ThinTag />}
                        </div>
                        <span className="block max-w-[11rem] truncate text-[0.6875rem] text-[var(--ink-muted)]">
                          {r.name}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="text-[var(--ink-primary)]">{fxText(r.impliedMep)}</div>
                        <div className="text-[0.6875rem] text-[var(--ink-muted)]">
                          {r.vsBondMepPct === null ? "—" : formatPct(r.vsBondMepPct, 2, true)}
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="text-[var(--ink-primary)]">{fxText(r.netBuyMep)}</div>
                        <div className={`text-[0.6875rem] ${edgeClass(r.buyMepEdgePct)}`}>
                          {r.buyMepEdgePct === null ? "sin puntas" : `${formatPct(r.buyMepEdgePct, 2, true)} vs bonos`}
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="text-[var(--ink-primary)]">{fxText(r.netSellMep)}</div>
                        <div className={`text-[0.6875rem] ${edgeClass(r.sellMepEdgePct)}`}>
                          {r.sellMepEdgePct === null ? "sin puntas" : `${formatPct(r.sellMepEdgePct, 2, true)} vs bonos`}
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="text-[var(--ink-primary)]">{fxText(r.impliedCcl)}</div>
                        <div className="text-[0.6875rem] text-[var(--ink-muted)]">
                          {r.vsBondCclPct === null ? "—" : formatPct(r.vsBondCclPct, 2, true)}
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-primary)]">
                        {r.midCanjePct === null ? "—" : formatPct(r.midCanjePct, 2, true)}
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="text-[var(--ink-primary)]">
                          {r.canjeMepToCclPct === null ? "—" : formatPct(r.canjeMepToCclPct, 2, true)}
                        </div>
                        <div className={`text-[0.6875rem] ${edgeClass(r.canjeMepToCclEdgePp)}`}>
                          {r.canjeMepToCclEdgePp === null ? "—" : `${formatNumberAR(r.canjeMepToCclEdgePp, 2)} pp`}
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="text-[var(--ink-primary)]">
                          {r.canjeCclToMepPct === null ? "—" : formatPct(r.canjeCclToMepPct, 2, true)}
                        </div>
                        <div className={`text-[0.6875rem] ${edgeClass(r.canjeCclToMepEdgePp)}`}>
                          {r.canjeCclToMepEdgePp === null ? "—" : `${formatNumberAR(r.canjeCclToMepEdgePp, 2)} pp`}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right text-[var(--ink-secondary)]">
                        {r.medianUsd === null ? "—" : formatCompactVolume(r.medianUsd)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        <section className={`${CARD} overflow-hidden`}>
          <div className="border-b border-[var(--border-hairline)] px-4 py-3">
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              Paridad ejecutable Local (`ARS`) vs Nueva York (`USD`)
            </h3>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
              Compara el CCL pagado al ask (o cobrado al bid) neto de {formatNumberAR(feeBps / 100, 2)}% contra el CCL de bonos. Buenos Aires y Nueva York no cierran a la misma hora: fuera de rueda la brecha incluye el movimiento posterior de NY.
            </p>
          </div>
          {visibleParity.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
              Sin cotizaciones de Nueva York disponibles para calcular paridad ejecutable.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                    <th className="px-3 py-2 text-left font-semibold">Papel</th>
                    <th className="px-2 py-2 text-right font-semibold">Ratio</th>
                    <th className="px-2 py-2 text-right font-semibold">NY US$</th>
                    <th className="px-2 py-2 text-right font-semibold">Spread puntas</th>
                    <th className="px-2 py-2 text-right font-semibold">CCL impl.</th>
                    <th className="px-2 py-2 text-right font-semibold">Brecha bruta</th>
                    <th className="px-2 py-2 text-right font-semibold">Comprar ARS (neto)</th>
                    <th className="px-2 py-2 text-right font-semibold">Vender ARS (neto)</th>
                    <th className="px-3 py-2 text-right font-semibold">Normal US$</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                  {visibleParity.map((r) => (
                    <tr
                      key={`${r.list}:${r.symbol}`}
                      onClick={() => onOpen(r.symbol)}
                      className="cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]"
                    >
                      <td className="px-3 py-2 font-sans">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-[var(--ink-primary)]">{r.symbol}</span>
                          <span className="rounded bg-[var(--surface-muted)] px-1 py-0.5 text-[0.625rem] text-[var(--ink-muted)]">
                            {r.list === "stocks" ? `ADR ${r.usSymbol}` : r.usSymbol}
                          </span>
                          {r.isThin && <ThinTag />}
                        </div>
                        <span className="block max-w-[11rem] truncate text-[0.6875rem] text-[var(--ink-muted)]">
                          {r.name}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                        {formatNumberAR(r.ratio, r.ratio < 1 ? 2 : 0)}:1
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-primary)]">
                        {r.nyLast === null ? "—" : formatNumberAR(r.nyLast, 2)}
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                        {r.bidAskSpreadPct === null ? "—" : formatPct(r.bidAskSpreadPct, 2)}
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-primary)]">{fxText(r.impliedCcl)}</td>
                      <td className={`px-2 py-2 text-right ${edgeClass(r.gapVsBondCclPct !== null ? -r.gapVsBondCclPct : null)}`}>
                        {r.gapVsBondCclPct === null ? "—" : formatPct(r.gapVsBondCclPct, 2, true)}
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="text-[var(--ink-primary)]">{fxText(r.buyArsCcl)}</div>
                        <div className={`text-[0.6875rem] ${edgeClass(r.cheapArsEdgePct)}`}>
                          {r.cheapArsEdgePct === null ? "sin ask" : formatPct(r.cheapArsEdgePct, 2, true)}
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="text-[var(--ink-primary)]">{fxText(r.sellArsCcl)}</div>
                        <div className={`text-[0.6875rem] ${edgeClass(r.richArsEdgePct)}`}>
                          {r.richArsEdgePct === null ? "sin bid" : formatPct(r.richArsEdgePct, 2, true)}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right text-[var(--ink-secondary)]">
                        {r.medianUsd === null ? "—" : formatCompactVolume(r.medianUsd)}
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
