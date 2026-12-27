"use client";

import { useMemo, type ReactNode } from "react";
import { equityReturnPanel } from "@/engine/equity/equityRows";
import { EQUITY_CURRENCIES, EQUITY_PERIODS, periodReturns, type EquityCurrency } from "@/engine/equity/periodReturns";
import { priceSeries, yearRange, type PricePoint } from "@/engine/equity/priceSeries";
import { corporateActionsOf, indexPeriodAt, LEADING_INDEX_ID, stockListing } from "@/lib/equity/catalog";
import { useEquityHistory, type EquityMarket } from "@/lib/equity/useEquityMarket";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { formatDateTimeAR } from "@/lib/macro/formatMacro";
import { assetInfo } from "@/lib/portfolio/assetInfo";
import type { AdrLink } from "@/types/equityData";
import type { EquityHistoryResponse, EquityList, EquityQuote, EquityReturns, EquityRow } from "@/types/equity";
import type { FeedKey, PriceAdjustment } from "@/types/portfolio";
import { DataTable, EmptyChart, Figures, MacroCard, Segmented, SignedNumber, SourceIssue, type DataColumn, type Figure } from "../macro/parts";
import { HowItWorks } from "../macro/TrendBlock";
import type { CompanyBonds } from "./company/companyParts";
import { CompanySections } from "./company/CompanySections";
import { CompanySummary, SectionNav } from "./company/CompanySummary";
import { useCompanyView } from "./company/useCompanyView";
import { amountText, EquityChart, priceText, type ChartEvent } from "./EquityChart";
import { CARD, clockAR, NoData, Pending, ReturnValue, SOURCE_NAME, ThinTag, volumeRatioText, type EquitySession, type HistoryStatus } from "./equityParts";

export interface EquityProfileProps {
  /** null: el papel todavía no está en el panel, o ninguna fuente lo trae. */
  row: EquityRow | null;
  symbol: string;
  list: EquityList;
  market: EquityMarket;
  fx: { mep: number | null; ccl: number | null };
  currency: EquityCurrency;
  onChangeCurrency: (currency: EquityCurrency) => void;
  session: EquitySession;
  /** Las ONs de todas las empresas: la ficha toma las suyas. */
  bonds: CompanyBonds;
  /** Dentro de la app cambia de sección sin recargar. */
  onOpenInsiders?: () => void;
}

const NO_DATA = "sin dato";

// ---------------------------------------------------------------------------
// Quién es
// ---------------------------------------------------------------------------

const BADGE = "whitespace-nowrap rounded border border-[var(--border-strong)] px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--ink-secondary)]";

