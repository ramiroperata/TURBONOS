"use client";

import { useMemo, useState, type ReactNode } from "react";
import { DESK_BUTTON } from "@/components/macro/CopyButton";
import { HowItWorks, pctTick, TrendBlock } from "@/components/macro/TrendBlock";
import { closeRounded, contribute, type ContributionGrouping, type ContributionRead, type ContributionRow } from "@/engine/portfolio/contribution";
import {
  compareReturns,
  MIN_COMMON_SESSIONS,
  oddTrades,
  readBenchmark,
  sinceBuyLegs,
  trackActual,
  trackToday,
  type LeftOut,
  type LeftOutReason,
  type OddTrade,
  type PeriodId,
} from "@/engine/portfolio/performance";
import { attributeBonds } from "@/engine/portfolio/bondAttribution";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { withoutKnownSplits } from "@/lib/portfolio/splitsStorage";
import { BASE_CURRENCIES } from "@/engine/portfolio/returnSeries";
import type { Benchmark, ReturnCurrency } from "@/types/portfolio";
import type { BaseCurrency } from "@/types/portfolioV2";
import type { UstCurve } from "@/types/turbonos";
import { BondAttributionCard } from "./BondAttributionCard";
import { BenchmarkEditor, refLabel } from "./BenchmarkEditor";
import { ReturnsPanel } from "./ReturnsPanel";
import type { PortfolioTabProps } from "./context";
import { Card, DataTable, EmptyChart, Kpi, MAIN_COLOR, REFERENCE_COLOR, Segmented, SignedNumber, SourceIssue, type DataColumn } from "./ui";
import { CardNote } from "@/components/macro/parts";

type View = "actual" | "today";

const CURRENCIES: ReadonlyArray<{ value: ReturnCurrency; label: string; header: string }> = [
  { value: "ARS", label: "Pesos", header: "Pesos" },
  { value: "MEP", label: "Dólar MEP", header: "MEP" },
  { value: "CCL", label: "Dólar CCL", header: "CCL" },
  { value: "OFFICIAL", label: "Dólar oficial", header: "Oficial" },
  { value: "REAL", label: "Pesos reales (CER)", header: "Real" },
];
const PERIODS: ReadonlyArray<{ value: Exclude<PeriodId, "MAX">; label: string; row: string }> = [
  { value: "1M", label: "1M", row: "1 mes" },
  { value: "3M", label: "3M", row: "3 meses" },
  { value: "6M", label: "6M", row: "6 meses" },
  { value: "YTD", label: "Año", row: "En el año" },
  { value: "1Y", label: "1A", row: "1 año" },
  { value: "3Y", label: "3A", row: "3 años" },
];
/** Lo que se compara rueda por rueda necesita un índice diario: el IPC no lo tiene. */
const CURRENCY_OF: Record<Exclude<BaseCurrency, "REAL_IPC">, ReturnCurrency> = { ARS: "ARS", MEP: "MEP", CCL: "CCL", REAL_CER: "REAL" };
/** Sin compras no hay "desde la compra": la cartera de hoy arranca mirando un año. */
const DEFAULT_TODAY_PERIOD: PeriodId = "1Y";

const VIEW_NOTE: Record<View, string> = {
  actual: "Solo los activos, con tus compras, ventas y cobros en su fecha. La caja no entra: está en el rendimiento de arriba.",
  today: "No es lo que ganaste: es cómo se habrían movido las tenencias de hoy, con las mismas cantidades y los pagos reinvertidos.",
};

const LEFT_OUT_TEXT: Record<LeftOutReason, string> = {
  noHistory: "sin historia de precios",
  undated: "sin fecha de compra",
  gaps: "con huecos en su historia",
  late: "con historia más corta que el período",
  noFx: "sin el tipo de cambio de la compra",
  noPrice: "sin precio de hoy",
};

const pp = (v: number, decimals = 2) => <SignedNumber value={v} decimals={decimals} suffix=" pp" />;
const signedPct = (v: number | null, decimals = 2) => (v === null ? "—" : <SignedNumber value={v} decimals={decimals} suffix="%" />);
const shortName = (b: Benchmark) => (b.custom ? b.name : b.name.replace(/ \(.*\)$/, ""));

function describeLeftOut(rows: readonly LeftOut[]): string {
  const groups = new Map<LeftOutReason, LeftOut[]>();
  for (const row of rows) groups.set(row.reason, [...(groups.get(row.reason) ?? []), row]);
  return [...groups]
    .map(([reason, list]) => {
      const names = list.map((l) => (reason === "noPrice" ? l.symbol : `${l.symbol} (${l.isOpen ? `${formatNumberAR(l.weightPct, 1)}%` : "cerrada"})`)).join(", ");
      return `${names}, ${LEFT_OUT_TEXT[reason]}`;
    })
    .join("; ");
}

