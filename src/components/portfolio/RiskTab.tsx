"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceDot, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { ShockContext } from "@/engine/bondShocks";
import { isTotalKnown } from "@/engine/portfolio/book";
import { benchmarkReturns } from "@/engine/portfolio/returnPanel";
import {
  annualVolPct,
  buildRiskSample,
  dollarReturns,
  HEAVY_PCT,
  inCurrency,
  MIN_SESSIONS,
  readBeta,
  readDollarBeta,
  readDrawdown,
  returnHistogram,
  RISK_WINDOWS,
  riskContributions,
  tailRisk,
  trailingVolPct,
  undiversifiedVolPct,
  VOL_WINDOWS,
  type BetaReading,
  type CorrelationSeries,
  type DrawdownReading,
  type ExcludedAsset,
  type ExclusionReason,
  type RiskCurrency,
  type RiskWindow,
  type TailRisk,
  type VolWindow,
} from "@/engine/portfolio/risk";
import { buildKeyRates, KEY_RATE_YEARS, type KeyRateReading } from "@/engine/portfolio/keyRates";
import { buildRiskScatter } from "@/engine/portfolio/riskScatter";
import { buildStressBetas, dollarSensitivity } from "@/engine/portfolio/stress";
import { computePortfolioRiskAnalysis, type PortfolioHedgeSuggestion, type PortfolioRiskAnalysis } from "@/engine/portfolioRiskEngine";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatAxisCompact, formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { NBSP } from "@/lib/macro/formatMacro";
import { withoutKnownSplits } from "@/lib/portfolio/splitsStorage";
import type { Benchmark } from "@/types/portfolio";
import type { PortfolioTabProps } from "./context";
import { CorrelationMatrix } from "./CorrelationMatrix";
import { DollarPanel } from "./DollarPanel";
import { RiskReturnScatterCard } from "./RiskReturnScatterCard";
import { CellBar, EpisodesPanel, signedMoney, StressPanel } from "./StressPanel";
import {
  Card,
  ChartFrame,
  DataTable,
  EmptyChart,
  GRID_PROPS,
  Kpi,
  Legend,
  MAIN_COLOR,
  monthTicksOf,
  REFERENCE_COLOR,
  Segmented,
  SESSION_AXIS_PROPS,
  SignedNumber,
  SourceIssue,
  TooltipBox,
  Y_AXIS_PROPS,
  type DataColumn,
} from "./ui";
import { CardNote } from "@/components/macro/parts";
import { HowItWorks } from "@/components/macro/TrendBlock";

const CURRENCIES = [
  { value: "ARS", label: "Pesos" },
  { value: "MEP", label: "Dólar MEP" },
  { value: "CCL", label: "Dólar CCL" },
] as const;
const WINDOWS = [
  { value: "6m", label: "6 meses" },
  { value: "1a", label: "1 año" },
  { value: "3a", label: "3 años" },
] as const;
const SECTIONS = [
  { value: "riesgo", label: "Riesgo" },
  { value: "dolar", label: "Dólar" },
  { value: "escenarios", label: "Escenarios" },
  { value: "episodios", label: "Episodios" },
  { value: "bonos", label: "Bonos" },
] as const;
type Section = (typeof SECTIONS)[number]["value"];
const CURRENCY_TEXT: Record<RiskCurrency, string> = { ARS: "en pesos", MEP: "en dólares MEP", CCL: "en dólares CCL" };

const EXCLUSION_TEXT: Record<ExclusionReason, string> = {
  "sin-historia": "sin historia de precios",
  nuevo: "con poca historia",
  "opera-poco": "opera pocos días",
  cortada: "sin precios recientes",
};

/** Con menos cartera que esto, las métricas históricas hablan de una parte. */
const LOW_COVERAGE = 80;
const DOLLAR_MOVE = 10;

const shortName = (b: Benchmark) => (b.custom ? b.name : b.name.replace(/ \(.*\)$/, ""));
/** Una tasa crece todos los días casi lo mismo: una beta contra ella no dice nada. */
const isRateOnly = (b: Benchmark) => b.components.every((c) => c.ref.kind === "rate" || c.ref.kind === "cer");
const pct = (value: number | null, decimals = 1) => (value === null ? "sin dato" : formatPct(value, decimals));
const number = (value: number | null, decimals = 2) => (value === null ? "—" : formatNumberAR(value, decimals));

export type RiskSection = Section;
export interface RiskUiState {
  currency: RiskCurrency | null;
  window: RiskWindow;
  section: Section;
}

export interface RiskTabProps extends PortfolioTabProps {
  benchmarks: Benchmark[];
  selectedBenchmarkId: string;
  onSelectBenchmark: (id: string) => void;
  onOpenImpact: () => void;
  uiState?: RiskUiState;
  onUiState?: (patch: Partial<RiskUiState>) => void;
}

