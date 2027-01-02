"use client";

import { useDeferredValue, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { FlaskConical, Plus, RotateCcw, Trash2 } from "lucide-react";
import { CostProfileSelector } from "@/components/CostProfileSelector";
import { CardNote, HowItWorks } from "@/components/macro/parts";
import { NumericInput } from "@/components/NumericInput";
import { isTotalKnown } from "@/engine/portfolio/book";
import type { VolumeShare } from "@/engine/portfolio/liquidity";
import { feedKeyOf } from "@/engine/portfolio/performance";
import { cashName } from "@/engine/portfolio/portfolioState";
import type { CashMode } from "@/engine/portfolio/returnSeries";
import { planTrial, trialCost, trialEvents, trialSettlement, type ResolvedLeg, type TrialLeg, type TrialMarket, type TrialPlan, type TrialProblem } from "@/engine/portfolio/tradeTrial";
import { shareOfNormalTurnover, shortfalls, trialImpact, valuationGap, type Change, type TrialImpact, type TrialSide } from "@/engine/portfolio/trialImpact";
import { formatDateAR, formatMoney, formatMonthLabel, formatNumberAR, formatPct } from "@/lib/format";
import { allocationReference } from "@/lib/portfolio/allocationReference";
import { assembleCopy } from "@/lib/portfolio/assembleBook";
import { trialDraft, useTrialDraft } from "@/lib/portfolio/trialDraft";
import { usePortfolioMarket, type PortfolioMarket } from "@/lib/portfolio/usePortfolioMarket";
import { emptyPricesText, type PriceStatus } from "@/lib/priceStatus";
import { parseExecutionCosts, readRawExecutionCosts, saveExecutionCosts, subscribeStorage } from "@/lib/storage";
import type { BookHolding, FeedKey } from "@/types/portfolio";
import type { CashCurrency, PortfolioEvent } from "@/types/portfolioV2";
import type { BondCatalogItem, BondValuation, CalculatorSpecies, HistoricalPoint, LiveFxSnapshot, MarketQuote, RemDefaults } from "@/types/turbonos";
import { Card, DataTable, EmptyChart, Figures, Segmented } from "./ui";

const FIELD = "min-h-9 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 text-[0.8125rem] text-[var(--ink-primary)]";
const NUMBER_FIELD = "min-h-9 w-full px-2 text-[0.8125rem]";
const BUTTON =
  "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]";
const LINK = "cursor-pointer text-left underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]";
/** La misma parte de lo operado con la que abre Liquidez, en Resumen. */
const SHARE: VolumeShare = 20;
/** Un papel cuyas puntas están más abiertas que esto cuesta más que cualquier comisión. */
const WIDE_CROSSING_PCT = 1;

const SPECIES_LABEL: Record<CalculatorSpecies, string> = { ars: "pesos", mep: "D", ccl: "C" };
const BUY_CLASSES: ReadonlyArray<{ value: TrialLeg["assetClass"]; label: string }> = [
  { value: "bond", label: "Bono u ON" },
  { value: "cedear", label: "CEDEAR" },
  { value: "stock", label: "Acción" },
];

const isUsd = (c: CashCurrency) => c !== "ARS";
const moneyIn = (value: number, c: CashCurrency, decimals = 0) => formatMoney(value, isUsd(c) ? "USD" : "ARS", false, decimals);
const units = (quantity: number) => formatNumberAR(quantity, Number.isInteger(quantity) ? 0 : 2);
const holdingName = (h: BookHolding) => `${h.symbol}${h.species && h.species !== "ars" ? ` (${SPECIES_LABEL[h.species]})` : ""}`;

function problemText(problem: TrialProblem, leg: TrialLeg, held: number | undefined, prices: PriceStatus): string {
  switch (problem) {
    case "symbol":
      return leg.side === "SELL" ? "Elegí qué vender." : "Elegí qué comprar.";
    case "quantity":
      return "Falta la cantidad.";
    case "price":
      return emptyPricesText(prices, leg.assetClass === "bond" ? "No tiene precio en esta especie: poné uno a mano." : "No se encontró su precio: revisá el símbolo o poné uno a mano.");
    case "notHeld":
      return `No tenés ${leg.symbol} en esta cartera: elegí otra tenencia.`;
    case "oversold":
      return `Tenés ${units(held ?? 0)}: no se puede vender más.`;
    case "noProceeds":
      return "Las ventas no dejan plata en esta moneda: cargá la cantidad o permití el cambio de moneda.";
  }
}

const BASIS_TEXT: Record<ResolvedLeg["basis"], (side: TrialLeg["side"]) => string> = {
  book: (side) => (side === "BUY" ? "punta vendedora" : "punta compradora"),
  last: () => "último operado: no hay punta",
  saved: () => "precio guardado o de cuotaparte",
  manual: () => "puesto a mano",
};

function Field({ id, label, hint, className = "", children }: { id: string; label: string; hint?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <label htmlFor={id} className="mb-1 block text-xs text-[var(--ink-secondary)]">
        {label}
      </label>
      {children}
      {hint && <div className="mt-1 text-xs leading-snug text-[var(--ink-secondary)]">{hint}</div>}
    </div>
  );
}

function LegRow({
  leg,
  resolved,
  problem,
  holdings,
  tradable,
  universe,
  isOnly,
}: {
  leg: TrialLeg;
  resolved: ResolvedLeg | undefined;
  problem: string | null;
  holdings: readonly BookHolding[];
  /** Bonos y ONs que no vencieron. */
  tradable: readonly BondCatalogItem[];
  universe: PortfolioMarket["universe"];
  isOnly: boolean;
}) {
  const isSale = leg.side === "SELL";
  const id = (name: string) => `pf-trial-${leg.id}-${name}`;
  const update = (patch: Partial<Omit<TrialLeg, "id">>) => trialDraft.update(leg.id, patch);
  const sellable = holdings.filter((h) => h.holdingClass !== "cash" && h.quantity > 0);
  const isBondLeg = leg.assetClass === "bond";
  const classOf = (h: BookHolding): TrialLeg["assetClass"] => (h.holdingClass === "bond" || h.holdingClass === "on" ? "bond" : (h.holdingClass as TrialLeg["assetClass"]));
  // Lo que llegó armado de Estrategias trae el bono y no la especie: se busca la que se tiene.
  const selected = sellable.find((h) => classOf(h) === leg.assetClass && h.symbol === leg.symbol && (!leg.species || !h.species || h.species === leg.species));
  const bond = isBondLeg ? tradable.find((b) => b.ticker === leg.symbol) : undefined;
  const paysUsd = bond?.type === "HARD_DOLLAR" || bond?.type === "BOPREAL";

  return (
    <li className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-[0.8125rem] font-semibold text-[var(--ink-primary)]">{isSale ? "Venta" : "Compra"}</h4>
        <button
          type="button"
          onClick={() => trialDraft.remove(leg.id)}
          disabled={isOnly}
          aria-label={`Quitar la ${isSale ? "venta" : "compra"}${leg.symbol ? ` de ${leg.symbol}` : ""}`}
          className="inline-flex min-h-8 min-w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:invisible"
        >
          <Trash2 aria-hidden className="h-4 w-4" />
        </button>
      </div>
      <div className="mt-1 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {isSale ? (
          <Field id={id("holding")} label="Qué tenés" className="col-span-2">
            <select
              id={id("holding")}
              value={selected?.key ?? ""}
              onChange={(e) => {
                const h = sellable.find((x) => x.key === e.target.value);
                if (h) update({ assetClass: classOf(h), symbol: h.symbol, species: h.species, currency: h.currency, quantity: null, price: null, feePct: null });
              }}
              className={FIELD}
            >
              <option value="">{leg.symbol && !selected ? `${leg.symbol}: no lo tenés` : "Elegí una tenencia"}</option>
              {sellable.map((h) => (
                <option key={h.key} value={h.key}>
                  {holdingName(h)}: {units(h.quantity)}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <>
            <Field id={id("class")} label="Tipo">
              <select
                id={id("class")}
                value={leg.assetClass}
                onChange={(e) => update({ assetClass: e.target.value as TrialLeg["assetClass"], symbol: "", species: null, currency: "ARS", price: null, feePct: null })}
                className={FIELD}
              >
                {BUY_CLASSES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Field>
            {isBondLeg ? (
              <Field
                id={id("symbol")}
                label="Bono u ON"
                hint={
                  paysUsd && (
                    <select
                      aria-label={`Especie de ${leg.symbol}`}
                      value={resolved?.species ?? leg.species ?? "mep"}
                      onChange={(e) => update({ species: e.target.value as CalculatorSpecies, price: null })}
                      className={FIELD}
                    >
                      <option value="mep">Dólar MEP (D)</option>
                      <option value="ccl">Dólar cable (C)</option>
                      <option value="ars">Pesos</option>
                    </select>
                  )
                }
              >
                <select id={id("symbol")} value={leg.symbol} onChange={(e) => update({ symbol: e.target.value, species: null, price: null })} className={FIELD}>
                  <option value="">Elegí uno</option>
                  {tradable.map((b) => (
                    <option key={b.ticker} value={b.ticker}>
                      {b.ticker}
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <Field id={id("symbol")} label="Símbolo">
                <input
                  id={id("symbol")}
                  value={leg.symbol}
                  onChange={(e) => update({ symbol: e.target.value.trim().toUpperCase(), price: null })}
                  list={id("options")}
                  autoComplete="off"
                  placeholder={leg.assetClass === "cedear" ? "AAPL" : "GGAL"}
                  className={`${FIELD} uppercase placeholder:text-[var(--ink-muted)]`}
                />
                <datalist id={id("options")}>
                  {(leg.assetClass === "stock" ? universe.stocks : universe.cedears).map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </Field>
            )}
          </>
        )}

        <Field
          id={id("quantity")}
          label={isBondLeg ? "Valor nominal" : "Cantidad"}
          hint={
            isSale
              ? selected && (
                  <span className="flex flex-wrap gap-x-3">
                    {[25, 50, 100].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => update({ quantity: pct === 100 ? selected.quantity : selected.holdingClass === "fci" ? (selected.quantity * pct) / 100 : Math.floor((selected.quantity * pct) / 100) })}
                        className={LINK}
                      >
                        {pct === 100 ? "Todo" : `${pct}%`}
                      </button>
                    ))}
                  </span>
                )
              : (
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input type="checkbox" checked={leg.usesProceeds} onChange={(e) => update({ usesProceeds: e.target.checked, quantity: resolved?.quantity ?? null })} />
                    Con lo que entra
                  </label>
                )
          }
        >
          <NumericInput
            id={id("quantity")}
            value={(leg.usesProceeds ? resolved?.quantity : leg.quantity) ?? undefined}
            allowEmpty
            comma
            thousands
            min={0}
            onChange={(quantity) => update({ quantity: quantity ?? null, usesProceeds: false })}
            className={NUMBER_FIELD}
            ariaLabel={`Cantidad a ${isSale ? "vender" : "comprar"}`}
          />
        </Field>

        <Field
          id={id("price")}
          label={isBondLeg ? "Precio cada 100" : "Precio por unidad"}
          hint={
            leg.price !== null ? (
              <button type="button" onClick={() => update({ price: null })} className={LINK}>
                Volver al precio de mercado
              </button>
            ) : (
              resolved && BASIS_TEXT[resolved.basis](leg.side)
            )
          }
        >
          <NumericInput
            id={id("price")}
            value={leg.price ?? (resolved ? Number(resolved.price.toFixed(4)) : undefined)}
            allowEmpty
            comma
            thousands
            min={0}
            onChange={(price) => update({ price: price ?? null })}
            className={NUMBER_FIELD}
            ariaLabel="Precio de la operación"
          />
        </Field>
      </div>
      {problem ? (
        <p role="status" className="mt-2 text-[0.8125rem] text-[var(--signal-warn)]">
          {problem}
        </p>
      ) : (
        resolved && (
          <p className="mt-2 text-[0.8125rem] text-[var(--ink-secondary)]">
            {isSale ? "Entran" : "Salen"} <strong className="font-semibold text-[var(--ink-primary)]">{moneyIn(resolved.net, resolved.currency, 2)}</strong> en {cashName(resolved.currency)}, con{" "}
            {formatPct(resolved.feePct, 2)} de gastos.
          </p>
        )
      )}
    </li>
  );
}

interface Row {
  key: string;
  label: ReactNode;
  before: string;
  after: string;
  change: string;
}

const NO_CHANGE = "igual";
/** Sin colores: que una medida suba no es bueno ni malo por sí solo. */
function changeRow(key: string, label: ReactNode, { before, after }: Change, show: (v: number) => string, diff: (v: number) => string = show): Row {
  const text = (v: number | null) => (v === null ? "—" : show(v));
  const delta = before === null || after === null ? null : after - before;
  const isSame = before === after || (delta !== null && !/[1-9]/.test(diff(Math.abs(delta))));
  return { key, label, before: text(before), after: text(after), change: isSame ? NO_CHANGE : delta === null ? "—" : `${delta > 0 ? "+" : "-"}${diff(Math.abs(delta))}` };
}

function ChangeTable({ caption, header, rows }: { caption: string; header: string; rows: readonly Row[] }) {
  return (
    <DataTable
      caption={caption}
      rows={rows}
      rowKey={(r) => r.key}
      columns={[
        { key: "medida", header, align: "left", cell: (r: Row) => r.label },
        { key: "antes", header: "Antes", cell: (r) => r.before },
        {
          key: "despues",
          header: "Después",
          cell: (r) => (
            <>
              <strong className="font-semibold">{r.after}</strong>
              <span className="block text-xs text-[var(--ink-secondary)] sm:hidden">{r.change}</span>
            </>
          ),
        },
        { key: "cambio", header: "Cambio", className: "max-sm:hidden", cell: (r) => <span className="whitespace-nowrap text-[var(--ink-secondary)]">{r.change}</span> },
      ]}
    />
  );
}

const years = (v: number) => formatNumberAR(v, 2);
const pct = (v: number) => formatPct(v, 1);
const points = (v: number) => `${formatNumberAR(v, 1)} pts`;
const pesos = (v: number) => formatMoney(v, "ARS", false, 0);
const dollars = (v: number) => formatMoney(v, "USD", false, 0);
const isZero = ({ before, after }: Change<number>) => before === 0 && after === 0;

function Measure({ name, note }: { name: string; note: string }) {
  return (
    <>
      {name}
      <span className="block text-xs text-[var(--ink-secondary)]">{note}</span>
    </>
  );
}

const DETAILS = [
  { value: "moneda", label: "Moneda" },
  { value: "tasas", label: "Tasas" },
  { value: "cobros", label: "Cobros" },
  { value: "costos", label: "Costos" },
] as const;
type Detail = (typeof DETAILS)[number]["value"];

function DetailCard({ plan, impact, sides, normals, isLoadingVolume }: { plan: TrialPlan; impact: TrialImpact; sides: [TrialSide, TrialSide]; normals: Parameters<typeof shareOfNormalTurnover>[2]; isLoadingVolume: boolean }) {
  const [detail, setDetail] = useState<Detail>("moneda");
  const hasPesos = !isZero(impact.income.ars);
  const hasDollars = !isZero(impact.income.usd);
  return (
    <Card
      id="pf-trial-detalle"
      title="El detalle"
      note="De dónde sale cada cambio."
      controls={<Segmented label="Qué detalle ver" options={DETAILS} value={detail} onChange={setDetail} />}
    >
      {detail === "moneda" && (
        <ChangeTable caption="Exposición por moneda, antes y después" header="Exposición" rows={impact.currencies.map((c) => changeRow(c.label, c.label, c.weightPct, pct, points))} />
      )}
      {detail === "tasas" &&
        (impact.rates.length === 0 ? (
          <EmptyChart text="No hay bonos con precio para medir su duration." />
        ) : (
          <>
            <ChangeTable
              caption="Duration y pérdida por punto básico de cada tasa, antes y después"
              header="Tasa"
              rows={impact.rates.flatMap((r) => [
                changeRow(`${r.label}-d`, <Measure name={r.label} note="duration, en años" />, r.duration, years),
                changeRow(`${r.label}-v`, <Measure name={r.label} note="lo que se pierde si sube 0,01 puntos" />, r.dv01Usd, (v) => formatMoney(v, "USD", false, 2)),
              ])}
            />
            <CardNote>Cada tasa se mueve por su cuenta: no se suman entre sí.</CardNote>
          </>
        ))}
      {detail === "cobros" &&
        (impact.incomeMonths.length === 0 ? (
          <EmptyChart text="Ningún bono paga en los próximos 12 meses." />
        ) : (
          <ChangeTable
            caption="Cupones y amortizaciones por mes, antes y después"
            header="Mes"
            rows={impact.incomeMonths.flatMap((m) => [
              ...(hasPesos && !isZero(m.ars) ? [changeRow(`${m.month}-ars`, <Measure name={formatMonthLabel(m.month)} note="en pesos" />, m.ars, pesos)] : []),
              ...(hasDollars && !isZero(m.usd) ? [changeRow(`${m.month}-usd`, <Measure name={formatMonthLabel(m.month)} note="en dólares" />, m.usd, dollars)] : []),
            ])}
          />
        ))}
      {detail === "costos" && (
        <>
          <DataTable
            caption="Costo de cada operación"
            rows={plan.legs}
            rowKey={(r) => r.leg.id}
            columns={[
              {
                key: "operacion",
                header: "Operación",
                align: "left",
                cell: (r: ResolvedLeg) => <Measure name={`${r.leg.side === "BUY" ? "Compra" : "Venta"} de ${r.leg.symbol}`} note={`${units(r.quantity)} a ${formatNumberAR(r.price, 2)}`} />,
              },
              { key: "gastos", header: "Gastos", cell: (r) => moneyIn(r.fee, r.currency, 2) },
              { key: "cruce", header: "Por las puntas", cell: (r) => (r.crossing === null ? "sin dato" : moneyIn(r.crossing, r.currency, 2)) },
              {
                key: "volumen",
                header: "De una rueda normal",
                cell: (r) => {
                  if (r.leg.assetClass === "fci") return "—";
                  const share = shareOfNormalTurnover(r, sides, normals);
                  return share === null ? (isLoadingVolume ? "buscando…" : "sin dato") : formatPct(share, share < 1 ? 2 : 1);
                },
              },
            ]}
          />
          {plan.conversions.map((c) => (
            <CardNote key={`${c.from}-${c.to}`}>
              Para pagar la compra se pasan {moneyIn(c.fromAmount, c.from, 2)} de {cashName(c.from)} a {moneyIn(c.toAmount, c.to, 2)} en {cashName(c.to)}, comprando y vendiendo {c.via} {c.isAtBook ? "a las puntas" : "al último operado, porque no hay puntas"}.
            </CardNote>
          ))}
        </>
      )}
    </Card>
  );
}

/** Probar una operación: el mismo libro de Cartera con operaciones que todavía no se hicieron. No escribe nada. */
export function TrialTab({
  before,
  events,
  cashMode,
  portfolioId,
  accountId,
  market,
  catalog,
  valuations,
  quotes,
  liveFx,
  officialFx,
  rem,
  bondHistory,
  valuationDateISO,
  todayISO,
  moneyMarketFunds,
  bondPrices,
}: {
  before: TrialSide;
  events: readonly PortfolioEvent[];
  cashMode: CashMode;
  portfolioId: string;
  accountId: string;
  market: PortfolioMarket;
  catalog: BondCatalogItem[];
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  officialFx: number | null;
  rem?: RemDefaults;
  bondHistory: Readonly<Record<string, readonly HistoricalPoint[]>>;
  valuationDateISO: string;
  todayISO: string;
  moneyMarketFunds: ReadonlySet<string>;
  /** Cómo está el pedido de precios de bonos y ONs. */
  bondPrices: PriceStatus;
}) {
  const draft = useTrialDraft();
  const { legs, convert } = useDeferredValue(draft);
  const rawCosts = useSyncExternalStore(subscribeStorage, readRawExecutionCosts, () => null);
  const costs = useMemo(() => parseExecutionCosts(rawCosts), [rawCosts]);
  const { holdings } = before.book;
  const { universe } = market;

  const own = useMemo<TrialMarket>(() => ({ valuations, quotes, assetQuotes: market.quotes, funds: market.funds, liveFx, costs }), [valuations, quotes, market.quotes, market.funds, liveFx, costs]);
  // Lo que se compra y no se tiene: su precio y lo que opera se piden aparte, sin tocar lo que ya llegó.
  const wanted = useMemo(() => {
    const symbols = legs.flatMap((l) => (l.side === "BUY" && ((l.assetClass === "stock" && universe.stocks.includes(l.symbol)) || (l.assetClass === "cedear" && universe.cedears.includes(l.symbol))) ? [l] : []));
    const bonds = planTrial(legs, holdings, own, { convert }).legs.filter((r) => r.leg.assetClass === "bond").map((r) => r.key);
    const known = new Set<string>(Object.keys(market.history.panel?.history.normalTurnover ?? {}));
    const keys = [...symbols.map((l) => `${l.assetClass}:${l.symbol}`), ...bonds].flatMap((k) => feedKeyOf(k, catalog) ?? []).filter((k): k is FeedKey => !known.has(k));
    return { symbols: symbols.map((l) => l.symbol).filter((s) => !market.quotes[s]), keys: [...new Set(keys)] };
  }, [legs, convert, holdings, own, universe, market.history.panel, market.quotes, catalog]);
  const isAsking = wanted.keys.length > 0 || wanted.symbols.length > 0;
  const extra = usePortfolioMarket({ ...wanted, funds: [], enabled: isAsking });
  const assetQuotes = useMemo(() => ({ ...extra.quotes, ...market.quotes }), [extra.quotes, market.quotes]);
  const normals = useMemo(
    () => ({ ...extra.history.panel?.history.normalTurnover, ...market.history.panel?.history.normalTurnover }),
    [extra.history.panel, market.history.panel]
  );

  const plan = useMemo(() => planTrial(legs, holdings, { ...own, assetQuotes }, { convert }), [legs, holdings, own, assetQuotes, convert]);
  const isReady = plan.problems.length === 0 && plan.legs.length > 0;
  const { panel, splits } = market.history;
  const after = useMemo<TrialSide | null>(() => {
    if (!isReady) return null;
    const { book, legacy } = assembleCopy({
      events: trialEvents(plan, { stored: events, portfolioId, accountId, valuations, liveFx, todayISO }),
      adjustments: splits.adjustments,
      cashMode,
      panel,
      assetQuotes,
      funds: market.funds,
      officialFx,
      bondHistory,
      market: { valuations, quotes, liveFx, valuationDateISO, todayISO, rem },
    });
    return { book, trades: legacy.trades, positions: legacy.positions };
  }, [isReady, plan, events, portfolioId, accountId, valuations, liveFx, todayISO, splits.adjustments, cashMode, panel, assetQuotes, market.funds, officialFx, bondHistory, quotes, valuationDateISO, rem]);
  const reference = useMemo(() => allocationReference(catalog, todayISO, moneyMarketFunds), [catalog, todayISO, moneyMarketFunds]);
  const impact = useMemo(
    () => (after ? trialImpact(before, after, { valuations, reference, normalByKey: normals, todayISO, sharePct: SHARE }) : null),
    [before, after, valuations, reference, normals, todayISO]
  );
  const cost = useMemo(() => (isReady ? trialCost(plan, liveFx) : null), [isReady, plan, liveFx]);

  const tradable = useMemo(() => catalog.filter((b) => b.maturityDate > todayISO).sort((a, b) => a.ticker.localeCompare(b.ticker)), [catalog, todayISO]);
  const { settlementISO } = trialSettlement(todayISO);
  const hasCash = cashMode === "full";
  const isPriced = after !== null && isTotalKnown(before.book) && isTotalKnown(after.book);
  const gap = impact && isPriced ? valuationGap(impact, cost, hasCash) : null;
  const needsConversion = new Set(plan.legs.map((l) => l.currency)).size > 1;
  const short = impact && hasCash ? shortfalls(impact) : [];
  const wide = plan.legs.filter((r) => r.crossing !== null && r.gross > 0 && (r.crossing / r.gross) * 100 > WIDE_CROSSING_PCT);
  const overBook = plan.legs.filter((r) => r.basis === "book" && r.size !== null && r.quantity > r.size);
  const withEquity = plan.legs.some((r) => (r.leg.assetClass === "stock" || r.leg.assetClass === "cedear") && r.leg.feePct === null);
  const withoutBook = plan.legs.length > 0 && plan.legs.every((r) => r.basis === "last");
  const equityStatus = [market.quotesStatus, ...(isAsking ? [extra.quotesStatus] : [])];
  const equityPrices: PriceStatus = equityStatus.includes("error") ? "down" : equityStatus.includes("loading") ? "loading" : "live";
  const isLoadingVolume = market.history.status === "loading" || (isAsking && extra.history.status === "loading");

  return (
    <div className="space-y-4 rounded-2xl border-2 border-dashed border-[var(--signal-warn)] p-2 sm:p-3">
      <p className="flex items-start gap-2 px-1 text-[0.8125rem] text-[var(--ink-primary)]">
        <FlaskConical aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-[var(--signal-warn)]" />
        <span>
          <strong className="font-semibold">Es una prueba.</strong> Se hace sobre una copia: tu cartera no cambia y nada de esto se guarda.
        </span>
      </p>

      <Card
        id="pf-trial-operacion"
        title="La operación"
        note={`Precios de la rueda del ${formatDateAR(valuationDateISO)}${withoutBook ? ", al último operado: ahora no hay puntas" : ", a las puntas"}. Liquidaría el ${formatDateAR(settlementISO)}.`}
        controls={<CostProfileSelector costs={costs} onChange={saveExecutionCosts} idPrefix="trial-cost" />}
      >
        <ul className="grid gap-3 xl:grid-cols-2">
          {draft.legs.map((leg) => {
            const found = plan.problems.find((p) => p.legId === leg.id);
            return (
              <LegRow
                key={leg.id}
                leg={leg}
                resolved={plan.legs.find((r) => r.leg.id === leg.id)}
                problem={found ? problemText(found.problem, leg, found.held, leg.assetClass === "bond" ? bondPrices : equityPrices) : null}
                holdings={holdings}
                tradable={tradable}
                universe={universe}
                isOnly={draft.legs.length === 1}
              />
            );
          })}
        </ul>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => trialDraft.add("SELL")} className={BUTTON}>
            <Plus aria-hidden className="h-4 w-4" />
            Otra venta
          </button>
          <button type="button" onClick={() => trialDraft.add("BUY")} className={BUTTON}>
            <Plus aria-hidden className="h-4 w-4" />
            Otra compra
          </button>
          <button type="button" onClick={trialDraft.reset} className={BUTTON}>
            <RotateCcw aria-hidden className="h-4 w-4" />
            Empezar de nuevo
          </button>
          {(needsConversion || !draft.convert) && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[0.8125rem] text-[var(--ink-primary)]">
              <input type="checkbox" checked={draft.convert} onChange={(e) => trialDraft.setConvert(e.target.checked)} />
              Cambiar de moneda lo que haga falta para pagar
            </label>
          )}
        </div>
        <HowItWorks>
          <p>Se compra a la punta vendedora y se vende a la compradora, con los gastos del perfil elegido. Podés cambiar cualquier precio.</p>
          <p>Si la venta deja una moneda y la compra pide otra, el cambio se hace con AL30 a las puntas, o con GD30 si AL30 no tiene, y paga los gastos de dos operaciones más.</p>
        </HowItWorks>
      </Card>

      {!impact || !after ? (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4">
          <EmptyChart text="Completá la operación para ver cómo quedaría tu cartera." />
        </div>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-2">
          <Card id="pf-trial-impacto" title="Antes y después" note="Tu cartera de hoy contra la misma cartera con la operación hecha.">
            <Figures
              items={[
                {
                  label: "Costo de la operación",
                  value: cost === null ? "sin dato" : pesos(cost.totalArs),
                  hint: cost === null ? "falta el tipo de cambio" : cost.ofTradedPct === null ? undefined : `${formatPct(cost.ofTradedPct, 2)} de lo operado`,
                  help: (
                    <p>
                      Gastos más lo que se pierde por comprar y vender a las puntas en vez del punto medio
                      {cost && cost.conversionArs !== 0 ? ", y el cambio de moneda" : ""}. No incluye impuestos.
                    </p>
                  ),
                },
                ...(hasCash && isPriced ? [{ label: "Valor de la cartera", value: pesos(impact.totalArs.after), hint: `antes, ${pesos(impact.totalArs.before)}` }] : []),
              ]}
            />
            <ChangeTable
              caption="Medidas de la cartera antes y después de la operación"
              header="Medida"
              rows={[
                changeRow("duration", <Measure name="Duration" note="de los bonos, en años" />, impact.duration, years),
                changeRow("dolares", <Measure name="En dólares" note="parte de la cartera" />, impact.currencies.find((c) => c.label === "Dólares")?.weightPct ?? { before: 0, after: 0 }, pct, points),
                ...(isZero(impact.income.usd) ? [] : [changeRow("usd", <Measure name="Cobros en dólares" note="próximos 12 meses" />, impact.income.usd, dollars)]),
                ...(isZero(impact.income.ars) ? [] : [changeRow("ars", <Measure name="Cobros en pesos" note="próximos 12 meses" />, impact.income.ars, pesos)]),
                changeRow("liquidez", <Measure name="Se vende en una rueda" note={`tomando el ${SHARE}% de lo que se opera`} />, impact.inOneSessionPct, pct, points),
              ]}
            />
            {impact.cash.length > 0 && (
              <CardNote>
                Caja después de la operación: {impact.cash.map((c) => `${c.label}, ${formatMoney(c.amount.after, c.isUsd ? "USD" : "ARS", false, 2)}`).join("; ")}.
              </CardNote>
            )}
            {short.length > 0 && (
              <CardNote>
                <strong className="font-semibold text-[var(--signal-warn)]">Falta plata:</strong> con esta operación la caja queda en rojo ({short.map((c) => c.label).join(" y ")}). Bajá la compra o sumá una venta.
              </CardNote>
            )}
            {!hasCash && <CardNote>Esta cartera no cuenta la caja: lo que entra por una venta o sale por una compra no está en las medidas.</CardNote>}
            {gap !== null && cost !== null && Math.abs(gap) > cost.tradedArs * 0.001 && (
              <CardNote>
                El valor cambia además {formatMoney(gap, "ARS", true, 0)} que no son un costo: Cartera valúa al último operado, que no coincide con el punto medio de las puntas.
              </CardNote>
            )}
            {wide.length > 0 && <CardNote>Puntas abiertas en {wide.map((r) => r.leg.symbol).join(" y ")}: una orden con precio límite puede costar menos.</CardNote>}
            {overBook.length > 0 && (
              <CardNote>
                {overBook.map((r) => `En ${r.leg.symbol} la primera punta es de ${units(r.size!)}`).join("; ")}: lo que la pasa puede salir a peor precio, y no está en el costo.
              </CardNote>
            )}
            {cost !== null && cost.withoutCrossing.length > 0 && <CardNote>Sin las dos puntas de {cost.withoutCrossing.join(" y ")}: el costo no incluye lo que se pierde ahí.</CardNote>}
            {withEquity && <CardNote>Los gastos del perfil son los de bonos: en acciones y CEDEARs los derechos de mercado son otros.</CardNote>}
            {impact.longest.after?.sessions != null && impact.longest.after.sessions > 1 && (
              <CardNote>
                Lo que más tarda en venderse es {impact.longest.after.symbol}: {formatNumberAR(impact.longest.after.sessions, 1)} ruedas.
              </CardNote>
            )}
            <HowItWorks>
              <p>Las dos columnas salen de las mismas cuentas y los mismos precios que el resto de Cartera. Un cambio no es una mejora ni un empeoramiento: depende de lo que busques.</p>
              <p>Los cobros son cupones y amortizaciones de bonos y ONs; los dividendos no entran. Lo que opera cada papel es la mediana de hasta 20 ruedas.</p>
            </HowItWorks>
          </Card>
          <DetailCard plan={plan} impact={impact} sides={[before, after]} normals={normals} isLoadingVolume={isLoadingVolume} />
        </div>
      )}
    </div>
  );
}
