"use client";

import { useMemo, useState, type ReactNode } from "react";
import { FileUp, Plus } from "lucide-react";
import { addDays, format, parseISO } from "date-fns";
import {
  availability,
  exitRows,
  exitSummary,
  VOLUME_SHARES,
  type AvailabilityId,
  type ExitRow,
  type VolumeShare,
} from "@/engine/portfolio/liquidity";
import { dayPctOf, isTotalKnown, missingArsByFx } from "@/engine/portfolio/book";
import { knownTotalArs } from "@/engine/portfolio/portfolioState";
import { atPutHorizon } from "@/engine/putHorizon";
import { addArgBusinessDays } from "@/lib/calendarAR";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import { withoutKnownSplits } from "@/lib/portfolio/splitsStorage";
import { useCorporateRadar } from "@/lib/portfolio/useCorporateRadar";
import type { BookHolding, Ccy, PortfolioBook } from "@/types/portfolio";
import type { BondValuation } from "@/types/turbonos";
import { NavCard } from "./CashPanel";
import type { HistoryState, PortfolioTabProps } from "./context";
import { CorporateRadarCard } from "./CorporateRadarCard";
import { HealthPanel } from "./HealthPanel";
import type { PortfolioNotice } from "./NoticeStack";
import { UpcomingSection, type ImpactSources } from "./UpcomingSection";
import { Card, DataTable, EmptyChart, Kpi, MAIN_COLOR, Segmented, SourceIssue } from "./ui";
import { CardNote } from "../macro/parts";
import { HowItWorks } from "../macro/TrendBlock";

const money = (value: number | null, currency: Ccy, showSign = false) => formatMoney(value, currency, showSign, 0);
const toneClass = (value: number) =>
  Math.abs(value) < 0.5 ? "" : value > 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]";

const CURRENCY_OPTIONS = [
  { value: "ARS", label: "ARS" },
  { value: "USD", label: "USD MEP" },
] as const;

const LINK_BUTTON =
  "inline-flex min-h-8 cursor-pointer items-center text-[0.8125rem] text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]";