export function RiskTab({
  book,
  v2,
  history,
  valuations,
  catalog,
  liveFx,
  rem,
  globalScenario,
  rofexData,
  benchmarks,
  selectedBenchmarkId,
  onSelectBenchmark,
  onSelectBond,
  onSelectEquity,
  onOpenImpact,
  uiState,
  onUiState,
}: RiskTabProps) {
  const defaultCurrency: RiskCurrency = v2.baseCurrency === "CCL" ? "CCL" : v2.baseCurrency === "MEP" ? "MEP" : "ARS";
  const [localCurrency, setLocalCurrency] = useState<RiskCurrency | null>(null);
  const [localWindow, setLocalWindow] = useState<RiskWindow>("1a");
  const [localSection, setLocalSection] = useState<Section>("riesgo");
  const currency = (uiState !== undefined ? uiState.currency : localCurrency) ?? defaultCurrency;
  const setCurrency = (next: RiskCurrency) => (onUiState ? onUiState({ currency: next }) : setLocalCurrency(next));
  const window = uiState?.window ?? localWindow;
  const setWindow = (next: RiskWindow) => (onUiState ? onUiState({ window: next }) : setLocalWindow(next));
  const section = uiState?.section ?? localSection;
  const setSection = (next: Section) => (onUiState ? onUiState({ section: next }) : setLocalSection(next));
  const { panel } = history;
  const benchmark = benchmarks.find((b) => b.id === selectedBenchmarkId) ?? benchmarks[0];

  const reading = useMemo(() => {
    const sample = panel && panel.dates.length > MIN_SESSIONS ? buildRiskSample(panel, book, currency, RISK_WINDOWS[window]) : null;
    if (!panel || !sample) return null;
    const reference = benchmark && !isRateOnly(benchmark) ? benchmarkReturns(panel, benchmark, currency).slice(sample.offset) : [];
    // Las tres volatilidades no dependen de la ventana elegida: 20, 60 y 252 ruedas hasta hoy.
    const year = buildRiskSample(panel, book, currency, RISK_WINDOWS["1a"]) ?? sample;
    const yearRaw = new Map(year.assets.map((a) => [a.holding.key, a.raw]));
    const contributions = riskContributions(sample);
    const byKey = new Map(contributions.map((c) => [c.key, c]));
    const portfolioBeta = readBeta(sample.portfolio, reference);
    const betasByKey = new Map(sample.assets.map((a) => [a.holding.key, readBeta(a.raw, reference).beta]));
    const volsOf = (returns: ReadonlyArray<number | null>) =>
      Object.fromEntries(VOL_WINDOWS.map((k) => [k, trailingVolPct([...returns], k)])) as Record<VolWindow, number | null>;
    const correlations: CorrelationSeries[] = [
      ...sample.assets
        .filter((a) => a.holding.holdingClass !== "cash")
        .map((a) => ({ id: a.holding.key, label: a.holding.symbol, returns: a.raw })),
      // En dólares, el dólar no se mueve: no hay correlación que mostrar.
      ...(currency === "ARS" ? [{ id: "mep", label: "MEP", returns: dollarReturns(panel, currency).slice(sample.offset), isReference: true }] : []),
      ...(benchmark && reference.length > 0 && !(currency === "ARS" && benchmark.id === "mep")
        ? [{ id: "benchmark", label: `Ref.: ${shortName(benchmark)}`, returns: reference, isReference: true }]
        : []),
    ];
    const scatter = buildRiskScatter({
      sample,
      contributions,
      betasByKey,
      portfolioBeta: portfolioBeta.beta,
      benchmarkReturns: reference.length > 0 ? reference : null,
      benchmarkLabel: benchmark && reference.length > 0 ? shortName(benchmark) : null,
      catalog,
    });
    return {
      sample,
      volPct: annualVolPct(sample.portfolio),
      undiversifiedPct: undiversifiedVolPct(contributions),
      vols: volsOf(year.portfolio),
      beta: portfolioBeta,
      drawdown: readDrawdown(sample.baseDate, sample.dates, sample.portfolio),
      tails: ([1, 10] as const).flatMap((h) => ([95, 99] as const).flatMap((c) => tailRisk(sample.portfolio, c, h) ?? [])),
      correlations,
      scatter,
      rows: sample.assets
        .map((a): AssetRiskRow => {
          const c = byKey.get(a.holding.key)!;
          return {
            key: a.holding.key,
            symbol: a.holding.symbol,
            isBond: a.holding.holdingClass === "bond" || a.holding.holdingClass === "on",
            equityList: a.holding.holdingClass === "stock" ? "stocks" : a.holding.holdingClass === "cedear" ? "cedears" : null,
            weightPct: c.weightPct,
            vols: volsOf(yearRaw.get(a.holding.key) ?? a.raw),
            beta: betasByKey.get(a.holding.key) ?? null,
            volSharePct: c.volSharePct,
            tailSharePct: c.tailSharePct,
          };
        })
        .sort((a, b) => (b.volSharePct ?? 0) - (a.volSharePct ?? 0)),
    };
  }, [panel, book, currency, window, benchmark, catalog]);

  const betas = useMemo(() => buildStressBetas(panel, book.holdings), [panel, book.holdings]);
  const ctx = useMemo<ShockContext | null>(
    () => (rem && globalScenario ? { rem, globalScenario, valuationDateISO: book.dateISO } : null),
    [rem, globalScenario, book.dateISO]
  );
  const dollarMove = useMemo(() => dollarSensitivity(book, valuations, ctx, betas, DOLLAR_MOVE), [book, valuations, ctx, betas]);
  const dollarMeasured = useMemo(() => {
    const sample = panel && panel.dates.length > MIN_SESSIONS ? buildRiskSample(panel, book, "ARS", RISK_WINDOWS[window]) : null;
    return panel && sample ? { beta: readDollarBeta(panel, sample), coveragePct: sample.coveragePct, from: sample.dates[0] } : null;
  }, [panel, book, window]);
  const bondRisk = useMemo(
    () =>
      book.ledger.holdings.length === 0
        ? null
        : computePortfolioRiskAnalysis({
            holdings: book.ledger.holdings,
            valuations,
            liveFx,
            rem,
            globalScenario,
            valuationDateISO: book.dateISO,
            rofexData,
          }),
    [book, valuations, liveFx, rem, globalScenario, rofexData]
  );

  const keyRates = useMemo(() => buildKeyRates(book.ledger.holdings, valuations), [book, valuations]);

  if (book.holdings.length === 0) {
    return <EmptyChart text="Todavía no hay tenencias. Cuando cargues o importes la cartera, acá ves su riesgo." />;
  }

  const isLoading = history.status === "loading";
  const unknownSplits = withoutKnownSplits(book.holdings, history.splits).map((h) => h.symbol);
  const emptyText =
    isLoading
      ? "Cargando la historia de precios…"
      : history.status === "error"
        ? "No llegó la historia de precios."
        : "Ningún activo de la cartera tiene historia de precios suficiente.";
  const money = (percent: number) => {
    if (!reading) return "";
    const base = inCurrency(reading.sample.coveredArs, currency, book);
    return base === null ? "sin dato" : signedMoney((base * percent) / 100, currency === "ARS" ? "ARS" : "USD");
  };
  const var95 = reading?.tails.find((t) => t.confidence === 95 && t.horizon === 1) ?? null;
  const benchmarkName = benchmark ? shortName(benchmark) : "el benchmark";
  const dd = reading?.drawdown ?? null;

  return (
    <div className="@container">
      <div className="grid gap-4">
        {!isTotalKnown(book) && <CardNote>Falta un precio o un dólar para valuar toda la cartera: los porcentajes son sobre la parte que sí tiene valor.</CardNote>}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Segmented label="Moneda en la que se mide" options={CURRENCIES} value={currency} onChange={setCurrency} />
          <Segmented label="Cuánta historia" options={WINDOWS} value={window} onChange={setWindow} />
          <label className="inline-flex min-w-0 max-w-full items-center gap-2 text-[0.8125rem] text-[var(--ink-secondary)]">
            Contra
            <select
              value={benchmark?.id ?? ""}
              onChange={(e) => onSelectBenchmark(e.target.value)}
              className="h-9 min-w-0 cursor-pointer truncate rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 text-[0.8125rem] text-[var(--ink-primary)]"
            >
              {benchmarks.map((b) => (
                <option key={b.id} value={b.id}>
                  {shortName(b)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-3 @5xl:grid-cols-5">
          <Kpi
            label="Volatilidad anual"
            value={pct(reading?.volPct ?? null)}
            hint={reading ? `20 ruedas ${number(reading.vols[20], 1)}%, 60 ruedas ${number(reading.vols[60], 1)}%` : "Falta la historia de precios"}
          />
          <Kpi
            label="VaR 95%, 1 rueda"
            value={var95 ? formatPct(var95.varPct, 2, true) : "sin dato"}
            hint={var95 ? `${money(var95.varPct)}. Una de cada 20 ruedas fue peor` : "Falta la historia de precios"}
          />
          <Kpi
            label="Caída máxima"
            value={dd ? formatPct(dd.maxPct, 1, true) : "sin dato"}
            hint={dd?.troughDate ? `${formatDateAR(dd.peakDate!)} al ${formatDateAR(dd.troughDate)}` : dd ? "No bajó del máximo" : "Falta la historia de precios"}
          />
          <Kpi label={`Beta contra ${benchmarkName}`} value={reading?.beta.beta == null ? "sin dato" : number(reading.beta.beta)} hint={benchmark && isRateOnly(benchmark) ? "Contra una tasa no se mide" : betaHint(reading?.beta ?? null)} />
          <Kpi
            label={`Si el dólar sube ${DOLLAR_MOVE}%`}
            value={dollarMove.pct === null || !isTotalKnown(book) ? "sin dato" : formatPct(currency === "ARS" ? dollarMove.pct : dollarMove.usdPct, 1, true)}
            hint={
              !isTotalKnown(book)
                ? "Falta un precio o un dólar"
                : currency === "ARS"
                  ? `En pesos. En dólares, ${formatPct(dollarMove.usdPct, 1, true)}`
                  : `En dólares. En pesos, ${formatPct(dollarMove.pct, 1, true)}`
            }
          />
        </div>

        {reading ? (
          <CoverageNote reading={reading.sample} currency={currency} failed={history.status === "error"} />
        ) : isLoading ? (
          <p className="text-[0.8125rem] text-[var(--ink-secondary)]">{emptyText}</p>
        ) : (
          <SourceIssue
            text={`${emptyText} Volatilidad, VaR, beta, correlaciones y caída la necesitan; el dólar, los escenarios y el DV01, no.${
              book.holdings.some((h) => h.holdingClass === "stock") ? " Mientras tanto, las acciones argentinas van con beta 1." : ""
            }${unknownSplits.length > 0 ? ` No se sabe si tuvieron un split, y su valor puede estar mal: ${unknownSplits.join(", ")}.` : ""}`}
          />
        )}

        <div className="macro-scroll max-w-full overflow-x-auto">
          <Segmented label="Qué ver" options={SECTIONS} value={section} onChange={setSection} />
        </div>

        {section === "riesgo" && !reading && !isLoading && (
          <EmptyChart text="Dólar, Escenarios, Episodios y Bonos se pueden ver igual." />
        )}
        {section === "riesgo" && (reading || isLoading) && (
          <>
            <div className="grid gap-4 @5xl:grid-cols-12">
              <Card
                id="pf-riesgo-activos"
                title="Qué activo pone el riesgo"
                note={`${benchmark && !isRateOnly(benchmark) ? `Beta contra ${benchmarkName}, ${CURRENCY_TEXT[currency]}` : `Medido ${CURRENCY_TEXT[currency]}`}. Los aportes suman 100%.`}
                className="@5xl:col-span-7"
              >
                {reading ? (
                  <AssetRiskTable rows={reading.rows} reading={reading} onSelectBond={onSelectBond} onSelectEquity={onSelectEquity} />
                ) : (
                  <EmptyChart text={emptyText} />
                )}
              </Card>
              <Card
                id="pf-var"
                title="Cuánto se puede perder"
                note={`Retornos históricos con los pesos de hoy, ${CURRENCY_TEXT[currency]}.`}
                className="@5xl:col-span-5"
              >
                {reading && reading.tails.length > 0 ? (
                  <>
                    <TailTable tails={reading.tails} sessions={reading.sample.dates.length} money={money} />
                    {var95 && <ReturnHistogram returns={reading.sample.portfolio} var95={var95} />}
                  </>
                ) : (
                  <EmptyChart text={reading ? `Hacen falta al menos ${MIN_SESSIONS} ruedas.` : emptyText} />
                )}
              </Card>
            </div>

            <RiskReturnScatterCard
              data={reading?.scatter ?? null}
              currencyText={CURRENCY_TEXT[currency]}
              windowLabel={WINDOWS.find((w) => w.value === window)?.label ?? window}
              isLoading={isLoading}
              emptyText={emptyText}
              onSelectBond={onSelectBond}
              onSelectEquity={onSelectEquity}
            />

            <div className="grid gap-4 @5xl:grid-cols-12">
              <Card
                id="pf-correlaciones"
                title="Correlaciones"
                note={`Entre los retornos diarios, ${CURRENCY_TEXT[currency]}.`}
                className="@5xl:col-span-7"
              >
                {reading ? <CorrelationMatrix series={reading.correlations} /> : <EmptyChart text={emptyText} />}
              </Card>
              <Card
                id="pf-caida"
                title="Caída desde el máximo"
                note={dd ? drawdownText(dd) : "Cuánto llegó a perder desde su mejor momento."}
                className="@5xl:col-span-5"
              >
                {dd ? <DrawdownChart reading={dd} /> : <EmptyChart text={emptyText} />}
              </Card>
            </div>
          </>
        )}
        {section === "dolar" && (
          <DollarPanel book={book} valuations={valuations} ctx={ctx} betas={betas} measured={dollarMeasured} historyNote={emptyText} />
        )}
        {section === "escenarios" && (
          <StressPanel
            book={book}
            valuations={valuations}
            liveFx={liveFx}
            rem={rem}
            globalScenario={globalScenario}
            ctx={ctx}
            betas={betas}
            onOpenImpact={onOpenImpact}
          />
        )}
        {section === "episodios" && <EpisodesPanel book={book} />}
        {section === "bonos" && (bondRisk ? <RateRisk risk={bondRisk} keyRates={keyRates} /> : <EmptyChart text="No hay bonos en la cartera." />)}
      </div>
    </div>
  );
}

function betaHint(reading: BetaReading | null): string {
  if (!reading) return "Falta la historia de precios";
  if (reading.beta === null) return reading.sessions === 0 ? "Sin historia del benchmark" : "El benchmark no se mueve en esta moneda";
  return `Explica el ${formatPct((reading.r2 ?? 0) * 100, 0)} de sus movimientos`;
}

function drawdownText(d: DrawdownReading): string {
  if (!d.troughDate) return "No bajó de su máximo en todo el período.";
  const now = d.recoveryDate ? `Recuperó el máximo el ${formatDateAR(d.recoveryDate)}` : "Todavía no volvió al máximo";
  return `${formatPct(d.maxPct, 1, true)} entre el ${formatDateAR(d.peakDate!)} y el ${formatDateAR(d.troughDate)}. ${now}; hoy está ${d.currentPct > -0.05 ? "en el máximo" : `${formatPct(d.currentPct, 1, true)} abajo`}.`;
}

// ---------------------------------------------------------------------------
// Cobertura
// ---------------------------------------------------------------------------

function describeExcluded(excluded: readonly ExcludedAsset[]): string {
  const byReason = new Map<ExclusionReason, string[]>();
  for (const e of excluded) byReason.set(e.reason, [...(byReason.get(e.reason) ?? []), `${e.symbol} (${formatPct(e.weightPct, 1)})`]);
  return [...byReason].map(([reason, names]) => `${EXCLUSION_TEXT[reason]}: ${names.join(", ")}`).join("; ");
}

function CoverageNote({
  reading,
  currency,
  failed,
}: {
  reading: { coveragePct: number; dates: string[]; excluded: ExcludedAsset[]; shortenedBy: string | null };
  currency: RiskCurrency;
  failed: boolean;
}) {
  const { coveragePct, dates, excluded, shortenedBy } = reading;
  const text = [
    `Riesgo medido ${CURRENCY_TEXT[currency]} sobre el ${formatPct(coveragePct, 0)} de la cartera y ${dates.length} ruedas, del ${formatDateAR(dates[0])} al ${formatDateAR(dates[dates.length - 1])}.`,
    excluded.length > 0 ? `Afuera, ${describeExcluded(excluded)}.` : "",
    shortenedBy ? `Arranca cuando empezó a cotizar ${shortenedBy}, que pesa más de ${HEAVY_PCT}%.` : "",
    failed ? "No se pudo actualizar la historia: va la última que llegó." : "",
  ]
    .filter(Boolean)
    .join(" ");
  return coveragePct < LOW_COVERAGE || failed ? (
    <div className="-mt-2.5">
      <SourceIssue text={text} />
    </div>
  ) : (
    <p className="text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{text}</p>
  );
}

// ---------------------------------------------------------------------------
// Riesgo por activo
// ---------------------------------------------------------------------------

interface AssetRiskRow {
  key: string;
  symbol: string;
  isBond: boolean;
  equityList: "stocks" | "cedears" | null;
  weightPct: number;
  vols: Record<VolWindow, number | null>;
  beta: number | null;
  volSharePct: number | null;
  tailSharePct: number | null;
}

const TOTAL_KEY = "cartera";

function AssetRiskTable({
  rows,
  reading,
  onSelectBond,
  onSelectEquity,
}: {
  rows: readonly AssetRiskRow[];
  reading: { vols: Record<VolWindow, number | null>; beta: BetaReading; volPct: number | null; undiversifiedPct: number };
  onSelectBond: (ticker: string) => void;
  onSelectEquity?: (paper: { list: "stocks" | "cedears"; symbol: string }) => void;
}) {
  const total: AssetRiskRow = {
    key: TOTAL_KEY,
    symbol: "Cartera",
    isBond: false,
    equityList: null,
    weightPct: 100,
    vols: reading.vols,
    beta: reading.beta.beta,
    volSharePct: 100,
    tailSharePct: 100,
  };
  const scale = Math.max(1, ...rows.map((r) => Math.abs(r.volSharePct ?? 0)));
  const strong = (row: AssetRiskRow, content: ReactNode) => (row.key === TOTAL_KEY ? <span className="font-semibold">{content}</span> : content);
  const volColumn = (window: VolWindow, className?: string): DataColumn<AssetRiskRow> => ({
    key: `vol${window}`,
    header: `Vol. ${window}r`,
    className,
    cell: (r) => strong(r, r.vols[window] === null ? "s/d" : formatPct(r.vols[window], 1)),
  });
  return (
    <>
      <DataTable
        caption="Volatilidad, beta y aporte al riesgo de cada activo"
        rows={[total, ...rows]}
        rowKey={(r) => r.key}
        columns={[
          {
            key: "activo",
            header: "Activo",
            align: "left",
            cell: (r) =>
              r.isBond ? (
                <button type="button" onClick={() => onSelectBond(r.symbol)} className="cursor-pointer underline-offset-4 hover:underline">
                  {r.symbol}
                </button>
              ) : r.equityList && onSelectEquity ? (
                <button
                  type="button"
                  onClick={() => onSelectEquity({ list: r.equityList!, symbol: r.symbol })}
                  className="cursor-pointer underline-offset-4 hover:underline"
                >
                  {r.symbol}
                </button>
              ) : (
                strong(r, <span className="break-words">{r.symbol}</span>)
              ),
          },
          { key: "peso", header: "Peso", className: "hidden @2xl:table-cell", cell: (r) => strong(r, formatPct(r.weightPct, 1)) },
          volColumn(20, "hidden @3xl:table-cell"),
          volColumn(60, "hidden @3xl:table-cell"),
          volColumn(252),
          { key: "beta", header: "Beta", cell: (r) => strong(r, r.beta === null ? "s/d" : number(r.beta)) },
          {
            key: "aporte",
            header: "Aporte al riesgo",
            className: "w-28",
            cell: (r) =>
              strong(
                r,
                <>
                  {r.volSharePct === null ? "s/d" : formatPct(r.volSharePct, 1)}
                  {r.key !== TOTAL_KEY && <CellBar share={((r.volSharePct ?? 0) / scale) * 100} />}
                </>
              ),
          },
          {
            key: "cola",
            header: "En las peores ruedas",
            className: "hidden @2xl:table-cell",
            cell: (r) => strong(r, r.tailSharePct === null ? "s/d" : formatPct(r.tailSharePct, 1)),
          },
        ]}
      />
      {reading.volPct !== null && (
        <p className="mt-2 text-xs leading-snug text-[var(--ink-secondary)]">
          Si todo se moviera junto, la volatilidad sería {formatPct(reading.undiversifiedPct, 1)}: la diversificación la baja a{" "}
          {formatPct(reading.volPct, 1)}.
        </p>
      )}
      <HowItWorks>
        <p>Vol. 20r, 60r y 252r: volatilidad anualizada (√252) de las últimas 20, 60 y 252 ruedas. El peso es sobre la parte con historia.</p>
        <p>Los retornos suman los cupones de los bonos. Los dividendos en efectivo no entran: la historia de precios no los trae.</p>
        <p>Aporte al riesgo: qué parte de la volatilidad pone cada uno, según su peso y cuánto se mueve con el resto. Negativo si la baja.</p>
        <p>En las peores ruedas: qué parte puso de lo que se perdió en el 5% de ruedas peores.</p>
      </HowItWorks>
    </>
  );
}

// ---------------------------------------------------------------------------
// VaR
// ---------------------------------------------------------------------------

function TailTable({ tails, sessions, money }: { tails: readonly TailRisk[]; sessions: number; money: (percent: number) => string }) {
  const at99 = tails.find((t) => t.confidence === 99 && t.horizon === 1);
  // El 95% es el que tiene casos para sostenerlo: va destacado, y el 99% en gris.
  const cell = (t: TailRisk, value: number) => (
    <>
      {t.confidence === 95 ? (
        <strong className="font-semibold">
          <SignedNumber value={value} decimals={2} suffix="%" />
        </strong>
      ) : (
        <span className="text-[var(--ink-secondary)]">{formatPct(value, 2, true)}</span>
      )}
      <span className="block whitespace-nowrap text-xs text-[var(--ink-secondary)]">{money(value)}</span>
    </>
  );
  return (
    <>
      <DataTable
        caption="VaR y pérdida media de la cola"
        rows={[...tails].sort((a, b) => a.confidence - b.confidence || a.horizon - b.horizon)}
        rowKey={(t) => `${t.confidence}-${t.horizon}`}
        columns={[
          {
            key: "caso",
            header: "Confianza",
            align: "left",
            cell: (t) => (
              <>
                <span className={t.confidence === 95 ? "font-semibold" : "text-[var(--ink-secondary)]"}>{t.confidence}%</span>
                <span className="block text-xs text-[var(--ink-secondary)]">{t.horizon === 1 ? "1 rueda" : "10 ruedas"}</span>
              </>
            ),
          },
          { key: "var", header: "VaR", cell: (t) => cell(t, t.varPct) },
          { key: "es", header: "Pérdida media (ES)", cell: (t) => cell(t, t.esPct) },
          { key: "casos", header: "Casos", className: "hidden @sm:table-cell", cell: (t) => `${t.tailCount}${NBSP}de${NBSP}${t.observations}` },
          { key: "normal", header: "VaR normal", className: "hidden @2xl:table-cell", cell: (t) => formatPct(t.normalPct, 2) },
        ]}
      />
      {at99 && (
        <SourceIssue
          text={`Usá el 95%. Al 99% la cola son ${at99.tailCount} ${at99.tailCount === 1 ? "rueda" : "ruedas"} sobre ${sessions}: una sola mala cambia el número, y no dice nada de una caída peor que las de esta historia.`}
        />
      )}
      <HowItWorks>
        <p>VaR: el umbral que solo se pasó en 5 (o 1) de cada 100 casos. Pérdida media: el promedio de los que lo pasaron. Casos: cuántos fueron.</p>
        <p>
          A 10 ruedas se usan los retornos reales de cada tramo de 10, que se superponen: independientes son {Math.floor(sessions / 10)}. No es el de
          una rueda por √10.
        </p>
        <p>VaR normal: el que daría la volatilidad sola, sin colas gordas. Va para comparar.</p>
      </HowItWorks>
    </>
  );
}

/** Los retornos diarios que hay detrás del VaR, con la cola aparte. */
function ReturnHistogram({ returns, var95 }: { returns: ReadonlyArray<number | null>; var95: TailRisk }) {
  const bins = returnHistogram(returns, var95.varPct);
  const step = bins.length > 0 ? bins[0].to - bins[0].from : 1;
  const decimals = Number.isInteger(step) ? 0 : step === 0.25 ? 2 : 1;
  const edge = (value: number) => `${formatNumberAR(Math.round(value * 100) / 100 + 0, decimals)}%`;
  return (
    <div className="mt-4 flex flex-1 flex-col">
      <Legend
        items={[
          { label: `Las ${var95.tailCount} peores ruedas`, color: MAIN_COLOR, mark: "bar" },
          { label: "El resto", color: REFERENCE_COLOR, mark: "bar" },
        ]}
      />
      <ChartFrame
        label={`Cantidad de ruedas según el retorno de la cartera, de ${edge(bins[0].from)} a ${edge(bins[bins.length - 1].to)}.`}
        className="min-h-44"
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={bins} margin={{ top: 6, right: 14, bottom: 0, left: 0 }} barCategoryGap={2}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis
              dataKey="from"
              tickFormatter={edge}
              tick={Y_AXIS_PROPS.tick}
              tickLine={false}
              axisLine={{ stroke: "var(--border-strong)" }}
              minTickGap={12}
            />
            <YAxis {...Y_AXIS_PROPS} allowDecimals={false} />
            <Tooltip
              cursor={{ fill: "var(--surface-subtle)" }}
              content={({ active, payload }) => {
                const b = active ? (payload?.[0]?.payload as (typeof bins)[number] | undefined) : undefined;
                return b ? <TooltipBox title={`De ${edge(b.from)} a ${edge(b.to)}`} rows={[{ label: "Ruedas", value: String(b.tail + b.rest) }]} /> : null;
              }}
            />
            <Bar dataKey="tail" stackId="ruedas" fill={MAIN_COLOR} isAnimationActive={false} />
            <Bar dataKey="rest" stackId="ruedas" fill={REFERENCE_COLOR} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </ChartFrame>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Caída
// ---------------------------------------------------------------------------

function DrawdownChart({ reading }: { reading: DrawdownReading }) {
  const { curve, maxPct, troughDate } = reading;
  const axis = buildLinearAxis([0, maxPct], { pad: Math.max(0.2, Math.abs(maxPct) * 0.06) });
  const top = 0;
  return (
    <ChartFrame label={`Caída de la cartera desde su máximo. ${drawdownText(reading)}`} className="min-h-64">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={curve} margin={{ top: 8, right: 10, bottom: 0, left: 0 }}>
          <CartesianGrid {...GRID_PROPS} />
          <XAxis {...SESSION_AXIS_PROPS} ticks={monthTicksOf(curve)} />
          <YAxis
            {...Y_AXIS_PROPS}
            domain={[axis.domain[0], top]}
            ticks={axis.ticks.filter((t) => t <= top)}
            tickFormatter={(v: number) => `${formatNumberAR(v, axis.decimals)}%`}
          />
          <Tooltip
            cursor={{ stroke: "var(--border-strong)" }}
            content={({ active, payload }) => {
              const p = active ? (payload?.[0]?.payload as (typeof curve)[number] | undefined) : undefined;
              return p ? <TooltipBox date={p.date} rows={[{ label: "Desde el máximo", value: formatPct(p.pct, 1, true), color: MAIN_COLOR }]} /> : null;
            }}
          />
          <Area dataKey="pct" stroke={MAIN_COLOR} strokeWidth={2} fill={MAIN_COLOR} fillOpacity={0.14} isAnimationActive={false} dot={false} />
          {troughDate && <ReferenceDot x={troughDate} y={maxPct} r={4} fill={MAIN_COLOR} stroke="var(--surface-panel)" strokeWidth={2} />}
        </AreaChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}

// ---------------------------------------------------------------------------
// DV01 y cobertura de los bonos
// ---------------------------------------------------------------------------

interface Dv01Row {
  label: string;
  note?: string;
  valueArs: number;
  sharePct: number;
  dv01Usd: number;
}

function RateRisk({ risk, keyRates }: { risk: PortfolioRiskAnalysis; keyRates: KeyRateReading }) {
  const factors: Dv01Row[] = risk.dv01Factors.map((f) => ({ ...f, label: f.factor, note: f.dv01Measures === "margin" ? "de margen" : undefined }));
  return (
    <div className="grid gap-4 @4xl:grid-cols-12">
      <Card
        id="pf-dv01"
        title="DV01 de los bonos"
        note="Dólares que se pierden por cada pb que sube la TIR."
        className="@4xl:col-span-5"
      >
        <div className="grid gap-5">
          <Dv01Table caption="DV01 por tramo de duration" header="Tramo de duration" rows={risk.dv01Buckets.filter((b) => b.valueArs > 0)} />
          <Dv01Table caption="DV01 por tipo de tasa" header="Tasa" rows={factors} />
        </div>
        {factors.some((f) => f.note) && (
          <HowItWorks>
            <p>En TAMAR y duales es por pb de margen: si sube la tasa, su pago sube con ella.</p>
          </HowItWorks>
        )}
      </Card>
      <HedgeCard hedges={risk.hedges} />
      <KeyRateCard reading={keyRates} />
    </div>
  );
}

const KEY_RATE_UNITS = [
  { value: "years", label: "Duration, en años" },
  { value: "usd", label: "US$ por pb" },
] as const;

/** Un plazo por fila y una tasa por columna: en el celular entran las que tenga la cartera. */
function KeyRateCard({ reading }: { reading: KeyRateReading }) {
  const [unit, setUnit] = useState<(typeof KEY_RATE_UNITS)[number]["value"]>("years");
  const { rows: families, missing } = reading;
  const totals = families.map((f) => f.dv01Usd.reduce((s, x) => s + x, 0));
  const scale = Math.max(1e-9, ...families.flatMap((f) => (unit === "years" ? f.durations : f.dv01Usd)));
  const usdDecimals = scale < 10 ? 2 : scale < 100 ? 1 : 0;
  const show = (value: number) => (unit === "years" ? formatNumberAR(value, 2) : formatMoney(value, "USD", false, usdDecimals));
  type Line = { key: string; label: string; cell: (family: number) => ReactNode };
  const lines: Line[] = [
    ...KEY_RATE_YEARS.map((years, node): Line => ({
      key: String(years),
      label: years === 0.5 ? "6 meses" : years === 1 ? "1 año" : `${years} años`,
      cell: (i) => {
        const value = (unit === "years" ? families[i].durations : families[i].dv01Usd)[node];
        return value === 0 ? (
          <span className="text-[var(--ink-secondary)]">—</span>
        ) : (
          <>
            {show(value)}
            <CellBar share={(value / scale) * 100} />
          </>
        );
      },
    })),
    { key: "total", label: "Todos los plazos", cell: (i) => <strong className="font-semibold">{show(unit === "years" ? families[i].duration : totals[i])}</strong> },
    { key: "convexity", label: "Convexity", cell: (i) => formatNumberAR(families[i].convexity, 1) },
    { key: "up", label: "Si sube 100 pb", cell: (i) => <SignedNumber value={families[i].up100Pct} decimals={1} suffix="%" /> },
    { key: "down", label: "Si baja 100 pb", cell: (i) => <SignedNumber value={families[i].down100Pct} decimals={1} suffix="%" /> },
  ];
  return (
    <Card id="pf-plazos" title="En qué plazo está el riesgo de tasa" note="Cuánto pierde cada familia si sube la tasa de un solo plazo." className="@4xl:col-span-12">
      {families.length > 0 ? (
        <>
          <div className="mb-2">
            <Segmented label="En qué se mide" options={KEY_RATE_UNITS} value={unit} onChange={setUnit} />
          </div>
          <div tabIndex={0} role="region" aria-label="Duration por plazo de la curva y convexity" className="overflow-x-auto">
            <div className="min-w-[30rem]">
              <DataTable
                caption="Duration por plazo de la curva y convexity"
                rows={lines}
                rowKey={(l) => l.key}
                columns={[
                  { key: "plazo", header: "Plazo", align: "left", cell: (l) => l.label },
                  ...families.map(
                    (f, i): DataColumn<Line> => ({
                      key: f.factor,
                      header: f.isMargin ? `${f.factor}, margen` : f.factor,
                      cell: (l) => l.cell(i),
                    })
                  ),
                ]}
              />
            </div>
          </div>
        </>
      ) : (
        <EmptyChart text="Ningún bono de la cartera tiene precio para medir su duration." />
      )}
      {missing.length > 0 && <SourceIssue text={`Sin medir, por falta de precio o de tasa: ${missing.join(", ")}.`} />}
      <HowItWorks>
        <p>Cada pago se reparte entre los dos plazos que lo rodean. Los plazos suman la duration modificada, y en dólares, el DV01 de arriba.</p>
        <p>Las familias no se suman: la tasa en dólares, la nominal en pesos y la real se mueven por separado. Cada bono se descuenta a su propia TIR.</p>
        <p>Convexity: cuánto se aparta de una recta el precio cuando la tasa se mueve mucho. Los 100 pb la incluyen, con toda la curva de esa familia moviéndose junta. Un bono con put cuenta su opción.</p>
      </HowItWorks>
    </Card>
  );
}

function Dv01Table({ caption, header, rows }: { caption: string; header: string; rows: readonly Dv01Row[] }) {
  const scale = Math.max(1e-9, ...rows.map((r) => r.dv01Usd));
  const decimals = scale < 10 ? 2 : scale < 100 ? 1 : 0;
  return (
    <DataTable
      caption={caption}
      rows={rows}
      rowKey={(r) => r.label}
      columns={[
        {
          key: "tramo",
          header,
          align: "left",
          cell: (r) => (
            <>
              {r.label}
              {r.note && <span className="block text-xs text-[var(--ink-secondary)]">{r.note}</span>}
            </>
          ),
        },
        { key: "valor", header: "Valor", className: "hidden whitespace-nowrap @2xl:table-cell", cell: (r) => formatAxisCompact(r.valueArs, { prefix: "$" }) },
        { key: "peso", header: "De los bonos", cell: (r) => formatPct(r.sharePct, 1) },
        {
          key: "dv01",
          header: "DV01",
          className: "w-32",
          cell: (r) => (
            <>
              {formatMoney(r.dv01Usd, "USD", false, decimals)}
              <CellBar share={(r.dv01Usd / scale) * 100} />
            </>
          ),
        },
      ]}
    />
  );
}

function HedgeCard({ hedges: h }: { hedges: PortfolioHedgeSuggestion }) {
  const nominal = (vn: number | null, ticker: string | null) => (vn && ticker ? `Vender ${formatNumberAR(vn, 0)} VN de ${ticker}` : null);
  const dlrValue =
    h.recommendedDlrContracts === null
      ? "Sin dato (falta MEP o DLR)"
      : h.recommendedDlrContracts > 0
        ? `Comprar ${formatNumberAR(h.recommendedDlrContracts, 0)} ${h.recommendedDlrContracts === 1 ? "contrato" : "contratos"} DLR`
        : null;
  const items: Array<{ label: string; value: string | null; text?: string }> = [
    {
      label: "Pesos contra una suba del dólar",
      value: dlrValue,
      text:
        h.arsExposureArs > 0
          ? `Bonos en pesos sin cubrir: ${
              h.arsExposureUsdEq === null ? formatMoney(h.arsExposureArs, "ARS", false, 0) : formatMoney(h.arsExposureUsdEq, "USD", false, 0)
            }.${h.dlrSymbol && h.dlrPrice ? ` ${h.dlrSymbol} a ${formatMoney(h.dlrPrice, "ARS", false, 1)}.` : ""}`
          : "No hay bonos en pesos sin cubrir.",
    },
    {
      label: "TIR en dólares",
      value: nominal(h.usdDv01RefNominalVN, h.usdDv01RefTicker),
    },
    {
      label: "Tasa fija en pesos",
      value: nominal(h.arsDv01RefNominalVN, h.arsDv01RefTicker),
    },
    { label: "Tasa real (CER)", value: nominal(h.cerDv01RefNominalVN, h.cerDv01RefTicker) },
  ];
  return (
    <Card
      id="pf-cobertura"
      title="Cobertura de los bonos"
      note="Tamaños para quedar neutro, sin comisiones ni garantías."
      className="@4xl:col-span-7"
    >
      <dl className="grid gap-x-6 gap-y-3 @4xl:grid-cols-2">
        {items.map((i) => (
          <div key={i.label} className="border-b border-[var(--border-hairline)] pb-3">
            <dt className="text-[0.8125rem] text-[var(--ink-secondary)]">{i.label}</dt>
            <dd>
              <span className="font-mono text-base font-semibold tabular-nums text-[var(--ink-primary)]">{i.value ?? "Nada para cubrir"}</span>
              {i.text && <span className="mt-0.5 block text-xs leading-snug text-[var(--ink-secondary)]">{i.text}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {(h.recommendedDlrContracts ?? 0) > 0 && (
        <CardNote>
          Los contratos DLR siguen al dólar oficial y la cartera se mide al MEP. Si sube el MEP y el oficial no, no compensan esa pérdida.
        </CardNote>
      )}
      <p className="mt-3 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
        {h.rotationHint ?? "Ningún bono pasa los 3 años de duration: no hace falta acortar."}
      </p>
      <HowItWorks>
        <p>Cada tasa se neutraliza con el bono líquido de su familia de duration más parecida: la nominal, la real y la de dólares son riesgos distintos.</p>
        <p>Del dólar se cubren los bonos en pesos que no lo acompañan; de los duales con pata dólar, solo lo que les falta. Un contrato DLR son US$1.000.</p>
        <p>Vender en corto en el mercado local es poco líquido: rotar suele ser más simple. TAMAR, duales y dólar linked no suman en tasa real.</p>
      </HowItWorks>
    </Card>
  );
}

