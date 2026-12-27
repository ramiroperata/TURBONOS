"use client";

import { useMemo, useState } from "react";
import { Download, FileUp, Plug, Trash2 } from "lucide-react";
import { PortfolioBackupControls } from "@/components/PortfolioBackupControls";
import { tradeSettlementDate } from "@/engine/tradeSettlement";
import { buildBookCsv, triggerCsvDownload } from "@/lib/exportCsv";
import { formatDateAR, formatMoney, formatNumberAR, formatPct, formatShortDateAR } from "@/lib/format";
import { updatePortfolioAssets } from "@/lib/portfolio/assetsStorage";
import type { AssetQuote, Ccy, PortfolioAssets, PortfolioBook, PortfolioQuotesResponse } from "@/types/portfolio";
import type {
  BondCatalogItem,
  BondValuation,
  LiveFxSnapshot,
  MarketQuote,
  PortfolioPosition,
  PortfolioTrade,
} from "@/types/turbonos";
import { TradeForm } from "./TradeForm";
import { Card, DataTable, Segmented, type DataColumn } from "./ui";

const BUTTON =
  "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]";
/** Un archivo de movimientos puede traer cientos: se muestran de a tandas. */
const PAGE = 50;

type RowKind = "BUY" | "SELL" | "INCOME";
type Filter = "ALL" | RowKind;

interface Row {
  id: string;
  date: string;
  kind: RowKind;
  symbol: string;
  detail: string;
  quantity: number | null;
  price: number | null;
  currency: Ccy;
  /** Lo que se pagó o entró, con gastos. */
  amount: number;
  feePct: number | null;
  mep: number | null;
  ccl?: number | null;
  remove: () => void;
}

const KIND_LABEL: Record<RowKind, string> = { BUY: "Compra", SELL: "Venta", INCOME: "Cobro" };
const SPECIES_LABEL: Record<PortfolioTrade["species"], string> = { ars: "pesos", mep: "MEP", ccl: "cable" };

function bondRow(t: PortfolioTrade, isPesoOnly: boolean, onRemove: (id: string) => void): Row {
  const gross = (t.nominalVN * t.pricePer100) / 100;
  const fee = (gross * t.feePct) / 100;
  return {
    id: `b-${t.id}`,
    date: t.date,
    kind: t.side,
    symbol: t.ticker,
    detail: `${SPECIES_LABEL[t.species]} · liquida ${formatShortDateAR(tradeSettlementDate(t))}`,
    quantity: t.nominalVN,
    price: t.pricePer100,
    currency: t.species === "ars" || isPesoOnly ? "ARS" : "USD",
    amount: t.side === "BUY" ? gross + fee : gross - fee,
    feePct: t.feePct,
    mep: t.fxMepAtTrade,
    ccl: t.species === "ccl" ? (t.fxCclAtTrade ?? null) : undefined,
    remove: () => onRemove(t.id),
  };
}

function assetRows(assets: PortfolioAssets): Row[] {
  return [
    ...assets.trades.map((t): Row => {
      const gross = t.quantity * t.price;
      return {
        id: `a-${t.id}`,
        date: t.date,
        kind: t.side,
        symbol: t.symbol,
        detail: t.name ?? "",
        quantity: t.quantity,
        price: t.price,
        currency: t.currency,
        amount: t.side === "BUY" ? gross + t.feeAmount : gross - t.feeAmount,
        feePct: gross > 0 ? (t.feeAmount / gross) * 100 : null,
        mep: t.fxMepAtTrade,
        remove: () => updatePortfolioAssets((c) => ({ ...c, trades: c.trades.filter((x) => x.id !== t.id) })),
      };
    }),
    ...assets.incomes.map(
      (i): Row => ({
        id: `i-${i.id}`,
        date: i.date,
        kind: "INCOME",
        symbol: i.symbol,
        detail: i.kind === "DIVIDEND" ? "dividendo" : i.kind === "INTEREST" ? "renta" : "otro cobro",
        quantity: null,
        price: null,
        currency: i.currency,
        amount: i.amount,
        feePct: null,
        mep: i.fxMepAtDate,
        remove: () => updatePortfolioAssets((c) => ({ ...c, incomes: c.incomes.filter((x) => x.id !== i.id) })),
      })
    ),
  ];
}

const quantityText = (q: number) => formatNumberAR(q, Number.isInteger(q) ? 0 : 2);