const tickerOf = (key: string) => key.split(":")[1];

/** "la compra de SPY del 03/12/2025, a 0,36 veces el cierre de ese día" */
const describeOddTrade = ({ key, date, side, ratio }: OddTrade) =>
  `la ${side === "BUY" ? "compra" : "venta"} de ${tickerOf(key)} del ${formatDateAR(date)}, a ${formatNumberAR(ratio, 2)} veces el cierre de ese día`;

export interface PerformanceUiState {
  view: View;
  period: PeriodId;
  chosenBase: BaseCurrency | null;
}

interface PerformanceTabProps extends PortfolioTabProps {
  /** Los de la app y los propios. */
  benchmarks: Benchmark[];
  selectedBenchmarkId: string;
  onSelectBenchmark: (id: string) => void;
  /** Recibe solo los propios. */
  onSaveBenchmarks: (list: Benchmark[]) => void;
  /** Para la tasa sin riesgo en dólares. */
  ustCurve: UstCurve | null;
  onDeposit: () => void;
  uiState?: PerformanceUiState;
  onUiState?: (patch: Partial<PerformanceUiState>) => void;
}

export function PerformanceTab({
  book,
  v2,
  ustCurve,
  onDeposit,
  history,
  catalog,
  benchmarks,
  selectedBenchmarkId,
  onSelectBenchmark,
  onSaveBenchmarks,
  onOpenTab,
  uiState,
  onUiState,
}: PerformanceTabProps) {
  const hasTrades = book.moves.some((m) => m.kind === "BUY");
  const [localView, setLocalView] = useState<View>("actual");
  const [localPeriod, setLocalPeriod] = useState<PeriodId>("MAX");
  const [localBase, setLocalBase] = useState<BaseCurrency | null>(null);
  const chosenView = uiState?.view ?? localView;
  const setView = (next: View) => (onUiState ? onUiState({ view: next }) : setLocalView(next));
  const chosenPeriod = uiState?.period ?? localPeriod;
  const setPeriod = (next: PeriodId) => (onUiState ? onUiState({ period: next }) : setLocalPeriod(next));
  const chosenBase = uiState !== undefined ? uiState.chosenBase : localBase;
  const setBase = (next: BaseCurrency | null) => (onUiState ? onUiState({ chosenBase: next }) : setLocalBase(next));
  const base = chosenBase ?? v2.baseCurrency;
  const currency = CURRENCY_OF[base === "REAL_IPC" ? "REAL_CER" : base];
  const [isEditing, setIsEditing] = useState(false);
  const view: View = hasTrades ? chosenView : "today";
  const period = view === "today" && chosenPeriod === "MAX" ? DEFAULT_TODAY_PERIOD : chosenPeriod;
  const { panel } = history;
  const benchmark = benchmarks.find((b) => b.id === selectedBenchmarkId) ?? benchmarks[0];

  const tracks = useMemo(() => {
    if (!panel || panel.dates.length < 2) return null;
    const build = view === "actual" ? trackActual : trackToday;
    return new Map(CURRENCIES.map(({ value }) => [value, build(book, panel, catalog, value)]));
  }, [book, panel, catalog, view]);
  const read = useMemo(() => tracks?.get(currency)?.read(period) ?? null, [tracks, currency, period]);
  const reference = useMemo(
    () => (panel && read && benchmark ? readBenchmark(panel, benchmark, currency, read.baseIndex) : null),
    [panel, read, benchmark, currency]
  );
  const sinceBuy = useMemo(() => sinceBuyLegs(book, panel, catalog, currency), [book, panel, catalog, currency]);

  if (book.holdings.length === 0 && book.results.length === 0) {
    return <EmptyChart text="Todavía no hay nada en la cartera: importá la tenencia o cargá una operación para ver el rendimiento." />;
  }

  const isSinceBuy = view === "actual" && period === "MAX";
  // Los splits vienen con la historia: sin ellos, el resultado de un papel que tuvo uno está mal.
  const lacksSplits = !panel && withoutKnownSplits(book.holdings, history.splits).length > 0;
  const isWaiting = lacksSplits && history.status === "loading";
  const legs = isWaiting ? [] : isSinceBuy ? sinceBuy.legs : (read?.legs ?? []);
  const legsLeftOut = isSinceBuy ? sinceBuy.leftOut : (read?.legsLeftOut ?? []);
  const total = contribute(legs, "asset");
  const attribution = panel && read ? attributeBonds(legs, read.held, panel, catalog, currency) : null;
  const isDollar = currency !== "ARS" && currency !== "REAL";
  const money = (v: number | null, showSign = true) => formatMoney(v, isDollar ? "USD" : "ARS", showSign, 0);
  const currencyLabel = CURRENCIES.find((c) => c.value === currency)!.label.toLowerCase().replace("mep", "MEP").replace("ccl", "CCL").replace("cer", "CER");
  const startISO = panel && read ? panel.dates[read.baseIndex] : null;
  const endISO = panel?.dates.at(-1) ?? null;
  const span = startISO && endISO ? `${formatDateAR(startISO)} a ${formatDateAR(endISO)}` : null;
  const own = read?.total ?? null;
  // Resta de lo que se ve: con los decimales de atrás podía dar un centésimo distinto.
  const shown = (v: number) => Math.round(v * 10_000) / 100;
  const excess = own !== null && reference ? shown(own) - shown(reference.total) : null;
  const capital = isSinceBuy ? "lo invertido" : view === "actual" ? "el capital medio" : "el valor inicial";
  const missingTickers = benchmark.components.flatMap((c) =>
    c.ref.kind === "feed" && panel?.history.missing.includes(c.ref.key) ? [refLabel(c.ref)] : []
  );
  const undated = isSinceBuy && currency === "MEP" ? legs.filter((l) => !book.moves.some((m) => m.key === l.key && m.kind === "BUY")) : [];
  const odd = view === "actual" && panel ? oddTrades(book, panel, catalog) : [];
  const historyNote =
    history.status === "error"
      ? panel
        ? "La historia de precios no se pudo actualizar: se muestra la última que llegó."
        : `No llegó la historia de precios: faltan la curva y el benchmark.${lacksSplits ? " El resultado tampoco cuenta los splits: el de un papel que tuvo uno está mal." : ""}`
      : null;
  const noCurve = panel
    ? "Ningún activo tiene historia de precios para este período."
    : history.status === "loading"
      ? "Cargando la historia de precios…"
      : "No llegó la historia de precios.";

  return (
    <div className="@container space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 shadow-[var(--shadow-card)]">
        <Picker label="Medir en" value={base} onChange={(v) => setBase(v as BaseCurrency)} options={BASE_CURRENCIES} />
        {hasTrades && base !== "REAL_IPC" && (
          <a
            href="#pf-activos-benchmark"
            className="text-[0.8125rem] text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
          >
            Ir a período y benchmark ↓
          </a>
        )}
      </div>
      {hasTrades ? (
        <>
          <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Cartera completa · desde el primer registro</h3>
          <ReturnsPanel book={book} v2={v2} history={history} catalog={catalog} base={base} ustCurve={ustCurve} emptyText={noCurve} onDeposit={onDeposit} />
        </>
      ) : (
        <p className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3.5 py-2.5 text-[0.8125rem] text-[var(--ink-secondary)] shadow-[var(--shadow-card)]">
          El rendimiento histórico completo (TWR y XIRR desde el inicio) necesita compras con fecha.{" "}
          <button
            type="button"
            onClick={() => onOpenTab("operaciones")}
            className="cursor-pointer font-medium text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:opacity-80"
          >
            Cargar operaciones
          </button>
          .
        </p>
      )}
      {base === "REAL_IPC" ? (
        <p className="text-[0.8125rem] text-[var(--ink-secondary)]">El aporte de cada activo y la comparación con un benchmark se miden rueda por rueda: elegí otra moneda para verlos.</p>
      ) : (
        <>
          <h3 id="pf-activos-benchmark" className="pt-2 text-base font-semibold text-[var(--ink-primary)]">
            {hasTrades ? "Por período · solo activos y contra un benchmark" : "La cartera de hoy hacia atrás y contra un benchmark"}
          </h3>
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-center gap-2">
              {hasTrades && (
                <Segmented
                  label="Qué mirar"
                  value={view}
                  onChange={setView}
                  options={[
                    { value: "actual", label: "Lo que rindió" },
                    { value: "today", label: "La cartera de hoy hacia atrás" },
                  ]}
                />
              )}
              <div className="macro-scroll max-w-full overflow-x-auto whitespace-nowrap">
                <Segmented<PeriodId>
                  label="Período"
                  value={period}
                  onChange={setPeriod}
                  options={[...(view === "actual" ? [{ value: "MAX" as const, label: "Desde la compra" }] : []), ...PERIODS]}
                />
              </div>
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                <Picker label="Benchmark" value={benchmark.id} onChange={onSelectBenchmark} options={benchmarks.map((b) => ({ value: b.id, label: b.name }))} />
                <button type="button" aria-expanded={isEditing} onClick={() => setIsEditing((v) => !v)} className={DESK_BUTTON}>
                  Armar benchmark
                </button>
              </div>
            </div>
            <p className="mt-2 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
              {hasTrades ? null : (
                <>
                  No hay compras con fecha: solo se puede mirar la cartera de hoy hacia atrás.{" "}
                  <button type="button" onClick={() => onOpenTab("operaciones")} className="cursor-pointer underline underline-offset-4 hover:text-[var(--ink-primary)]">
                    Cargar operaciones
                  </button>
                  .{" "}
                </>
              )}
              {VIEW_NOTE[view]}
            </p>
            {hasTrades && (
              <HowItWorks>
                Arriba se mide la cartera completa (con caja, si está activa) desde el primer registro. Acá se miden solo los activos en el período elegido, sobre la misma ventana del benchmark.
              </HowItWorks>
            )}
            {historyNote && <SourceIssue text={historyNote} />}
            {odd.length > 0 && (
              <SourceIssue
                text={`Revisá ${odd.slice(0, 4).map(describeOddTrade).join("; ")}${odd.length > 4 ? `, y ${odd.length - 4} más` : ""}. Suele ser un split: la cantidad o el precio están en unidades de otra fecha, y eso cambia todo el resultado.`}
              />
            )}
            {missingTickers.length > 0 && <SourceIssue text={`El benchmark no se puede calcular. Sin historia de precios: ${missingTickers.join(", ")}.`} />}
          </div>

          {isEditing && (
            <BenchmarkEditor
              benchmarks={benchmarks}
              catalog={catalog}
              missing={panel?.history.missing ?? []}
              onSave={onSaveBenchmarks}
              onSaveAndUse={(custom, id) => {
                onSaveBenchmarks(custom);
                onSelectBenchmark(id);
              }}
              onClose={() => setIsEditing(false)}
            />
          )}

          <div className="grid grid-cols-2 gap-3 @4xl:grid-cols-4">
            <Kpi
              label={view === "actual" ? (isSinceBuy ? "Resultado desde la compra" : "Resultado del período") : "Habría sumado"}
              value={total ? money(total.amount) : isWaiting ? "…" : "sin dato"}
              tone={total?.amount}
              hint={total ? `${formatPct(total.totalPct, 2, true)} sobre ${capital}` : undefined}
            />
            <Kpi
              label={view === "actual" ? "Activos en el período (TWR)" : "Simulado en el período"}
              value={own === null ? (isWaiting ? "…" : "sin dato") : formatPct(own * 100, 2, true)}
              tone={own}
              hint={own === null ? noCurve : view === "actual" && span ? `${span} · sin caja` : span}
            />
            <Kpi
              label={shortName(benchmark)}
              value={reference ? formatPct(reference.total * 100, 2, true) : isWaiting ? "…" : "sin dato"}
              tone={reference?.total}
              hint={excess !== null ? <>Diferencia: {pp(excess)}</> : reference ? "En las mismas fechas" : read ? "Sin historia para todo el período" : noCurve}
            />
            <Kpi
              label="Cobertura de la curva"
              value={read ? formatPct(read.coveragePct, 0) : isWaiting ? "…" : "sin dato"}
              hint={read ? (read.leftOut.length > 0 ? `Afuera: ${describeLeftOut(read.leftOut)}` : view === "actual" ? "Todo menos el efectivo" : "Todas las tenencias") : undefined}
            />
          </div>

          <ContributionCard
            legs={legs}
            view={view}
            isSinceBuy={isSinceBuy}
            span={span}
            base={capital}
            currencyLabel={currencyLabel}
            money={money}
            emptyText={isSinceBuy && !isWaiting ? (book.withoutPrice.length > 0 ? "Ningún activo tiene a la vez costo y precio de hoy." : "Ningún activo tiene su costo cargado.") : noCurve}
            notes={
              <>
                {view === "actual" && own !== null && total && Math.abs(own * 100 - total.totalPct) >= 0.005 && (
                  <HowItWorks>
                    La curva marca {formatPct(own * 100, 2, true)} y los aportes suman {formatPct(total.totalPct, 2, true)}: la curva mide cada rueda sin mirar cuánta plata había puesta;
                    los aportes, sí
                    {isSinceBuy ? ", e incluyen los activos sin historia" : read!.leftOut.length > read!.legsLeftOut.length ? ", e incluyen lo que compraste en el período y no tiene historia" : ""}.
                  </HowItWorks>
                )}
                {undated.length > 0 && (
                  <CardNote>Sin fecha de compra, el costo en dólares puede estar al MEP de hoy: {undated.map((l) => l.symbol).join(", ")}.</CardNote>
                )}
                {legsLeftOut.length > 0 && <CardNote>No entran: {describeLeftOut(legsLeftOut)}.</CardNote>}
              </>
            }
            unknownPayments={view === "actual" ? [...new Set(book.ledger.pendingIndexCashflows.map((p) => p.ticker))] : []}
          />

          {attribution && <BondAttributionCard read={attribution} money={money} currencyLabel={currencyLabel} isReal={currency === "REAL"} isSinceBuy={isSinceBuy} />}

          <div className="grid gap-4 @4xl:grid-cols-3">
            <Card
              id="pf-curva"
              title={`Cartera y ${shortName(benchmark)}`}
              note={startISO ? `Retorno acumulado en ${currencyLabel} desde el cierre del ${formatDateAR(startISO)}${read!.isClipped ? ", donde empieza la historia" : ""}.` : `Retorno acumulado en ${currencyLabel}.`}
              className="@4xl:col-span-2"
            >
              {panel && read && read.levels.length > 1 ? (
                <TrendBlock
                  rows={read.levels.map((level, i) => ({
                    date: panel.dates[read.baseIndex + i],
                    values: { cartera: level * 100, benchmark: reference ? reference.levels[i] * 100 : null },
                  }))}
                  series={[
                    { key: "cartera", label: "Cartera", color: MAIN_COLOR },
                    ...(reference ? [{ key: "benchmark", label: shortName(benchmark), color: REFERENCE_COLOR }] : []),
                  ]}
                  frequency="D"
                  summary={`Retorno de la cartera: ${formatPct(own! * 100, 1, true)}${reference ? `; ${shortName(benchmark)}: ${formatPct(reference.total * 100, 1, true)}` : ""}.`}
                  caption="Retorno acumulado por rueda"
                  format={(v) => formatPct(v, 2, true)}
                  tick={pctTick}
                  zeroLine
                  height="min-h-72"
                />
              ) : (
                <EmptyChart text={noCurve} />
              )}
            </Card>
            <ComparisonCard benchmark={benchmark} read={read} reference={reference} excess={excess} emptyText={noCurve} />
          </div>

          <CurrencyTable
            book={book}
            catalog={catalog}
            panel={panel}
            tracks={tracks}
            view={view}
            benchmark={benchmark}
            selected={currency}
            emptyText={noCurve}
          />
        </>
      )}
    </div>
  );
}