/** Código, empresa, sector y de qué panel es. Va en el encabezado del panel lateral y en el de la página. */
export function EquityIdentity({
  symbol,
  list,
  sessionISO,
  isThin = false,
  heading: Heading = "h2",
}: {
  symbol: string;
  list: EquityList;
  /** null: todavía no se sabe qué rueda es, y con eso qué papeles integran el índice. */
  sessionISO: string | null;
  isThin?: boolean;
  heading?: "h1" | "h2";
}) {
  const info = assetInfo(list === "stocks" ? "stock" : "cedear", symbol);
  const isEtf = info?.sector?.startsWith("ETF") ?? false;
  const index = sessionISO ? indexPeriodAt(LEADING_INDEX_ID, sessionISO) : null;
  const group = list === "cedears" ? (isEtf ? "CEDEAR de ETF" : "CEDEAR") : !index ? null : index.members.includes(symbol) ? "Panel líder (MSCI Merval)" : "Panel general";
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <Heading className="font-mono text-xl font-bold tracking-tight text-[var(--ink-primary)]">{symbol}</Heading>
        {group && <span className={BADGE}>{group}</span>}
        {isThin && <ThinTag />}
      </div>
      <p className="mt-0.5 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
        {[info?.name, info?.sector ?? "Sin clasificar", list === "cedears" ? info?.country : null].filter(Boolean).join(" · ")}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Precio
// ---------------------------------------------------------------------------

const DOLLARS = [
  { route: "ccl", label: "CCL" },
  { route: "mep", label: "MEP" },
] as const;

/** De cuándo es el precio y quién lo publica. */
function stampOf(row: EquityRow, market: EquityMarket, session: EquitySession): string {
  const { panel } = market;
  const source = `Fuente: ${SOURCE_NAME[row.source]}`;
  if (row.source === "history") return `${row.priceDate ? `Cierre del ${formatDateAR(row.priceDate)}` : "Sin fecha"}. ${source}`;
  if (panel?.isStored) return `Guardado el ${formatDateTimeAR(panel.updatedAt)}. ${source}`;
  if (row.priceDate === null) return `La fuente no informa de qué rueda es. ${source}`;
  if (row.priceDate === session.iso && session.isOpen && panel) return `Consultado a las ${clockAR(panel.updatedAt)}, con la rueda abierta. ${source}`;
  return `Cierre del ${formatDateAR(row.priceDate)}. ${source}`;
}

function PriceBlock({ row, dayPct, market, fx, session, controls }: { row: EquityRow | null; dayPct: number | null; market: EquityMarket; fx: EquityProfileProps["fx"]; session: EquitySession; controls: ReactNode }) {
  const last = row?.last ?? null;
  const isOld = last !== null && row?.priceDate != null && row.priceDate !== session.iso;
  return (
    <section aria-label="Precio" className={`${CARD} p-4`}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          {last !== null ? (
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <span className="text-3xl font-semibold tracking-tight text-[var(--ink-primary)]">{priceText(last, "ARS")}</span>
              <span className="text-base font-semibold tabular-nums">{dayPct !== null ? <SignedNumber value={dayPct} decimals={2} suffix="%" /> : null}</span>
              <span className="text-[0.8125rem] text-[var(--ink-secondary)]">{dayPct !== null ? "en el día, en pesos" : "sin variación del día"}</span>
            </p>
          ) : (
            <p className="text-xl font-semibold text-[var(--ink-secondary)]">{row === null && market.panelStatus === "loading" ? <Pending /> : "Sin precio"}</p>
          )}
          {last !== null && (
            <p className="mt-1 flex flex-wrap gap-x-4 text-[0.8125rem] tabular-nums text-[var(--ink-secondary)]">
              {DOLLARS.map(({ route, label }) => {
                const rate = fx[route];
                return (
                  <span key={route}>
                    {label} <span className="text-[var(--ink-primary)]">{rate ? priceText(last / rate, "CCL") : NO_DATA}</span>
                  </span>
                );
              })}
            </p>
          )}
          {row && last !== null && <p className="mt-1 text-[0.8125rem] text-[var(--ink-secondary)]">{stampOf(row, market, session)}</p>}
        </div>
        {controls}
      </div>
      {isOld && (
        <SourceIssue
          text={`No operó en la rueda del ${formatDateAR(session.iso)}: el precio es del ${formatDateAR(row!.priceDate!)}.`}
        />
      )}
      {market.panel?.isStored && <SourceIssue text="Las fuentes en vivo no responden: son los últimos precios guardados." />}
      {market.panel?.issue && !market.panel.isStored && <SourceIssue text={market.panel.issue} />}
      {!market.panel && market.panelStatus === "error" && <SourceIssue text="No llegaron los precios en vivo." />}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Retornos
// ---------------------------------------------------------------------------

type PeriodRow = (typeof EQUITY_PERIODS)[number];

function ReturnsCard({ returns, currency, status, className }: { returns: Record<EquityCurrency, EquityReturns> | null; currency: EquityCurrency; status: HistoryStatus; className?: string }) {
  const baseOf = (period: PeriodRow) => EQUITY_CURRENCIES.map((c) => returns?.[c.value][period.id].baseDate).find(Boolean) ?? null;
  const columns: DataColumn<PeriodRow>[] = [
    {
      key: "periodo",
      header: "Período",
      align: "left",
      cell: (p) => {
        const base = baseOf(p);
        return (
          <>
            {p.label}
            {base && <span className="block font-mono text-[0.6875rem] tabular-nums text-[var(--ink-secondary)]">{formatDateAR(base)}</span>}
          </>
        );
      },
    },
    ...EQUITY_CURRENCIES.map(({ value, label }) => {
      const isChosen = value === currency;
      return {
        key: value,
        header: (
          <span className={isChosen ? "font-semibold text-[var(--ink-primary)]" : undefined}>
            {label}
            {isChosen && <span className="sr-only"> (moneda elegida)</span>}
          </span>
        ),
        className: `!px-1.5 @md:!px-3 ${isChosen ? "bg-[var(--surface-subtle)] font-semibold" : ""}`,
        cell: (p: PeriodRow) => (returns ? <ReturnValue period={p.id} value={returns[value][p.id]} history={status} /> : status === "loading" ? <Pending /> : NO_DATA),
      };
    }),
  ];
  return (
    <MacroCard id="ficha-retornos" title="Retornos" note="Debajo de cada período, el cierre contra el que se mide." className={className}>
      <DataTable caption="Retorno del papel por período, en pesos, dólar MEP, dólar CCL y descontada la inflación" columns={columns} rows={EQUITY_PERIODS} rowKey={(p) => p.id} />
      <HowItWorks>Solo el precio: no suma dividendos en efectivo. Real descuenta la inflación con el CER.</HowItWorks>
    </MacroCard>
  );
}

// ---------------------------------------------------------------------------
// Splits y cambios de ratio
// ---------------------------------------------------------------------------

const times = (value: number) => formatNumberAR(value, Math.abs(value - Math.round(value)) < 0.005 ? 0 : 2);

/** "10 a 1" si se dividió, "1 a 10" si se agrupó. */
const markOf = ({ factor }: PriceAdjustment) => (factor < 1 ? `${times(1 / factor)} a 1` : `1 a ${times(factor)}`);

/** El evento cargado que explica un ajuste. null: se dedujo del precio. */
function actionOf({ key, date, factor }: PriceAdjustment) {
  const action = corporateActionsOf(key).findLast((a) => a.date <= date);
  return action?.factor != null && Math.abs(action.factor / factor - 1) < 0.001 ? action : null;
}

function describeAdjustment(symbol: string, list: EquityList, adjustment: PriceAdjustment): string {
  const { date, factor } = adjustment;
  const action = actionOf(adjustment);
  const day = formatDateAR(date);
  const inferred = action ? "" : " Lo dedujimos del salto del precio.";
  const equals = `cada ${list === "cedears" ? "CEDEAR" : "acción"} de antes equivale a ${times(1 / factor)} de ahora`;
  const adjusted = `Los precios anteriores están ajustados.${inferred}`;
  if (action?.kind === "ratio" && action.ratio) {
    const { before, after } = action.ratio;
    const text = (r: typeof before) => `${times(r.cedears)}:${times(r.shares)}`;
    return `El CEDEAR de ${symbol} pasó de un ratio ${text(before)} a ${text(after)} el ${day}: ${equals}. ${adjusted}`;
  }
  if (action?.kind === "stock_dividend") return `${symbol} pagó un dividendo en acciones el ${day}: ${equals}. ${adjusted}`;
  if (list === "cedears") return `El CEDEAR de ${symbol} cambió de ratio o se dividió el ${day}: ${equals}. ${adjusted}`;
  if (factor > 1) return `${symbol} agrupó ${times(factor)} acciones en 1 el ${day}. ${adjusted}`;
  return `${symbol} dividió ${markOf(adjustment)} el ${day}. ${adjusted}`;
}

function PriceNotes({ symbol, list, feedKey, adjustments, points, sessionISO }: { symbol: string; list: EquityList; feedKey: FeedKey; adjustments: readonly PriceAdjustment[]; points: readonly PricePoint[]; sessionISO: string }) {
  const start = points.find((p) => p.price !== null)?.date ?? null;
  const cut = start ? corporateActionsOf(feedKey).findLast((a) => a.factor === null && a.date <= sessionISO && a.date <= start) : undefined;
  return (
    <>
      {adjustments.map((a) => {
        const source = actionOf(a)?.source;
        return (
          <HowItWorks key={a.date}>
            {describeAdjustment(symbol, list, a)}
            {source && (
              <>
                {" "}
                Fuente:{" "}
                {source.url ? (
                  <a href={source.url} target="_blank" rel="noopener noreferrer" className="underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]">
                    {source.name}
                  </a>
                ) : (
                  source.name
                )}
                .
              </>
            )}
          </HowItWorks>
        );
      })}
      {cut && start && (
        <HowItWorks>
          La historia empieza el {formatDateAR(start)}: ese día el precio saltó por un evento que no pudimos identificar, y lo de antes no se puede comparar.
        </HowItWorks>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Rango de 12 meses
// ---------------------------------------------------------------------------

function YearRangeCard({ points, currency, status }: { points: readonly PricePoint[]; currency: EquityCurrency; status: HistoryStatus }) {
  const range = yearRange(points);
  const last = points.findLast((p) => p.price !== null);
  const label = EQUITY_CURRENCIES.find((c) => c.value === currency)!;
  const start = points.find((p) => p.price !== null)?.date ?? null;
  const isShort = range !== null && start !== null && last !== undefined && Date.parse(last.date) - Date.parse(start) < 360 * 86_400_000;
  const note = `${currency === "REAL" ? "En pesos de hoy" : currency === "ARS" ? "En pesos" : `En dólares ${label.label}`}, con los cierres${isShort ? ` desde el ${formatDateAR(start)}, donde empieza la historia` : ""}.`;
  if (!range || !last || last.price === null || range.low.price === null || range.high.price === null) {
    return (
      <MacroCard id="ficha-rango" title="Rango de 12 meses" note={note}>
        <EmptyChart text={status === "loading" ? "Cargando la historia…" : status === "error" ? "No llegó la historia de precios." : "Sin historia de precios para medir el rango."} />
      </MacroCard>
    );
  }
  const [low, high, price] = [range.low.price, range.high.price, last.price];
  const share = high > low ? Math.min(1, Math.max(0, (price - low) / (high - low))) : 1;
  const fromLowPct = (price / low - 1) * 100;
  const isHigh = !/[1-9]/.test(formatPct(range.fromHighPct, 1));
  const isLow = !/[1-9]/.test(formatPct(fromLowPct, 1));
  const end = (name: string, point: PricePoint, align: string) => (
    <div className={`min-w-0 ${align}`}>
      <dt className="text-[0.8125rem] text-[var(--ink-secondary)]">{name}</dt>
      <dd>
        <span className="text-lg font-semibold tabular-nums text-[var(--ink-primary)]">{priceText(point.price, currency)}</span>
        <span className="block font-mono text-xs tabular-nums text-[var(--ink-secondary)]">{formatDateAR(point.date)}</span>
      </dd>
    </div>
  );
  return (
    <MacroCard id="ficha-rango" title="Rango de 12 meses" note={note}>
      <dl className="flex justify-between gap-4">
        {end("Mínimo", range.low, "")}
        {end("Máximo", range.high, "text-right")}
      </dl>
      <div aria-hidden className="relative mx-1.5 mt-4 h-1.5 rounded-full bg-[var(--surface-muted)]">
        <span
          className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--surface-panel)] bg-[var(--data-series-1)]"
          style={{ left: `${share * 100}%` }}
        />
      </div>
      <p className="mt-4 text-pretty text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
        Último: <span className="font-semibold tabular-nums text-[var(--ink-primary)]">{priceText(price, currency)}</span>
        {isHigh ? ", el máximo del período" : `, ${formatPct(Math.abs(range.fromHighPct), 1)} por debajo del máximo`}
        {isLow ? (isHigh ? "" : ", que es el mínimo del período") : ` y ${formatPct(fromLowPct, 1)} por encima del mínimo`}.
      </p>
    </MacroCard>
  );
}

// ---------------------------------------------------------------------------
// Liquidez
// ---------------------------------------------------------------------------

const ratioText = (ratio: number) => `${volumeRatioText(ratio)} veces`;

function LiquidityCard({ row, quote, history, session, className }: { row: EquityRow | null; quote: EquityQuote | null; history: EquityHistoryResponse | null; session: EquitySession; className?: string }) {
  const normal = row ? (history?.normal[row.key] ?? null) : null;
  const side = (label: string, price: number | null, size: number | null): Figure => ({
    label,
    value: price === null ? NO_DATA : priceText(price, "ARS"),
    hint: price === null || size === null ? undefined : `${formatNumberAR(size, 0)} papeles`,
  });
  const book: Figure[] = session.isOpen
    ? [
        side("Punta de compra", row?.bid ?? null, quote?.bidSize ?? null),
        side("Punta de venta", row?.ask ?? null, quote?.askSize ?? null),
        { label: "Diferencia entre puntas", value: row?.spreadPct == null ? NO_DATA : formatPct(row.spreadPct, 2), hint: "sobre el punto medio" },
      ]
    : [{ label: "Puntas", value: NO_DATA, hint: "con la rueda cerrada no hay" }];
  const items: Figure[] = [
    {
      label: "Operado en la rueda",
      value: row?.turnoverArs === 0 ? "No operó" : amountText(row?.turnoverUsd ?? null),
      hint: row?.turnoverArs ? `${amountText(row.turnoverArs, "$")} en pesos` : undefined,
    },
    {
      label: "Rueda normal",
      value: amountText(row?.normalUsd ?? null),
      hint: normal ? `mediana de las últimas ${normal.sessions} ruedas` : "sin historia de lo operado",
    },
    {
      label: "Contra lo normal",
      value: row?.volumeRatio == null ? NO_DATA : ratioText(row.volumeRatio),
      hint: session.isOpen ? "para esta altura de la rueda" : "con la rueda completa",
    },
    { label: "Ruedas en que operó", value: normal ? `${normal.traded} de ${normal.sessions}` : NO_DATA },
    { label: "Operaciones", value: row?.operations == null ? NO_DATA : formatNumberAR(row.operations, 0), hint: row?.priceDate ? `rueda del ${formatDateAR(row.priceDate)}` : undefined },
    ...book,
  ];
  return (
    <MacroCard id="ficha-liquidez" title="Liquidez" note="Cuánto se opera y a qué precio se puede entrar y salir. Los dólares, al CCL." className={className}>
      <Figures items={items} />
      {row?.isThin && <HowItWorks>Opera poco: el precio puede ser viejo, y comprar o vender puede correrlo.</HowItWorks>}
    </MacroCard>
  );
}

// ---------------------------------------------------------------------------
// ADR
// ---------------------------------------------------------------------------

function AdrCard({ symbol, adr, row, usd, ccl }: { symbol: string; adr: AdrLink; row: EquityRow | null; usd: number | null; ccl: number | null }) {
  const local = row?.last ?? null;
  const implied = row?.implied ?? null;
  const parts = [
    { value: local === null ? NO_DATA : priceText(local, "ARS"), label: `${symbol} en Buenos Aires`, sign: null },
    { value: formatNumberAR(adr.ratio, Number.isInteger(adr.ratio) ? 0 : 4), label: `${adr.ratio === 1 ? "acción" : "acciones"} por ADR`, sign: "×" },
    { value: usd === null ? NO_DATA : formatMoney(usd, "USD"), label: `${adr.symbol} en Nueva York`, sign: "÷" },
    { value: implied ? formatMoney(implied.implied, "ARS") : NO_DATA, label: "por dólar", sign: "=" },
  ];
  return (
    <MacroCard id="ficha-adr" title="Dólar implícito del ADR" note={`Los pesos por dólar que salen de comparar ${symbol} con su ADR en Nueva York, ${adr.symbol}.`}>
      <Figures
        items={[
          { label: "Dólar implícito", value: implied ? formatMoney(implied.implied, "ARS") : NO_DATA },
          { label: "CCL de los bonos", value: formatMoney(ccl, "ARS").replace("—", NO_DATA) },
          { label: "Diferencia", value: implied?.gapPct == null ? NO_DATA : formatPct(implied.gapPct, 2, true), hint: implied?.isOff ? "más de 2%: revisá si el precio es de hoy" : undefined },
        ]}
      />
      <dl className="flex flex-wrap items-start gap-x-2 gap-y-2 rounded-lg bg-[var(--surface-subtle)] px-3 py-2.5">
        {parts.map(({ value, label, sign }) => (
          <div key={label} className="flex items-start gap-x-2">
            {sign && (
              <span aria-hidden className="text-[0.9375rem] text-[var(--ink-secondary)]">
                {sign}
              </span>
            )}
            <div className="flex flex-col-reverse">
              <dt className="text-xs text-[var(--ink-secondary)]">{label}</dt>
              <dd className="font-mono text-[0.9375rem] font-medium tabular-nums text-[var(--ink-primary)]">{value}</dd>
            </div>
          </div>
        ))}
      </dl>
      <HowItWorks>
        Los dos precios no son del mismo instante: Buenos Aires y Nueva York pueden cerrar a distinta hora o no abrir el mismo día, así que alguna diferencia hay siempre.
      </HowItWorks>
    </MacroCard>
  );
}

// ---------------------------------------------------------------------------
// La ficha
// ---------------------------------------------------------------------------

const hasSeries = (history: EquityHistoryResponse | null, key: FeedKey): history is EquityHistoryResponse => history?.prices[key] !== undefined;

/** Lo operado por rueda, alineado con el panel: la rueda en curso no está en la historia y sale de la fila. */
function turnoverFor(history: EquityHistoryResponse, key: FeedKey, dates: readonly string[], row: EquityRow | null): Array<number | null> | undefined {
  const series = history.turnover[key];
  if (!series) return undefined;
  return dates.map((date, i) => (row?.priceDate === date && row.turnoverArs !== null ? row.turnoverArs : (series[i] ?? null)));
}

/**
 * La ficha de un papel. Es la misma en el panel lateral y en `/accion/[ticker]`; cada bloque es una tarjeta, y
 * los que se sumen van en esta grilla.
 */
export function EquityProfile({ row, symbol, list, market, fx, currency, onChangeCurrency, session, bonds, onOpenInsiders }: EquityProfileProps) {
  const key: FeedKey = `${list}:${symbol}`;
  const { panel, history } = market;
  const long = useEquityHistory(key);
  const quote = panel?.quotes[symbol] ?? null;
  const adr = list === "stocks" ? (stockListing(symbol)?.adr ?? null) : null;
  const view = useCompanyView({ list, symbol, row, ccl: fx.ccl, bonds });

  // Los retornos salen de la misma historia que la tabla. Mientras esa lista no trajo el papel, sirve la suya.
  const base = hasSeries(history, key) ? history : hasSeries(long.history, key) ? long.history : (history ?? long.history);
  const isWaiting = !hasSeries(base, key) && (long.status === "loading" || market.historyStatus === "loading" || market.historyStatus === "partial");
  const status: HistoryStatus = isWaiting ? "loading" : hasSeries(base, key) || long.status === "ready" || market.historyStatus === "ready" ? "ready" : "error";

  const context = useMemo(
    () => ({ list, panel, fx: { mep: fx.mep, ccl: fx.ccl }, sessionISO: session.iso, isOpen: session.isOpen, elapsed: session.elapsed }),
    [list, panel, fx.mep, fx.ccl, session.iso, session.isOpen, session.elapsed]
  );
  // La variación de la fuente vale si el precio es de esta rueda, con el mismo criterio que la tabla.
  const dayPct = row?.priceDate === session.iso ? (quote?.pctChange ?? null) : null;
  const dayMissing = row?.returns.DAY.missing ?? "noHistory";
  const returns = useMemo(() => {
    const table = equityReturnPanel({ ...context, history: base });
    if (!table) return null;
    return Object.fromEntries(
      EQUITY_CURRENCIES.map(({ value }) => {
        const all = periodReturns(table, key, value, dayPct);
        return [value, dayPct === null ? { ...all, DAY: { pct: null, baseDate: null, missing: dayMissing } } : all];
      })
    ) as Record<EquityCurrency, EquityReturns>;
  }, [context, base, key, dayPct, dayMissing]);

  // El gráfico usa la historia larga. Si no llegó, el año que trae la lista.
  const drawn = hasSeries(long.history, key) ? long.history : base;
  const points = useMemo(() => {
    const table = drawn && equityReturnPanel({ ...context, history: drawn });
    return table ? priceSeries(table, key, currency, turnoverFor(drawn, key, table.dates, row)) : [];
  }, [context, drawn, key, currency, row]);
  const adjustments = useMemo(() => (drawn?.adjustments ?? []).filter((a) => a.key === key), [drawn, key]);
  const events = useMemo<ChartEvent[]>(() => adjustments.map((a) => ({ date: a.date, mark: markOf(a) })), [adjustments]);

  // Sin precio ni historia queda lo que es de la empresa: balances y novedades salen de otra fuente.
  const hasNoMarket = !panel && market.panelStatus === "error" && !base && status === "error";

  const emptyText =
    status === "loading" ? "Cargando la historia de precios…" : status === "error" ? "No llegó la historia de precios." : `Ninguna fuente gratuita trae la historia de ${symbol}: solo está el precio de la rueda.`;
  const usesYear = long.status === "error" && hasSeries(drawn, key) && drawn !== long.history;

  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-4 @4xl:grid-cols-3">
        <div className="min-w-0 @4xl:col-span-3">
          {hasNoMarket ? (
            <NoData text={`No responde ninguna fuente: no hay precio ni historia de ${symbol} para mostrar.`} onRetry={market.refresh} />
          ) : (
            <PriceBlock
              row={row}
              dayPct={dayPct}
              market={market}
              fx={fx}
              session={session}
              controls={
                <Segmented
                  label="Moneda de los retornos, el gráfico y el rango"
                  options={EQUITY_CURRENCIES}
                  value={currency}
                  onChange={onChangeCurrency}
                />
              }
            />
          )}
        </div>
        {view.isCovered && (
          <div className="min-w-0 empty:hidden @4xl:col-span-3">
            <CompanySummary view={view} ccl={fx.ccl} />
          </div>
        )}
        <div className="min-w-0 empty:hidden @4xl:col-span-3">
          <SectionNav sections={hasNoMarket ? view.sections.filter((s) => s.id !== "ficha-retornos") : view.sections} />
        </div>
        {!hasNoMarket && (
          <>
            <ReturnsCard returns={returns} currency={currency} status={status} />
            <EquityChart
              symbol={symbol}
              points={points}
              currency={currency}
              events={events}
              cerDate={drawn?.today.cer != null ? drawn.today.date : null}
              emptyText={emptyText}
              issue={usesYear ? "La historia completa no llegó: se muestra el último año, sin lo operado en cada rueda." : null}
              notes={<PriceNotes symbol={symbol} list={list} feedKey={key} adjustments={adjustments} points={points} sessionISO={session.iso} />}
              className="@4xl:col-span-2"
            />
            <YearRangeCard points={points} currency={currency} status={status} />
            <LiquidityCard row={row} quote={quote} history={base} session={session} className={adr ? "" : "@4xl:col-span-2"} />
            {adr && <AdrCard symbol={symbol} adr={adr} row={row} usd={panel?.adrs[adr.symbol]?.last ?? null} ccl={fx.ccl} />}
          </>
        )}
        <CompanySections view={view} symbol={symbol} list={list} priceArs={row?.last ?? null} ccl={fx.ccl} sessionISO={session.iso} onOpenInsiders={onOpenInsiders} />
      </div>
    </div>
  );
}