/** Operaciones: carga a mano, historial, cobros que calcula la app y copias de la cartera. */
export function OperationsTab({
  book,
  trades,
  assets,
  positions,
  catalog,
  valuations,
  quotes,
  assetQuotes,
  universe,
  liveFx,
  sessionISO,
  todayISO,
  onAddTrade,
  onRemoveTrade,
  onUpsertPosition,
  onImport,
  onOpenSettings,
}: {
  book: PortfolioBook;
  trades: PortfolioTrade[];
  assets: PortfolioAssets;
  positions: PortfolioPosition[];
  catalog: BondCatalogItem[];
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  assetQuotes: Record<string, AssetQuote>;
  universe: PortfolioQuotesResponse["universe"];
  liveFx: LiveFxSnapshot;
  sessionISO: string;
  todayISO: string;
  onAddTrade: (trade: PortfolioTrade) => void;
  onRemoveTrade: (id: string) => void;
  onUpsertPosition: (position: PortfolioPosition) => void;
  onImport: () => void;
  onOpenSettings?: () => void;
}) {
  const [filter, setFilter] = useState<Filter>("ALL");
  const [visible, setVisible] = useState(PAGE);
  const { ledger } = book;

  const rows = useMemo(() => {
    const pesoOnly = new Set(valuations.filter((v) => v.bond.currency !== "USD").map((v) => v.bond.ticker));
    return [...trades.map((t) => bondRow(t, pesoOnly.has(t.ticker), onRemoveTrade)), ...assetRows(assets)].sort(
      (a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)
    );
  }, [trades, assets, valuations, onRemoveTrade]);
  const shown = filter === "ALL" ? rows : rows.filter((r) => r.kind === filter);

  const columns: DataColumn<Row>[] = [
    {
      key: "fecha",
      header: "Fecha",
      align: "left",
      cell: (r) => <span className="whitespace-nowrap font-mono tabular-nums">{formatDateAR(r.date)}</span>,
    },
    {
      key: "tipo",
      header: "Activo",
      align: "left",
      cell: (r) => (
        <>
          <span className="font-medium">{r.symbol}</span>{" "}
          <span className="text-[var(--ink-secondary)]">{KIND_LABEL[r.kind].toLowerCase()}</span>
          {r.detail && <span className="block text-xs text-[var(--ink-secondary)] max-sm:hidden">{r.detail}</span>}
        </>
      ),
    },
    {
      key: "cantidad",
      header: "Cantidad",
      cell: (r) => (r.quantity === null ? "" : quantityText(r.quantity)),
      className: "max-sm:hidden",
    },
    {
      key: "precio",
      header: "Precio",
      cell: (r) => (r.price === null ? "" : formatMoney(r.price, r.currency)),
      className: "max-sm:hidden",
    },
    {
      key: "gastos",
      header: "Gastos",
      cell: (r) => (r.feePct === null ? "" : formatPct(r.feePct, 2)),
      className: "max-lg:hidden",
    },
    {
      key: "mep",
      header: "MEP / CCL",
      cell: (r) => {
        const mepText =
          r.mep === null ? (
            <span className="whitespace-nowrap text-[var(--signal-warn)]">sin dato</span>
          ) : (
            `$${formatNumberAR(r.mep, 0)}`
          );
        if (r.ccl === undefined) return mepText;
        return (
          <>
            {mepText}
            <span className="block whitespace-nowrap text-xs text-[var(--ink-secondary)]">
              CCL {r.ccl === null ? <span className="text-[var(--signal-warn)]">sin dato</span> : `$${formatNumberAR(r.ccl, 0)}`}
            </span>
          </>
        );
      },
      className: "max-md:hidden",
    },
    { key: "importe", header: "Importe", cell: (r) => formatMoney(r.amount, r.currency, false, 0) },
    {
      key: "borrar",
      header: <span className="sr-only">Borrar</span>,
      cell: (r) => (
        <button
          type="button"
          onClick={r.remove}
          aria-label={`Borrar ${KIND_LABEL[r.kind].toLowerCase()} de ${r.symbol} del ${formatDateAR(r.date)}`}
          className="cursor-pointer rounded p-1 text-[var(--ink-muted)] hover:text-[var(--signal-neg)]"
        >
          <Trash2 aria-hidden className="h-3.5 w-3.5" />
        </button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <TradeForm
        catalog={catalog}
        valuations={valuations}
        quotes={quotes}
        assetQuotes={assetQuotes}
        universe={universe}
        liveFx={liveFx}
        sessionISO={sessionISO}
        todayISO={todayISO}
        onAddTrade={onAddTrade}
        onUpsertPosition={onUpsertPosition}
      />

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-12">
        <Card
          id="cartera-historial"
          className="xl:col-span-8"
          title="Historial"
          note={
            rows.length === 0
              ? "Todavía no hay operaciones."
              : `${formatNumberAR(rows.length, 0)} ${rows.length === 1 ? "registro" : "registros"}. Gastos pagados: US$ ${formatNumberAR(book.feesUsd, 2)}.`
          }
          controls={
            rows.length > 0 ? (
              <Segmented
                label="Qué mostrar"
                options={[
                  { value: "ALL", label: "Todo" },
                  { value: "BUY", label: "Compras" },
                  { value: "SELL", label: "Ventas" },
                  { value: "INCOME", label: "Cobros" },
                ]}
                value={filter}
                onChange={(next) => {
                  setFilter(next);
                  setVisible(PAGE);
                }}
              />
            ) : undefined
          }
        >
          {shown.length > 0 ? (
            <DataTable caption="Historial de operaciones" columns={columns} rows={shown.slice(0, visible)} rowKey={(r) => r.id} />
          ) : (
            <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
              {rows.length === 0
                ? "Cargá una arriba o importá los movimientos de Cocos."
                : "No hay registros de este tipo."}
            </p>
          )}
          {shown.length > visible && (
            <button type="button" onClick={() => setVisible((n) => n + PAGE)} className={`${BUTTON} mt-3 self-start`}>
              Ver {formatNumberAR(Math.min(PAGE, shown.length - visible), 0)} más
            </button>
          )}
        </Card>

        <div className="space-y-4 xl:col-span-4">
          <Card
            id="cartera-cobrado"
            title="Cupones y amortizaciones cobrados"
            note="Los calcula la app con el flujo de cada bono y la fecha de tus compras."
          >
            {ledger.pendingIndexCashflows.length > 0 && (
              <p className="mb-3 text-[0.8125rem] text-[var(--ink-secondary)]">
                Sin sumar, porque falta el índice publicado o el monto de un pago viejo:{" "}
                {ledger.pendingIndexCashflows.map((p) => `${p.ticker} ${formatShortDateAR(p.date)}`).join(", ")}.
              </p>
            )}
            {ledger.collectedCashflows.length === 0 ? (
              <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
                Ningún pago desde tus compras. Las tenencias sin fecha de compra no entran.
              </p>
            ) : (
              <DataTable
                caption="Cupones y amortizaciones cobrados"
                rows={ledger.collectedCashflows.map((c, i) => ({ ...c, id: `${c.date}-${c.ticker}-${i}` }))}
                rowKey={(c) => c.id}
                columns={[
                  { key: "fecha", header: "Fecha", align: "left", cell: (c) => <span className="font-mono tabular-nums">{formatDateAR(c.date)}</span> },
                  { key: "bono", header: "Bono", align: "left", cell: (c) => <span title={c.detail}>{c.ticker}</span> },
                  { key: "monto", header: "Monto", cell: (c) => formatMoney(c.totalAmount, c.currency, false, 0) },
                  { key: "usd", header: "En US$", cell: (c) => formatNumberAR(c.amountUsd, 0) },
                ]}
              />
            )}
          </Card>

          <Card
            id="cartera-copias"
            title="Copias y conexiones"
            note="La cartera se guarda solo en este navegador: bajá un respaldo si vas a cambiar de equipo o a borrar los datos."
          >
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={onImport} className={BUTTON}>
                <FileUp aria-hidden className="h-4 w-4" />
                Importar de Cocos
              </button>
              {book.holdings.length > 0 && (
                <button
                  type="button"
                  onClick={() => triggerCsvDownload(`turbonos-cartera-${book.dateISO}.csv`, buildBookCsv(book))}
                  className={BUTTON}
                >
                  <Download aria-hidden className="h-4 w-4" />
                  Bajar tenencias (CSV)
                </button>
              )}
              <PortfolioBackupControls trades={trades} positions={positions} assets={assets} />
              {onOpenSettings && (
                <button type="button" onClick={onOpenSettings} className={BUTTON}>
                  <Plug aria-hidden className="h-4 w-4" />
                  Conectar Primary
                </button>
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