function Picker({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: ReadonlyArray<{ value: string; label: string }> }) {
  return (
    <label className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-[0.8125rem] text-[var(--ink-secondary)]">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 min-w-0 max-w-64 cursor-pointer truncate rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

// ---------------------------------------------------------------------------
// Contribución
// ---------------------------------------------------------------------------

/** Hasta acá se muestran todas; con más, los extremos y el resto sumado. */
const MAX_ROWS = 14;
const EDGE_ROWS = 6;

interface ShownRow extends ContributionRow {
  kind: "row" | "rest" | "total";
}

function foldRows(rows: readonly ShownRow[]): ShownRow[] {
  const middle = rows.slice(EDGE_ROWS, -EDGE_ROWS);
  const sum = (pick: (r: ShownRow) => number) => middle.reduce((s, r) => s + pick(r), 0);
  const rest: ShownRow = {
    kind: "rest",
    id: "resto",
    label: `Otros ${middle.length}`,
    detail: "aportes intermedios",
    isOpen: true,
    weightPct: sum((r) => r.weightPct),
    ownPct: null,
    points: sum((r) => r.points),
    amount: sum((r) => r.amount),
    split: null,
  };
  return [...rows.slice(0, EDGE_ROWS), rest, ...rows.slice(-EDGE_ROWS)];
}

/** Barra desde el cero, con el largo en la escala de toda la tarjeta. */
function ContributionBar({ points, min, max }: { points: number; min: number; max: number }) {
  const width = max - min || 1;
  const zero = (-min / width) * 100;
  const size = (Math.abs(points) / width) * 100;
  return (
    <span aria-hidden className="relative block h-3.5 w-full">
      <span className="absolute inset-y-[-0.5rem] w-px bg-[var(--border-strong)]" style={{ left: `${zero}%` }} />
      <span
        className={`absolute inset-y-0 ${points >= 0 ? "rounded-r bg-[var(--signal-pos)]" : "rounded-l bg-[var(--signal-neg)]"}`}
        style={{ left: `${points >= 0 ? zero : zero - size}%`, width: `${size}%` }}
      />
    </span>
  );
}

const WIDE = "hidden @2xl:table-cell";
const WIDER = "hidden @5xl:table-cell";

function ContributionCard({
  legs,
  view,
  isSinceBuy,
  span,
  base,
  currencyLabel,
  money,
  emptyText,
  notes,
  unknownPayments,
}: {
  legs: Parameters<typeof contribute>[0];
  view: View;
  isSinceBuy: boolean;
  span: string | null;
  base: string;
  currencyLabel: string;
  money: (v: number | null, showSign?: boolean) => string;
  emptyText: string;
  notes: ReactNode;
  /** Bonos con algún pago ya hecho del que no se sabe el monto. */
  unknownPayments: readonly string[];
}) {
  const [grouping, setGrouping] = useState<ContributionGrouping>("asset");
  const [showAll, setShowAll] = useState(false);
  const read = contribute(legs, grouping);
  const note = isSinceBuy
    ? `Resultado desde cada compra, de lo abierto y lo cerrado, sobre la plata puesta en compras. En ${currencyLabel}, a los precios de ahora.`
    : view === "actual"
      ? `Resultado sobre el capital medio de la cartera, en ${currencyLabel}${span ? `, del ${span}` : ""}.`
      : `Cuánto habrían sumado las tenencias de hoy, en ${currencyLabel}${span ? `, del ${span}` : ""}.`;

  return (
    <Card
      id="pf-contribucion"
      title={grouping === "asset" ? "Contribución de cada activo" : "Contribución de cada familia"}
      note={note}
      controls={
        <Segmented
          label="Agrupar la contribución"
          value={grouping}
          onChange={setGrouping}
          options={[
            { value: "asset", label: "Por activo" },
            { value: "family", label: "Por familia" },
          ]}
        />
      }
    >
      {read ? (
        <>
          <ContributionTable read={read} grouping={grouping} view={view} money={money} showAll={showAll} />
          {read.rows.length > MAX_ROWS && (
            <button type="button" onClick={() => setShowAll((v) => !v)} className={`${DESK_BUTTON} mt-2 self-start`}>
              {showAll ? "Ver solo los extremos" : `Ver los ${read.rows.length}`}
            </button>
          )}
          <HowItWorks>
            Aporte = peso medio × retorno propio; los aportes suman el resultado sobre {base}.
            {view === "actual" && !isSinceBuy && " Peso medio: mientras lo tuviste."}
            {read.rows.some((r) => r.split && r.split.fx !== null) && " Tipo de cambio: lo que se movió el dólar sobre el capital puesto."}
          </HowItWorks>
          {unknownPayments.length > 0 && <CardNote>Falta sumar pagos de los que no se sabe el monto: {unknownPayments.join(", ")}.</CardNote>}
          {notes}
        </>
      ) : (
        <EmptyChart text={emptyText} />
      )}
    </Card>
  );
}

function ContributionTable({ read, grouping, view, money, showAll }: { read: ContributionRead; grouping: ContributionGrouping; view: View; money: (v: number | null, showSign?: boolean) => string; showAll: boolean }) {
  // Redondeados juntos: lo que se lee en la columna suma el total de abajo.
  const points = closeRounded(read.rows.map((r) => r.points), 2);
  const rows = read.rows.map((r, i): ShownRow => ({ ...r, points: points[i], kind: "row" }));
  const shown = rows.length > MAX_ROWS && !showAll ? foldRows(rows) : rows;
  const min = Math.min(0, ...shown.map((r) => r.points));
  const max = Math.max(0, ...shown.map((r) => r.points));
  const weight = read.rows.reduce((s, r) => s + r.weightPct, 0);
  const splits = read.rows.flatMap((r) => (r.split ? [r.split] : []));
  const totalSplit = {
    price: splits.reduce((s, p) => s + p.price, 0),
    income: splits.reduce((s, p) => s + (p.income ?? 0), 0),
    fx: splits.reduce((s, p) => s + (p.fx ?? 0), 0),
  };
  const isFullSplit = splits.length === read.rows.length;
  const total: ShownRow = {
    kind: "total",
    id: "total",
    label: "Total",
    detail: "",
    isOpen: true,
    weightPct: weight,
    ownPct: read.totalPct,
    points: points.reduce((s, p) => s + p, 0),
    amount: read.amount,
    split: isFullSplit ? totalSplit : null,
  };
  const strong = (r: ShownRow, node: ReactNode) => (r.kind === "total" ? <strong className="font-semibold">{node}</strong> : node);
  const amount = (v: number | null | undefined) =>
    // Sin resultado no hay nada que decir: un activo que no pagó rentas no lleva un cero.
    v === null || v === undefined || Math.abs(v) < 0.005 ? "—" : <span className={v > 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}>{money(v)}</span>;
  const splitColumn = (key: "price" | "income" | "fx", header: string): DataColumn<ShownRow> => ({
    key,
    header,
    className: `${WIDER} whitespace-nowrap`,
    cell: (r) => strong(r, amount(r.split?.[key])),
  });

  return (
    <DataTable
      caption={`Aporte de cada ${grouping === "asset" ? "activo" : "familia"} al retorno, de mayor a menor`}
      rows={[...shown, total]}
      rowKey={(r) => r.id}
      columns={[
        {
          key: "activo",
          header: grouping === "asset" ? "Activo" : "Familia",
          align: "left",
          cell: (r) => (
            <span className="block min-w-24">
              {strong(r, r.label)}
              {r.detail && (
                <span className="block text-xs text-[var(--ink-secondary)]">
                  {r.detail}
                  {!r.isOpen && ", cerrada"}
                </span>
              )}
              {r.kind !== "total" && (
                <span className="mt-1.5 block @2xl:hidden">
                  <ContributionBar points={r.points} min={min} max={max} />
                </span>
              )}
            </span>
          ),
        },
        {
          key: "barra",
          header: <span className="sr-only">Aporte, en barras</span>,
          className: `${WIDE} w-[30%] align-middle`,
          cell: (r) => (r.kind === "total" ? null : <ContributionBar points={r.points} min={min} max={max} />),
        },
        { key: "aporte", header: "Aporte", className: "whitespace-nowrap", cell: (r) => strong(r, pp(r.points)) },
        { key: "resultado", header: "Resultado", className: "whitespace-nowrap", cell: (r) => strong(r, amount(r.amount)) },
        {
          key: "peso",
          header: "Peso medio",
          className: WIDE,
          // Con rotación, dos activos pudieron pesar 100% cada uno en momentos distintos: la suma no dice nada.
          cell: (r) => (r.kind === "total" && Math.abs(weight - 100) > 0.05 ? "—" : strong(r, formatPct(r.weightPct, 1))),
        },
        { key: "retorno", header: "Retorno propio", className: WIDE, cell: (r) => strong(r, signedPct(r.ownPct, 1)) },
        ...(splits.length === 0
          ? []
          : [
              splitColumn("price", view === "today" ? "Precio y rentas" : "Precio"),
              ...(splits.some((s) => s.income) ? [splitColumn("income", "Rentas")] : []),
              ...(splits.some((s) => s.fx !== null) ? [splitColumn("fx", "Tipo de cambio")] : []),
            ]),
      ]}
    />
  );
}

// ---------------------------------------------------------------------------
// Contra el benchmark
// ---------------------------------------------------------------------------

function ComparisonCard({
  benchmark,
  read,
  reference,
  excess,
  emptyText,
}: {
  benchmark: Benchmark;
  read: { returns: Array<number | null>; total: number | null } | null;
  reference: { returns: Array<number | null> } | null;
  excess: number | null;
  emptyText: string;
}) {
  const stats = read && read.total !== null && reference ? compareReturns(read.returns, reference.returns) : null;
  const few = "pocas ruedas";
  const number = (v: number | null, decimals: number, suffix = "") => (v === null ? few : `${formatNumberAR(v, decimals)}${suffix}`);
  const isShort = stats !== null && stats.sessions < MIN_COMMON_SESSIONS;
  const flat = (v: number | null) => (isShort ? few : v === null ? "no se mueve" : null);
  const rows = stats && [
    { label: "Exceso de retorno", hint: "Cartera menos benchmark, en el período", value: excess === null ? "—" : pp(excess) },
    { label: "Beta", hint: "Cuánto se movió la cartera por cada 1% del benchmark", value: flat(stats.beta) ?? number(stats.beta, 2) },
    { label: "Correlación", hint: "1: se mueven juntos; 0: cada uno por su lado", value: flat(stats.correlation) ?? number(stats.correlation, 2) },
    { label: "Tracking error", hint: "Desvío anual de la diferencia diaria", value: number(stats.trackingErrorPct, 1, "%") },
    { label: "Ruedas en que le ganó", hint: "Días con mejor retorno que el benchmark", value: number(stats.aheadPct, 0, "%") },
  ];
  return (
    <Card id="pf-contra" title={`Contra ${shortName(benchmark)}`} note={stats ? `Con ${formatNumberAR(stats.sessions, 0)} ruedas en común.` : "Con las ruedas en común."}>
      {rows ? (
        <dl className="divide-y divide-[var(--border-hairline)]">
          {rows.map(({ label, hint, value }) => (
            <div key={label} className="flex items-baseline justify-between gap-3 py-2">
              <dt className="min-w-0 text-[0.8125rem] text-[var(--ink-primary)]">
                {label}
                <span className="block text-xs text-[var(--ink-secondary)]">{hint}</span>
              </dt>
              <dd className="shrink-0 text-right font-mono text-sm tabular-nums text-[var(--ink-primary)]">{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <EmptyChart text={read && read.total !== null ? "El benchmark no tiene historia para todo el período." : emptyText} />
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Retornos en distintos tipos de cambio
// ---------------------------------------------------------------------------

interface CurrencyRow {
  id: string;
  label: string;
  hint?: string;
  cells: Partial<Record<ReturnCurrency, { own: number; reference: number | null; isPartial?: boolean }>>;
  coveragePct: number | null;
}

/** Junta compras de fechas distintas: no hay un tramo de benchmark contra el que compararla. */
const INVESTED_ROW = "invertido";

function CurrencyTable({
  book,
  catalog,
  panel,
  tracks,
  view,
  benchmark,
  selected,
  emptyText,
}: Pick<PortfolioTabProps, "book" | "catalog"> & {
  panel: PortfolioTabProps["history"]["panel"];
  tracks: ReadonlyMap<ReturnCurrency, ReturnType<typeof trackActual>> | null;
  view: View;
  benchmark: Benchmark;
  selected: ReturnCurrency;
  emptyText: string;
}) {
  const { rows, partial } = useMemo(() => {
    const list: CurrencyRow[] = [];
    const periods: Array<{ value: PeriodId; row: string }> = view === "actual" ? [...PERIODS, { value: "MAX", row: "Desde la primera compra" }] : [...PERIODS];
    for (const { value, row } of tracks && panel ? periods : []) {
      const cells: CurrencyRow["cells"] = {};
      let coveragePct: number | null = null;
      for (const c of CURRENCIES) {
        const read = tracks!.get(c.value)!.read(value);
        // Un período que empieza antes que la cartera no se muestra recortado: sería el mismo número con otro nombre.
        if (!read || read.isClipped || read.total === null) continue;
        coveragePct ??= read.coveragePct;
        const reference = readBenchmark(panel!, benchmark, c.value, read.baseIndex);
        cells[c.value] = { own: read.total * 100, reference: reference && reference.total * 100 };
      }
      list.push({ id: value, label: row, cells, coveragePct });
    }
    const missing = new Map<string, LeftOut>();
    if (view === "actual") {
      const cells: CurrencyRow["cells"] = {};
      const full = sinceBuyLegs(book, panel, catalog, "ARS").legs.length;
      for (const c of CURRENCIES) {
        const { legs, leftOut } = sinceBuyLegs(book, panel, catalog, c.value);
        const total = contribute(legs, "asset");
        if (total) cells[c.value] = { own: total.totalPct, reference: null, isPartial: legs.length < full };
        if (total && legs.length < full) leftOut.forEach((l) => missing.set(l.key, l));
      }
      if (Object.keys(cells).length > 0) list.push({ id: INVESTED_ROW, label: "Sobre lo invertido", hint: "Todos los activos, a precios de ahora", cells, coveragePct: null });
    }
    return { rows: list, partial: [...missing.values()] };
  }, [book, catalog, panel, tracks, view, benchmark]);

  return (
    <Card
      id="pf-monedas"
      title="Retornos en distintos tipos de cambio"
      note={
        <>
          El mismo resultado medido en cada moneda. Arriba, la cartera; abajo, en gris, {shortName(benchmark)}.
        </>
      }
    >
      {rows.length === 0 ? (
        <EmptyChart text={emptyText} />
      ) : (
        <>
          <div className="macro-scroll overflow-x-auto">
            <div className="min-w-[31rem]">
              <DataTable
                caption="Retorno por período y por moneda, de la cartera y del benchmark"
                rows={rows}
                rowKey={(r) => r.id}
                columns={[
                  {
                    key: "periodo",
                    header: "Período",
                    align: "left",
                    className: "w-28 @2xl:w-auto",
                    cell: (r) => (
                      <>
                        {r.label}
                        {r.hint && <span className="block text-xs text-[var(--ink-secondary)]">{r.hint}</span>}
                      </>
                    ),
                  },
                  ...CURRENCIES.map((c): DataColumn<CurrencyRow> => ({
                    key: c.value,
                    header: c.value === selected ? <span className="text-[var(--ink-primary)]">{c.header}</span> : c.header,
                    cell: (r) => {
                      const cell = r.cells[c.value];
                      if (!cell) return "—";
                      return (
                        <>
                          {signedPct(cell.own, 1)}
                          {cell.isPartial && "*"}
                          {r.id !== INVESTED_ROW && <span className="block text-xs text-[var(--ink-secondary)]">{formatPct(cell.reference, 1, true)}</span>}
                        </>
                      );
                    },
                  })),
                  { key: "cubre", header: "Entra", cell: (r) => (r.coveragePct === null ? "—" : <span className="text-[var(--ink-secondary)]">{formatPct(r.coveragePct, 0)}</span>) },
                ]}
              />
            </div>
          </div>
          <HowItWorks>
            Real: en pesos, descontando el CER. Entra: qué parte de la cartera de hoy tiene historia para esa fila. Un período que empieza antes que{" "}
            {view === "actual" ? "la primera compra" : "la historia"} va sin dato.
          </HowItWorks>
          {partial.length > 0 && <CardNote>* Sin {describeLeftOut(partial)}.</CardNote>}
        </>
      )}
    </Card>
  );
}