export function EmptyPortfolio({
  onImport,
  onAddTrade,
  onAddAsset,
}: {
  onImport: () => void;
  onAddTrade?: () => void;
  onAddAsset: () => void;
}) {
  const paths = [
    {
      icon: FileUp,
      title: "Importar un archivo",
      text: "Bajá de tu broker la tenencia o los movimientos, en CSV o Excel, o completá la plantilla de TURBONOS. Con los movimientos se calcula también cuánto ganaste con cada activo.",
      action: "Elegir el archivo",
      onClick: onImport,
      primary: true,
    },
    ...(onAddTrade
      ? [
          {
            icon: Plus,
            title: "Registrar una operación",
            text: "Bonos, ONs, acciones, CEDEARs o efectivo con fecha de compra. Mide el rendimiento real y calcula cupones y amortizaciones.",
            action: "Cargar operación",
            onClick: onAddTrade,
            primary: false,
          },
        ]
      : []),
    {
      icon: Plus,
      title: "Tenencia sin fecha",
      text: "Acciones, CEDEARs, fondos o efectivo, carga rápida uno por uno. Sin historial de compras no se mide el rendimiento desde la compra.",
      action: "Agregar tenencia",
      onClick: onAddAsset,
      primary: false,
    },
  ];
  return (
    <section aria-labelledby="pf-vacia" className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-5 shadow-[var(--shadow-card)] md:p-8">
      <h3 id="pf-vacia" className="text-[0.9375rem] font-semibold text-[var(--ink-primary)]">
        Todavía no hay nada cargado
      </h3>
      <p className="mt-0.5 text-[0.8125rem] text-[var(--ink-secondary)]">Lo que cargues queda guardado solo en este navegador.</p>
      <div className={`mt-4 grid gap-3 ${onAddTrade ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
        {paths.map(({ icon: Icon, title, text, action, onClick, primary }) => (
          <div key={title} className="flex flex-col rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-4">
            <h4 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
              <Icon aria-hidden className="h-4 w-4 text-[var(--brand-accent)]" />
              {title}
            </h4>
            <p className="mt-1 flex-1 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{text}</p>
            <button
              type="button"
              onClick={onClick}
              className={`mt-3 inline-flex min-h-9 cursor-pointer items-center self-start rounded-lg px-3 text-[0.8125rem] font-medium ${
                primary
                  ? "accent-solid"
                  : "border border-[var(--border-strong)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
              }`}
            >
              {action}
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * Los splits salen de la historia de precios. Sin ella, lo comprado antes de un split queda con la
 * cantidad vieja contra el precio nuevo, y el valor da de menos.
 */
export function SplitNotice({ book, history }: Pick<PortfolioTabProps, "book" | "history">) {
  if (history.panel !== null || withoutKnownSplits(book.holdings, history.splits).length === 0) return null;
  return (
    <SourceIssue
      text={
        history.status === "error"
          ? "No llegó la historia de precios, de donde salen los splits. Si una acción o un CEDEAR tuvo uno después de tu compra, su cantidad y su valor están mal."
          : "Buscando si hubo splits en tus acciones y CEDEARs: las cantidades y el valor pueden cambiar."
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Composición en una barra
// ---------------------------------------------------------------------------

/** Pocos grupos y siempre con el mismo color; el detalle por clase está en Composición. */
const MIX_GROUPS = [
  { label: "Bonos en dólares", color: "var(--data-series-2)" },
  { label: "Bonos en pesos", color: "var(--data-series-1)" },
  { label: "ONs", color: "var(--data-series-6)" },
  { label: "Acciones", color: "var(--data-series-3)" },
  { label: "CEDEARs", color: "var(--data-series-4)" },
  { label: "Fondos y efectivo", color: "var(--data-series-5)" },
  { label: "Otros", color: "var(--ink-muted)" },
] as const;

function mixGroupOf(h: BookHolding, usdBonds: ReadonlySet<string>): (typeof MIX_GROUPS)[number]["label"] {
  switch (h.holdingClass) {
    case "bond":
      return usdBonds.has(h.symbol) ? "Bonos en dólares" : "Bonos en pesos";
    case "on":
      return "ONs";
    case "stock":
      return "Acciones";
    case "cedear":
      return "CEDEARs";
    case "fci":
    case "cash":
      return "Fondos y efectivo";
    case "other":
      return "Otros";
  }
}

const isUsdBond = (v: BondValuation) => v.bond.type === "HARD_DOLLAR" || v.bond.type === "BOPREAL";

function MixBar({ book, usdBonds, onOpen }: { book: PortfolioBook; usdBonds: ReadonlySet<string>; onOpen: () => void }) {
  const parts = MIX_GROUPS.map((g) => {
    const members = book.holdings.filter((h) => mixGroupOf(h, usdBonds) === g.label);
    return { ...g, valueArs: members.reduce((s, h) => s + h.valueArs, 0), weightPct: members.reduce((s, h) => s + h.weightPct, 0) };
  }).filter((p) => p.valueArs > 0);
  if (parts.length === 0) return null;
  return (
    <section
      aria-label="Composición de la cartera"
      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-3 shadow-[var(--shadow-card)]"
    >
      <div aria-hidden className="flex h-2.5 gap-0.5 overflow-hidden rounded-[3px]">
        {parts.map((p) => (
          <div
            key={p.label}
            title={`${p.label}: ${money(p.valueArs, "ARS")} (${formatPct(p.weightPct, 1)})`}
            className="min-w-0.5"
            style={{ flexGrow: p.weightPct, flexBasis: 0, backgroundColor: p.color }}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1">
        <ul className="flex flex-1 flex-wrap items-center gap-x-4 gap-y-1 text-[0.8125rem] text-[var(--ink-secondary)]">
          {parts.map((p) => (
            <li key={p.label} className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-2.5 w-2.5 rounded-[3px]" style={{ backgroundColor: p.color }} />
              {p.label}
              <span className="font-mono tabular-nums text-[var(--ink-primary)]">{formatPct(p.weightPct, 1)}</span>
            </li>
          ))}
          {book.holdings.some((h) => h.valueArs < 0) && <li>Sin contar la caja negativa</li>}
        </ul>
        <button type="button" onClick={onOpen} className={LINK_BUTTON}>
          Ver composición
        </button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Resultado y tasa
// ---------------------------------------------------------------------------

interface BondYield {
  label: string;
  teaPct: number | null;
  /** Qué parte de la cartera promedia, en %. */
  /** null: falta un precio o un dólar para saber cuánto pesa. */
  coveragePct: number | null;
}

/** El promedio es el del libro; acá solo se mide cuánto de la cartera entra en él. */
function bondYields(book: PortfolioBook, valuations: readonly BondValuation[]): BondYield[] {
  const usd = new Map(valuations.filter((v) => atPutHorizon(v).impliedTEA !== null).map((v) => [v.bond.ticker, isUsdBond(v)]));
  const isKnown = isTotalKnown(book);
  const coverage = (wantUsd: boolean) =>
    !isKnown ? null : book.holdings
      .filter((h) => h.species !== null && usd.get(h.symbol) === wantUsd)
      .reduce((s, h) => s + h.weightPct, 0);
  return [
    { label: "En dólares", teaPct: book.ledger.weightedTirUsdPct, coveragePct: coverage(true) },
    { label: "En pesos", teaPct: book.ledger.weightedTirArsPct, coveragePct: coverage(false) },
  ];
}

/** Los gastos sueltos, las cauciones y las rentas del efectivo también son resultado, aunque no haya ningún activo. */
const hasCashResult = (book: PortfolioBook) => book.cashResult.ars !== 0 || book.cashResult.usd !== 0 || book.cashResult.missingFx > 0;

/** Sin ningún costo ni resultado en esa moneda, un 0 no sería un dato. */
const hasResultIn = (book: PortfolioBook, currency: Ccy) =>
  currency === "ARS" ? book.investedArs > 0 || book.totalPnlArs !== 0 : book.investedUsd > 0 || book.totalPnlUsd !== 0;

function ResultCard({ book, yields }: { book: PortfolioBook; yields: BondYield[] }) {
  const rows = [
    { label: "No realizado", ars: book.unrealizedArs, usd: book.unrealizedUsd },
    { label: "Realizado", ars: book.realizedArs, usd: book.realizedUsd },
    { label: "Rentas cobradas", ars: book.incomeArs, usd: book.incomeUsd },
    ...(hasCashResult(book) ? [{ label: "Gastos e intereses", ars: book.cashResult.ars, usd: book.cashResult.usd }] : []),
    { label: "Total", ars: book.totalPnlArs, usd: book.totalPnlUsd },
  ];
  const hasCost = book.investedArs > 0 || hasCashResult(book);
  const cell = (row: (typeof rows)[number], currency: Ccy) => {
    if (!hasResultIn(book, currency)) return "sin dato";
    const value = currency === "ARS" ? row.ars : row.usd;
    return <span className={`whitespace-nowrap ${toneClass(value)} ${row.label === "Total" ? "font-semibold" : ""}`}>{money(value, currency, true)}</span>;
  };
  return (
    <Card id="pf-resultado" title="Resultado desde la compra" note="Con gastos. Cada compra, al MEP de su día.">
      {hasCost ? (
        <DataTable
          caption="Resultado de la cartera, en pesos y en dólares"
          rows={rows}
          rowKey={(r) => r.label}
          columns={[
            { key: "que", header: "", align: "left", cell: (r) => <span className={r.label === "Total" ? "font-semibold" : ""}>{r.label}</span> },
            { key: "ars", header: "ARS", cell: (r) => cell(r, "ARS") },
            { key: "usd", header: "USD MEP", cell: (r) => cell(r, "USD") },
          ]}
        />
      ) : (
        <p className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2.5 text-[0.8125rem] text-[var(--ink-secondary)]">
          {book.withoutPrice.length > 0 ? "Sin dato: ninguna tenencia tiene a la vez precio de compra y precio de hoy." : "Sin dato: ninguna tenencia tiene precio de compra. Se carga en Tenencias."}
        </p>
      )}
      {book.cashResult.missingFx > 0 && (
        <CardNote>
          Falta el dólar de {book.cashResult.missingFx === 1 ? "un gasto o interés" : `${book.cashResult.missingFx} gastos o intereses`}: ese importe no está en las dos monedas.
        </CardNote>
      )}
      <h4 className="mt-3 text-[0.8125rem] font-medium text-[var(--ink-primary)]">TIR promedio de bonos y ONs</h4>
      <dl className="mt-1 space-y-0.5 text-[0.8125rem]">
        {yields.map((y) => (
          <div key={y.label} className="flex items-baseline gap-2">
            <dt className="text-[var(--ink-secondary)]">{y.label}</dt>
            <dd className="flex flex-1 items-baseline justify-between gap-2">
              <span className="text-xs text-[var(--ink-secondary)]">{y.teaPct !== null && y.coveragePct !== null && `${formatPct(y.coveragePct, 0)} de la cartera`}</span>
              <span className="font-mono text-base font-semibold tabular-nums text-[var(--ink-primary)]">
                {y.teaPct === null ? "—" : formatPct(y.teaPct, 1)}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      <HowItWorks>
        El resultado suma los gastos y los impuestos sueltos, el interés de las cauciones y las rentas del efectivo. No incluye lo que cambian en pesos los dólares en efectivo. La TIR es efectiva anual, por valor. En CER, TAMAR y dólar linked usa las proyecciones del escenario.
      </HowItWorks>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Los que más suman y más restan
// ---------------------------------------------------------------------------

type MoverSpan = "dia" | "total";
interface Mover {
  key: string;
  label: string;
  value: number;
}

const MOVERS_SHOWN = 5;

function buildMovers(book: PortfolioBook, span: MoverSpan, currency: Ccy): Mover[] {
  if (span === "total") {
    return book.results.map((r) => ({ key: r.key, label: r.symbol, value: currency === "ARS" ? r.totalArs : r.totalUsd }));
  }
  return book.holdings.flatMap((h) => {
    const value = currency === "ARS" ? h.dayPnlArs : h.dayPnlUsd;
    if (value === null) return [];
    return [{ key: h.key, label: h.symbol, value }];
  });
}

function MoverList({ title, rows, scale, currency }: { title: string; rows: Mover[]; scale: number; currency: Ccy }) {
  return (
    <div className="min-w-0">
      <h4 className="text-[0.8125rem] font-medium text-[var(--ink-secondary)]">{title}</h4>
      {rows.length === 0 ? (
        <p className="mt-1.5 text-[0.8125rem] text-[var(--ink-secondary)]">Ninguno.</p>
      ) : (
        <ul className="mt-1.5 space-y-2">
          {rows.map((m) => (
            <li key={m.key}>
              <div className="flex items-baseline justify-between gap-3 text-[0.8125rem]">
                <span className="min-w-0 truncate text-[var(--ink-primary)]">{m.label}</span>
                <span className={`shrink-0 font-mono tabular-nums ${toneClass(m.value)}`}>{money(m.value, currency, true)}</span>
              </div>
              <div aria-hidden className="mt-1 h-1 rounded-full bg-[var(--surface-subtle)]">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.max(1, (Math.abs(m.value) / scale) * 100)}%`,
                    backgroundColor: m.value > 0 ? "var(--signal-pos)" : "var(--signal-neg)",
                  }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MoversCard({
  book,
  onOpen,
  displayCurrency,
  onDisplayCurrency,
}: {
  book: PortfolioBook;
  onOpen: () => void;
  displayCurrency?: Ccy;
  onDisplayCurrency?: (currency: Ccy) => void;
}) {
  const [span, setSpan] = useState<MoverSpan>("dia");
  const [localCurrency, setLocalCurrency] = useState<Ccy>("ARS");
  const currency = displayCurrency ?? localCurrency;
  const setCurrency = onDisplayCurrency ?? setLocalCurrency;
  const movers = buildMovers(book, span, currency).filter((m) => Math.abs(m.value) >= 0.5);
  const up = movers.filter((m) => m.value > 0).sort((a, b) => b.value - a.value).slice(0, MOVERS_SHOWN);
  const down = movers.filter((m) => m.value < 0).sort((a, b) => a.value - b.value).slice(0, MOVERS_SHOWN);
  const scale = Math.max(...[...up, ...down].map((m) => Math.abs(m.value)), 0);
  return (
    <Card
      id="pf-aportes"
      title="Qué suma y qué resta"
      note={span === "dia" ? `Resultado de cada activo en la rueda del ${formatDayMonth(book.dateISO)}.` : "Resultado de cada activo desde la compra, ventas y rentas incluidas."}
    >
      <div className="mb-3 flex flex-wrap gap-2">
        <Segmented
          label="Período"
          options={[
            { value: "dia", label: "Día" },
            { value: "total", label: "Total" },
          ]}
          value={span}
          onChange={setSpan}
        />
        <Segmented label="Moneda" options={CURRENCY_OPTIONS} value={currency} onChange={setCurrency} />
      </div>
      {movers.length === 0 ? (
        <EmptyChart text={span === "dia" ? "Todavía no hay variación del día de ningún activo." : book.withoutPrice.length > 0 ? "Falta el precio de compra o el de hoy." : "Falta el precio de compra de las tenencias."} />
      ) : (
        <div className="grid grid-cols-2 gap-x-6">
          <MoverList title="Suman" rows={up} scale={scale} currency={currency} />
          <MoverList title="Restan" rows={down} scale={scale} currency={currency} />
        </div>
      )}
      <div className="mt-auto pt-2">
        <button type="button" onClick={onOpen} className={LINK_BUTTON}>
          Ver el aporte de cada activo
        </button>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Próximos cobros
// ---------------------------------------------------------------------------

const PAYMENTS_SHOWN = 3;

function CashflowCard({ book, onOpen }: { book: PortfolioBook; onOpen: () => void }) {
  const { upcomingCashflows, next12mArs, next12mUsd } = book.ledger;
  const upcoming = upcomingCashflows.filter((c) => c.date > book.dateISO);
  const until = (days: number) => format(addDays(parseISO(book.dateISO), days), "yyyy-MM-dd");
  const sum = (days: number, currency: Ccy) =>
    upcoming.filter((c) => c.currency === currency && c.date <= until(days)).reduce((s, c) => s + c.totalAmount, 0);
  const rows = [
    { label: "30 días", ars: sum(30, "ARS"), usd: sum(30, "USD") },
    { label: "90 días", ars: sum(90, "ARS"), usd: sum(90, "USD") },
    { label: "12 meses", ars: next12mArs, usd: next12mUsd },
  ];
  const amount = (value: number, currency: Ccy) => (value > 0 ? money(value, currency) : "—");
  return (
    <Card id="pf-cobros" title="Próximos cobros" note="Bonos y ONs, acumulado desde hoy.">
      {upcoming.length === 0 ? (
        <EmptyChart text="No hay cobros por delante: solo se calculan los de bonos y ONs." />
      ) : (
        <>
          <DataTable
            caption="Cobros acumulados a 30 días, 90 días y 12 meses"
            rows={rows}
            rowKey={(r) => r.label}
            columns={[
              { key: "plazo", header: "", align: "left", cell: (r) => r.label },
              { key: "ars", header: "Pesos", cell: (r) => amount(r.ars, "ARS") },
              { key: "usd", header: "Dólares", cell: (r) => amount(r.usd, "USD") },
            ]}
          />
          <h4 className="mt-3 text-[0.8125rem] font-medium text-[var(--ink-primary)]">Los que siguen</h4>
          <ul className="mt-1 space-y-1 text-[0.8125rem]">
            {upcoming.slice(0, PAYMENTS_SHOWN).map((c) => (
              <li key={`${c.date}-${c.ticker}-${c.currency}`} className="flex items-baseline justify-between gap-3">
                <span className="text-[var(--ink-primary)]">
                  <span className="mr-2.5 font-mono tabular-nums text-[var(--ink-secondary)]">{formatDateAR(c.date)}</span>
                  {c.ticker}
                </span>
                <span className="shrink-0 font-mono tabular-nums text-[var(--ink-primary)]">{money(c.totalAmount, c.currency)}</span>
              </li>
            ))}
          </ul>
          <HowItWorks>
            CER, TAMAR y dólar linked, con las proyecciones del escenario. No incluye dividendos.
          </HowItWorks>
        </>
      )}
      <div className="mt-auto pt-2">
        <button type="button" onClick={onOpen} className={LINK_BUTTON}>
          Ver el calendario de cobros
        </button>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Liquidez
// ---------------------------------------------------------------------------

const AVAILABILITY_TEXT: Record<AvailabilityId, { label: string; note: string }> = {
  today: { label: "Hoy", note: "Efectivo y fondos de mercado de dinero" },
  nextDay: { label: "A 24 horas", note: "Lo que se vende en rueda y se cobra al día hábil siguiente, y lo que vence hasta ese día" },
  dated: { label: "Con fecha", note: "Cauciones y cobros pendientes: entran" },
  fund: { label: "Según el fondo", note: "Fondos sin rescate en el día confirmado" },
  none: { label: "Sin mercado", note: "Sin cotización: va a un precio guardado o teórico" },
};

const EXIT_ROWS_SHOWN = 6;
const sessionsText = (r: ExitRow) =>
  r.sessions === null ? "sin dato" : r.sessions < 1 ? "menos de 1" : formatNumberAR(r.sessions, r.sessions < 10 ? 1 : 0);

/** "el 21/01/2027", o entre qué fechas si son varias. */
function datesOf(members: readonly BookHolding[]): string {
  const dates = members.flatMap((h) => h.availableISO ?? []).sort();
  const [first, last] = [dates[0], dates.at(-1)];
  if (!first || !last) return "en su vencimiento";
  return first === last ? `el ${formatDateAR(first)}` : `entre el ${formatDateAR(first)} y el ${formatDateAR(last)}`;
}

function LiquidityCard({
  book,
  todayISO,
  history,
  moneyMarketFunds,
}: {
  book: PortfolioBook;
  todayISO: string;
  history: HistoryState;
  moneyMarketFunds?: ReadonlySet<string>;
}) {
  const [share, setShare] = useState<`${VolumeShare}`>("20");
  const [showAll, setShowAll] = useState(false);
  const isKnown = isTotalKnown(book);
  const buckets = availability(book.holdings, addArgBusinessDays(todayISO, 1), moneyMarketFunds);
  const rows = exitRows(book.holdings, Number(share), history.panel?.history.normalTurnover);
  const { inOneSessionPct, withoutVolume } = exitSummary(rows);
  return (
    <Card
      id="pf-liquidez"
      title="Liquidez"
      note="Qué parte es plata disponible, y cuánto tardarías en vender cada tenencia sin pasarte de una parte de lo que se opera."
      controls={
        <Segmented
          label="Parte de lo operado que venderías por rueda"
          options={VOLUME_SHARES.map((s) => ({ value: `${s}` as const, label: `${s}%` }))}
          value={share}
          onChange={setShare}
        />
      }
    >
      <div className="grid gap-x-8 gap-y-5 lg:grid-cols-[2fr_3fr]">
        <ul className="space-y-3">
          {buckets.map((b) => (
            <li key={b.id}>
              <div className="flex items-baseline justify-between gap-3 text-[0.8125rem]">
                <span className="font-medium text-[var(--ink-primary)]">{AVAILABILITY_TEXT[b.id].label}</span>
                <span className="font-mono tabular-nums text-[var(--ink-primary)]">
                  {money(b.valueArs, "ARS")}
                  {isKnown && <span className="ml-3 inline-block w-12 text-right">{formatPct(b.weightPct, 1)}</span>}
                </span>
              </div>
              {isKnown && (
                <div aria-hidden className="mt-1 h-1.5 rounded-full bg-[var(--surface-subtle)]">
                  <div className="h-full rounded-full" style={{ width: `${Math.max(0.5, b.weightPct)}%`, backgroundColor: MAIN_COLOR }} />
                </div>
              )}
              <p className="mt-1 text-xs text-[var(--ink-secondary)]">{AVAILABILITY_TEXT[b.id].note}{b.id === "dated" && ` ${datesOf(b.members)}`}</p>
            </li>
          ))}
        </ul>
        <div className="min-w-0">
          {rows.length === 0 ? (
            <EmptyChart text="No hay tenencias que se vendan en rueda." />
          ) : (
            <>
              <DataTable
                caption={`Ruedas para vender cada tenencia tomando el ${share}% de lo operado`}
                rows={showAll ? rows : rows.slice(0, EXIT_ROWS_SHOWN)}
                rowKey={(r) => r.key}
                columns={[
                  { key: "activo", header: "Activo", align: "left", cell: (r: ExitRow) => r.symbol },
                  { key: "valor", header: "Tu tenencia", cell: (r) => money(r.valueArs, "ARS") },
                  {
                    key: "operado",
                    header: "Operado",
                    className: "max-md:hidden",
                    cell: (r) =>
                      r.tradedArs === null ? (
                        "sin dato"
                      ) : (
                        <>
                          {money(r.tradedArs, "ARS")}
                          <span className="block text-xs text-[var(--ink-secondary)]">
                            {r.volumeBasis === "20r" ? `med. ${r.volumeSessions} ruedas` : "1 rueda"}
                            {r.rarelyTrades && `; operó en ${r.rarelyTrades.traded} de ${r.rarelyTrades.sessions}`}
                          </span>
                        </>
                      ),
                  },
                  { key: "ruedas", header: "Ruedas para vender", cell: sessionsText },
                ]}
              />
              {rows.length > EXIT_ROWS_SHOWN && (
                <button type="button" onClick={() => setShowAll((v) => !v)} className={LINK_BUTTON}>
                  {showAll ? "Ver menos" : `Ver las ${rows.length}`}
                </button>
              )}
            </>
          )}
          <p className="mt-2 text-xs leading-snug text-[var(--ink-secondary)]">
            {inOneSessionPct !== null && (
              <>
                Tomando el {share}% de lo operado, en una rueda venderías el {formatPct(inOneSessionPct, 0)} de lo que tiene volumen.{" "}
              </>
            )}
            {withoutVolume.length > 0 && <>Sin dato de lo operado: {withoutVolume.join(", ")}. </>}
            Lo operado es la mediana de hasta 20 ruedas previas{rows.some((r) => r.volumeBasis === "1r") && <>; donde dice “1 rueda”, lo de la rueda del {formatDayMonth(book.dateISO)}</>}.
          </p>
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------

export function OverviewTab({
  book,
  v2,
  onDeposit,
  history,
  valuations,
  catalog,
  todayISO,
  onOpenTab,
  onImport,
  onAddTrade,
  onAddAsset,
  moneyMarketFunds,
  displayCurrency,
  onDisplayCurrency,
  extraNotices = [],
  impact,
}: PortfolioTabProps & {
  /** Hoy en Buenos Aires. El libro lleva la fecha de la última rueda. */
  todayISO: string;
  onImport: () => void;
  onAddTrade?: () => void;
  onAddAsset: () => void;
  /** Abre el formulario para cargar un depósito. */
  onDeposit: () => void;
  /** Fondos que rescatan en el día. Sin esta lista, ningún fondo cuenta como disponible hoy. */
  moneyMarketFunds?: ReadonlySet<string>;
  /** Avisos operativos no cubiertos por los 8 controles de HealthPanel. */
  extraNotices?: readonly PortfolioNotice[];
  /** Con qué se mide cuánto mueve cada dato a la cartera. */
  impact: ImpactSources;
}) {
  const usdBonds = useMemo(() => new Set(valuations.filter(isUsdBond).map((v) => v.bond.ticker)), [valuations]);
  const yields = useMemo(() => bondYields(book, valuations), [book, valuations]);
  const corporateRadar = useCorporateRadar(book.holdings);
  if (book.holdings.length === 0 && book.results.length === 0) return <EmptyPortfolio onImport={onImport} onAddTrade={onAddTrade} onAddAsset={onAddAsset} />;

  const { fx, holdings } = book;
  const splitNotice: PortfolioNotice | null =
    history.panel === null && withoutKnownSplits(book.holdings, history.splits).length > 0
      ? {
          isOn: true,
          title: history.status === "error" ? "splits sin verificar" : "verificando splits",
          body:
            history.status === "error"
              ? "No llegó la historia de precios, de donde salen los splits. Si una acción o un CEDEAR tuvo uno después de tu compra, su cantidad y su valor están mal."
              : "Buscando si hubo splits en tus acciones y CEDEARs: las cantidades y el valor pueden cambiar.",
        }
      : null;
  const panelNotices = splitNotice ? [...extraNotices, splitNotice] : extraNotices;
  const today = availability(holdings, addArgBusinessDays(todayISO, 1), moneyMarketFunds).find((b) => b.id === "today");
  const unpriced = holdings.filter((h) => h.price === null && !h.missingLiveFx).map((h) => h.symbol);
  const unmeasured = holdings.filter((h) => h.holdingClass !== "cash" && (h.price === null || missingArsByFx(h))).map((h) => h.symbol);
  const dayUsdPct = book.dayPnlUsd === null ? null : dayPctOf(holdings, "USD");
  const hasCost = book.returnArsPct !== null || hasCashResult(book);
  const cashText = [
    book.cashArs > 0 ? money(book.cashArs, "ARS") : null,
    book.cashUsd > 0 ? money(book.cashUsd, "USD") : null,
  ].filter((t) => t !== null);

  const inCaucion = holdings.filter((h) => h.cashKind === "caucion");
  const totalArs = knownTotalArs(v2.snapshot, book);
  // Sin el total, la variación de una parte de la cartera no es la del día.
  const hasDay = totalArs !== null && book.dayPct !== null && book.dayCoveragePct > 0;
  const isUnpriced = totalArs === null && unpriced.length > 0;
  const usdValues: Array<[string, number | null]> = [
    ["MEP", fx.mep === null || totalArs === null ? null : totalArs / fx.mep],
    ["CCL", fx.ccl === null || totalArs === null ? null : totalArs / fx.ccl],
    ["oficial", fx.official === null || totalArs === null ? null : totalArs / fx.official],
  ];
  const signed = (value: number, currency: Ccy): ReactNode => <span className={toneClass(value)}>{money(value, currency, true)}</span>;

  return (
    <div className="space-y-3">
      <HealthPanel v2={v2} onDeposit={onDeposit} extraNotices={panelNotices} />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-[1.3fr_1fr_1fr_1fr]">
        <div className="col-span-2 grid xl:col-span-1">
          <Kpi
            label={v2.cashMode === "full" ? "Valor de mercado (NAV)" : "Valor de mercado, sin la caja"}
            value={totalArs === null ? "sin dato" : money(totalArs, "ARS")}
            hint={
              <>
                <span className="flex flex-wrap gap-x-3">
                  {usdValues.map(([label, value]) => (
                    <span key={label} className="whitespace-nowrap">
                      <span className="font-medium tabular-nums text-[var(--ink-primary)]">{value === null ? "sin dato" : money(value, "USD")}</span> al {label}
                    </span>
                  ))}
                </span>
                {unpriced.length > 0 && <span className="block text-[var(--signal-warn)]">Sin precio y fuera del total: {unpriced.join(", ")}</span>}
              </>
            }
          />
        </div>
        <Kpi
          label={`Resultado del día (${formatDayMonth(book.dateISO)})`}
          value={!hasDay ? "sin dato" : money(book.dayPnlArs, "ARS", true)}
          tone={hasDay ? book.dayPnlArs : null}
          hint={
            hasDay && (
              <>
                {formatPct(book.dayPct, 2, true)} en pesos
                <span className="block">
                  {book.dayPnlUsd === null ? "sin dato en dólares" : <>{signed(book.dayPnlUsd, "USD")}, {formatPct(dayUsdPct, 2, true)} en dólares</>}
                </span>
                {book.daySoldOut.length > 0 && <span className="block">Sin contar lo vendido entero: {book.daySoldOut.join(", ")}</span>}
                {book.dayCoveragePct < 99.5 && <span className="block">Mide el {formatPct(book.dayCoveragePct, 0)} de la cartera</span>}
              </>
            )
          }
        />
        <Kpi
          label="Resultado total"
          value={hasCost ? money(book.totalPnlArs, "ARS", true) : "sin dato"}
          tone={hasCost ? book.totalPnlArs : null}
          hint={
            hasCost ? (
              <>
                {book.returnArsPct !== null && `${formatPct(book.returnArsPct, 1, true)} en pesos`}
                <span className="block">
                  {hasResultIn(book, "USD") ? (
                    <>
                      {signed(book.totalPnlUsd, "USD")}
                      {book.returnUsdPct !== null && `, ${formatPct(book.returnUsdPct, 1, true)}`} en dólares
                    </>
                  ) : (
                    "sin dato en dólares"
                  )}
                </span>
                {book.withoutCost.length > 0 && (
                  <span className="block" title={book.withoutCost.join(", ")}>
                    Sin contar {book.withoutCost.length === 1 ? "1 activo" : `${book.withoutCost.length} activos`} sin costo
                  </span>
                )}
                {unmeasured.length > 0 && (
                  <span className="block" title={unmeasured.join(", ")}>
                    Sin contar {unmeasured.length === 1 ? "1 activo" : `${unmeasured.length} activos`} sin precio o sin dólar
                  </span>
                )}
              </>
            ) : (
              isUnpriced ? "Falta el precio de hoy" : "Falta el precio de compra"
            )
          }
        />
        <div className="col-span-2 grid xl:col-span-1">
          <Kpi
            label="Disponible hoy"
            value={money(today?.valueArs ?? 0, "ARS")}
            hint={
              <>
                {totalArs === null ? "Falta un precio o un dólar para saber qué parte es" : `${formatPct(today?.weightPct ?? 0, 1)} de la cartera`}
                <span className="block">{v2.cashMode === "invested_only" ? "La caja está fuera de la cuenta" : cashText.length > 0 ? `Efectivo: ${cashText.join(" y ")}` : v2.snapshot.cashTotal < 0 ? "La caja está en negativo" : "Sin efectivo cargado"}</span>
                {inCaucion.length > 0 && (
                  <span className="block">
                    En caución: {money(inCaucion.reduce((s, h) => s + h.valueArs, 0), "ARS")}, {inCaucion.length === 1 ? "vence" : "vencen"} {datesOf(inCaucion)}
                  </span>
                )}
              </>
            }
          />
        </div>
      </div>

      {totalArs !== null && <MixBar book={book} usdBonds={usdBonds} onOpen={() => onOpenTab("composicion")} />}

      <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-4">
        <NavCard v2={v2} book={book} onOpen={() => onOpenTab("tenencias")} />
        <ResultCard book={book} yields={yields} />
        <MoversCard book={book} onOpen={() => onOpenTab("rendimiento")} displayCurrency={displayCurrency} onDisplayCurrency={onDisplayCurrency} />
        <CashflowCard book={book} onOpen={() => onOpenTab("cobros")} />
      </div>

      <UpcomingSection
        book={book}
        catalog={catalog}
        valuations={valuations}
        history={history}
        displayCurrency={displayCurrency}
        onDisplayCurrency={onDisplayCurrency}
        todayISO={todayISO}
        corporateUpcoming={corporateRadar.data?.upcoming}
        impact={impact}
      />

      <CorporateRadarCard book={book} radar={corporateRadar} todayISO={todayISO} hideUpcomingInAll />

      <LiquidityCard book={book} todayISO={todayISO} history={history} moneyMarketFunds={moneyMarketFunds} />
    </div>
  );
}
