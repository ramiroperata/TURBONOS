"use client";

import { useRiskFreeHistory } from "@/components/useRiskFreeHistory";
import { averageRate } from "@/engine/riskFreeHistory";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Database, FileSpreadsheet, RefreshCw, RotateCcw, SlidersHorizontal, Wallet } from "lucide-react";
import { alignSeries } from "@/engine/research/alignSeries";
import { runBacktest } from "@/engine/research/backtest";
import { DEFAULT_STRATEGY_CONFIG } from "@/engine/research/strategies";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { exportResearchXlsx } from "@/lib/research/exportResearch";
import { clearLabDraft, isDefaultLab, loadLabDraft, saveLabDraft } from "@/lib/research/labStorage";
import { parseXrayParams } from "@/lib/research/xrayUrl";
import { moveTab } from "@/lib/tabKeys";
import { goToPlace } from "@/lib/viewLocation";
import {
  addsUp,
  alignActivePortfolio,
  assetsOf,
  dollarYields,
  freeSlot,
  initialLab,
  labelOf,
  pickAssets,
  putPortfolio,
  resolveRangeBounds,
  roomFor,
  slotFor,
  specOf,
  toHundred,
  totalPct,
  type LabOrigin,
  type LabPortfolio,
  type LabState,
  type LabWeight,
} from "@/lib/research/lab";
import type { MarginalFunding } from "@/engine/research/marginalFit";
import {
  MAX_RESEARCH_ASSETS,
  RETRYABLE_FAILURES,
  type AlignedDataset,
  type CovarianceMethod,
  type ResearchAssetId,
  type ResearchSeries,
  type StrategyConfig,
} from "@/types/research";
import { SourceIssue } from "../portfolio/ui";
import { SideStrip } from "../SideStrip";
import { PortfolioEditor } from "./PortfolioEditor";
import { ResearchBacktestTab } from "./ResearchBacktestTab";
import { ResearchFitTab, DEFAULT_FIT_CANDIDATES } from "./ResearchFitTab";
import { DEFAULT_OPTIMIZER, ResearchOptimizerTab, type OptimizerSettings } from "./ResearchOptimizerTab";
import { ResearchRegimesTab } from "./ResearchRegimesTab";
import { ResearchRiskTab } from "./ResearchRiskTab";
import { ResearchStrategyTab } from "./ResearchStrategyTab";
import { ResearchXrayTab } from "./ResearchXrayTab";
import { BUTTON, Notices, pct, SLOT_COLOR, TEXT_BUTTON, type PortfolioRun, type ResearchTabProps } from "./shared";
import { usePortfolioBridge, type BridgeMarket } from "./usePortfolioBridge";
import { useResearchHistory } from "./useResearchHistory";

type Tab = "radiografia" | "backtest" | "encaje" | "regimenes" | "estrategias" | "optimizacion" | "riesgo";
const TABS: ReadonlyArray<{ key: Tab; label: string }> = [
  { key: "radiografia", label: "Radiografía" },
  { key: "backtest", label: "Backtest" },
  { key: "encaje", label: "Qué sumar" },
  { key: "regimenes", label: "Regímenes" },
  { key: "estrategias", label: "Estrategias" },
  { key: "optimizacion", label: "Optimización" },
  { key: "riesgo", label: "Riesgo" },
];
const TAB_KEYS = new Set<string>(TABS.map((t) => t.key));
const SINGLE_PORTFOLIO_TABS = new Set<Tab>(["radiografia", "encaje", "estrategias", "optimizacion", "riesgo"]);
const SHARED_XRAY_KEYS = ["c", "n", "cap", "b", "r"] as const;

/** Con menos ruedas los resultados llevan aviso. */
const LOW_SAMPLE = 126;

interface Session {
  lab: LabState;
  tab: Tab;
  method: CovarianceMethod;
  optimizer: OptimizerSettings;
  strategy: StrategyConfig;
  preferForeignUsd: boolean;
  fitCandidates: ResearchAssetId[];
  fitWeightPct: number;
  fitFunding: MarginalFunding;
}

// Respaldo en memoria mientras la app está abierta; también se guarda en localStorage.
let session: Session = {
  lab: initialLab(),
  tab: "backtest",
  method: "ledoit_wolf",
  optimizer: DEFAULT_OPTIMIZER,
  strategy: DEFAULT_STRATEGY_CONFIG,
  preferForeignUsd: true,
  fitCandidates: [...DEFAULT_FIT_CANDIDATES],
  fitWeightPct: 5,
  fitFunding: { kind: "pro_rata" },
};

const BADGE = "inline-flex items-center rounded px-1.5 py-0.5 text-[0.6875rem] font-medium leading-tight";

function SeriesBadges({ series }: { series: ResearchSeries }) {
  return (
    <>
      <span className={`${BADGE} bg-[var(--surface-muted)] text-[var(--ink-secondary)]`}>
        {series.returnType === "total_return" ? "Total Return" : "Price Return"}
      </span>
      {series.isStored && <span className={`${BADGE} bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]`}>Guardado</span>}
    </>
  );
}

const SOURCE_NAME: Record<ResearchSeries["source"], string> = { yahoo: "Yahoo Finance", turbonos: "TURBONOS, al MEP" };

/** La tasa de hoy, con su fecha: la que se usa para mirar hacia adelante. */
const spotRate = (r: NonNullable<ResearchTabProps["riskFree"]>) => `${r.source === "STATIC_FALLBACK" ? "De respaldo, al" : "Al"} ${formatDateAR(r.asOfDate)}: ${pct(r.annualRate, 2)}`;

/** Con qué datos se calculó todo lo de abajo. */
function Transparency({
  dataset,
  series,
  riskFree,
  riskFreeHistory,
  isLoading,
  isRateLoading,
  scopeLabel,
  longerActiveStart,
}: {
  dataset: AlignedDataset | null;
  series: readonly ResearchSeries[];
  riskFree: ResearchTabProps["riskFree"];
  riskFreeHistory: ResearchTabProps["riskFreeHistory"];
  isLoading: boolean;
  isRateLoading: boolean;
  scopeLabel: string;
  longerActiveStart?: string | null;
}) {
  const [showSources, setShowSources] = useState(false);
  const limiting = dataset?.limitingAssetId ? labelOf(dataset.limitingAssetId) : null;
  const hasRange = dataset !== null && dataset.effectiveStartDate !== null && dataset.tradingDays > 1;
  const priceOnly = series.filter((s) => s.returnType === "price_return");
  const stored = series.filter((s) => s.isStored);
  const average = hasRange ? averageRate(riskFreeHistory, dataset.dates) : null;
  const isRatePending = isLoading || isRateLoading;
  const badge = (label: string, tone: string) => <span className={`${BADGE} ${tone}`}>{label}</span>;
  const facts: Array<{ label: string; value: string; hint?: string }> = [
    {
      label: scopeLabel,
      value: hasRange ? `${formatDateAR(dataset.effectiveStartDate!)} a ${formatDateAR(dataset.effectiveEndDate!)}` : isLoading ? "Bajando…" : "Sin datos",
      hint: hasRange ? `${formatNumberAR(dataset.tradingDays, 0)} ruedas con precio de todos` : undefined,
    },
    { label: "Quién lo limita", value: limiting ?? (hasRange ? "Ninguno" : "—"), hint: limiting ? "Es el que empieza más tarde" : undefined },
    {
      label: "Tasa sin riesgo",
      value: average !== null ? `UST 3M: ${pct(average, 2)} en promedio` : isRatePending ? "Bajando…" : "Sin dato",
      hint: average !== null ? `La de cada rueda.${riskFree ? ` ${spotRate(riskFree)}, para Optimización` : ""}` : isRatePending ? undefined : "Sin ella no hay Sharpe, Sortino ni Omega",
    },
  ];

  return (
    <section id="inv-datos" aria-label="Datos usados" className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)]">
      <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
        <dl className="contents">
          {facts.map((f) => (
            <div key={f.label} className="min-w-0">
              <dt className="text-xs text-[var(--ink-secondary)]">{f.label}</dt>
              <dd className="text-sm font-semibold tabular-nums text-[var(--ink-primary)]">
                {f.value}
                {f.hint && <span className="block text-xs font-normal text-[var(--ink-secondary)]">{f.hint}</span>}
              </dd>
            </div>
          ))}
        </dl>
        {series.length > 0 && (
          <div className="min-w-0">
            <p className="text-xs text-[var(--ink-secondary)]">Series</p>
            <p className="mt-0.5 flex flex-wrap gap-1.5">
              {series.length > priceOnly.length &&
                badge(`Total Return: ${series.length - priceOnly.length}`, "bg-[var(--surface-muted)] text-[var(--ink-secondary)]")}
              {priceOnly.length > 0 && badge(`Price Return: ${priceOnly.length}`, "bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]")}
              {stored.length > 0 && badge(`Guardadas: ${stored.length}`, "bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]")}
            </p>
            <button
              type="button"
              aria-expanded={showSources}
              onClick={() => setShowSources(!showSources)}
              className="mt-1 cursor-pointer text-xs text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
            >
              {showSources ? "Ocultar el detalle" : "Ver cada una"}
            </button>
          </div>
        )}
      </div>
      {hasRange && dataset.tradingDays - 1 < LOW_SAMPLE && <SourceIssue text={`Muestra corta: menos de ${LOW_SAMPLE} ruedas. Los resultados cambian mucho de un día a otro.`} />}
      {longerActiveStart && (
        <p className="mt-2.5 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
          Otra cartera acorta la comparación. En Radiografía, Optimización, Estrategias y Riesgo la cartera activa usa su historia completa desde{" "}
          <span className="font-medium text-[var(--ink-primary)]">{formatDateAR(longerActiveStart)}</span>.
        </p>
      )}
      {priceOnly.length > 0 && (
        <p className="mt-2.5 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
          <span className="font-medium text-[var(--ink-primary)]">{priceOnly.map((s) => labelOf(s.id)).join(", ")}</span>: solo precio, sin dividendos ni
          intereses. {priceOnly.length === 1 ? "Su rendimiento real fue mayor si pagó algo." : "Sus rendimientos reales fueron mayores si pagaron algo."}
        </p>
      )}
      {showSources && (
        <ul className="mt-3 divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
          {series.map((s) => (
            <li key={s.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-[0.8125rem]">
              <span className="font-medium text-[var(--ink-primary)]">{labelOf(s.id)}</span>
              <span className="text-[var(--ink-secondary)]">
                {SOURCE_NAME[s.source]}, del {formatDateAR(s.dates[0])} al {formatDateAR(s.dates.at(-1)!)}
              </span>
              <SeriesBadges series={s} />
              {s.warnings.length > 0 && <span className="basis-full text-xs leading-snug text-[var(--ink-secondary)]">{s.warnings.join(" ")}</span>}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 border-t border-[var(--border-hairline)] pt-2.5 text-xs leading-snug text-[var(--ink-secondary)]">
        Es información para analizar, no una recomendación de inversión. Los rendimientos pasados no aseguran los futuros. Todo en dólares, solo con las
        ruedas en que todos los activos tienen precio: no se rellena ningún faltante.
      </p>
    </section>
  );
}

/** Los activos con peso: uno en 0% no hace falta para simular. */
const held = (portfolio: LabPortfolio) => portfolio.weights.filter((w) => w.pct > 0).map((w) => w.id);

const listProblem = (ids: readonly string[]) => `Falta la historia de ${ids.map(labelOf).join(", ")}. Sin ella la cartera no se simula.`;

function readInitialXray() {
  if (typeof window === "undefined") return null;
  try {
    return parseXrayParams(new URLSearchParams(window.location.search));
  } catch {
    return null;
  }
}

function readTabFromUrl(): Tab | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = new URLSearchParams(window.location.search).get("tab")?.toLowerCase();
    return raw && TAB_KEYS.has(raw) ? (raw as Tab) : null;
  } catch {
    return null;
  }
}

function clearSharedXrayFromUrl(): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    let changed = false;
    for (const key of SHARED_XRAY_KEYS) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    if (changed) window.history.replaceState(window.history.state, "", url.toString());
  } catch {
    // Ignorar errores de history API.
  }
}

function readInitialSession(): { draft: Session; hasSharedUrl: boolean } {
  const parsed = readInitialXray();
  const hasSharedPayload = Boolean(parsed && (parsed.portfolio || Object.keys(parsed.settingsPatch).length > 0));
  const stored = hasSharedPayload ? null : loadLabDraft();
  const baseLab = stored?.lab ?? session.lab;
  const urlTab = readTabFromUrl();
  const nextTab: Tab = urlTab ?? (parsed?.openXray ? "radiografia" : session.tab);

  const lab: LabState = hasSharedPayload && parsed
    ? {
        ...baseLab,
        ...(parsed.portfolio ? { portfolios: [parsed.portfolio], activeSlot: 0 } : {}),
        settings: { ...baseLab.settings, ...parsed.settingsPatch },
      }
    : baseLab;

  return {
    hasSharedUrl: hasSharedPayload,
    draft: {
      lab,
      tab: nextTab,
      method: stored?.method ?? session.method,
      optimizer: stored?.optimizer ?? session.optimizer,
      strategy: stored?.strategy ?? session.strategy,
      preferForeignUsd: stored?.preferForeignUsd ?? session.preferForeignUsd,
      fitCandidates: stored?.fitCandidates ?? session.fitCandidates,
      fitWeightPct: stored?.fitWeightPct ?? session.fitWeightPct,
      fitFunding: stored?.fitFunding ?? session.fitFunding,
    },
  };
}

/** Laboratorio cuantitativo: compara, optimiza y mide el riesgo de carteras en dólares. Solo lee la Cartera. */
export function ResearchView({
  market,
  onOpenPortfolio,
  autoBringNonce = 0,
}: {
  market: BridgeMarket;
  onOpenPortfolio: () => void;
  autoBringNonce?: number;
}) {
  const [initial] = useState(() => readInitialSession());
  const [lab, setLab] = useState<LabState>(initial.draft.lab);
  const [tab, setTab] = useState<Tab>(initial.draft.tab);
  const [method, setMethod] = useState(initial.draft.method);
  const [optimizer, setOptimizer] = useState(initial.draft.optimizer);
  const [strategy, setStrategy] = useState(initial.draft.strategy);
  const [preferForeignUsd, setPreferForeignUsd] = useState(initial.draft.preferForeignUsd);
  const [fitCandidates, setFitCandidates] = useState(initial.draft.fitCandidates);
  const [fitWeightPct, setFitWeightPct] = useState(initial.draft.fitWeightPct);
  const [fitFunding, setFitFunding] = useState(initial.draft.fitFunding);
  const [notes, setNotes] = useState<string[]>([]);
  const [editorOpen, setEditorOpen] = useState(() => {
    const activeInitial = initial.draft.lab.portfolios.find((p) => p.slot === initial.draft.lab.activeSlot) ?? initial.draft.lab.portfolios[0];
    return !activeInitial || activeInitial.weights.length === 0;
  });
  const [transparencyOpen, setTransparencyOpen] = useState(false);

  const hasSharedUrlRef = useRef(initial.hasSharedUrl);
  const handledBringRef = useRef(0);

  const updateLab = (updater: (prev: LabState) => LabState) => {
    if (hasSharedUrlRef.current) {
      hasSharedUrlRef.current = false;
      clearSharedXrayFromUrl();
    }
    setLab(updater);
  };

  const selectTab = (nextTab: Tab) => {
    setTab(nextTab);
    try {
      const url = new URL(window.location.href);
      if (nextTab === "backtest") url.searchParams.delete("tab");
      else url.searchParams.set("tab", nextTab);
      goToPlace(url);
    } catch {
      // Ignorar errores de history API.
    }
  };

  useEffect(() => {
    const onPopState = () => {
      setTab(readTabFromUrl() ?? "backtest");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const draft: Session = { lab, tab, method, optimizer, strategy, preferForeignUsd, fitCandidates, fitWeightPct, fitFunding };
    session = draft;
    if (hasSharedUrlRef.current) return;
    saveLabDraft({
      lab,
      method,
      optimizer,
      strategy,
      preferForeignUsd,
      fitCandidates,
      fitWeightPct,
      fitFunding,
    });
  }, [lab, tab, method, optimizer, strategy, preferForeignUsd, fitCandidates, fitWeightPct, fitFunding]);

  const { valuations } = market;
  const bridge = usePortfolioBridge(market);
  const ids = useMemo(() => assetsOf(lab), [lab]);
  const labAssetIds = useMemo(() => new Set<string>(ids), [ids]);
  const history = useResearchHistory(ids);
  const { series: seriesById, failed: failedById, riskFree, isLoading, error } = history;
  const firstDate = useMemo(() => Object.values(seriesById).reduce<string | null>((min, s) => (min === null || s.dates[0] < min ? s.dates[0] : min), null), [seriesById]);
  const { history: riskFreeHistory, isLoading: isRateLoading } = useRiskFreeHistory(firstDate);

  // Escribir un peso no espera a que se rehagan las simulaciones.
  const shown = useDeferredValue(lab);
  const { settings } = shown;

  const dataset = useMemo(() => {
    const complete = shown.portfolios.filter((p) => totalPct(p.weights) > 0 && held(p).every((id) => seriesById[id]));
    // Una cartera sin toda su historia no se calcula: que tampoco les recorte el período a las demás.
    const wanted = assetsOf({ ...shown, portfolios: complete }).filter((id) => seriesById[id]);
    if (complete.length === 0) return null;
    const series = wanted.map((id) => seriesById[id]);
    const whole = alignSeries(series);
    const bounds = resolveRangeBounds(settings, whole.dates);
    return bounds.from === undefined && bounds.to === undefined ? whole : alignSeries(series, bounds);
  }, [shown, settings, seriesById]);

  const { benchmark: benchmarkId } = settings;
  const benchmark = useMemo(() => {
    const own = dataset && benchmarkId ? pickAssets(dataset, [benchmarkId]) : null;
    if (!own || !benchmarkId) return null;
    const spec = specOf({ slot: 0, name: labelOf(benchmarkId), weights: [{ id: benchmarkId, pct: 100 }], rebalance: "none", origin: "manual" }, settings);
    const result = runBacktest(own, spec, { riskFree: riskFreeHistory });
    return result && { label: labelOf(benchmarkId), result, returns: own.returns[0] };
  }, [dataset, benchmarkId, settings, riskFreeHistory]);

  const runs = useMemo(
    () =>
      shown.portfolios.map((portfolio): PortfolioRun => {
        const base = { portfolio, color: SLOT_COLOR[portfolio.slot] };
        const used = held(portfolio);
        if (portfolio.weights.length === 0) return { ...base, result: null, problem: "Agregale activos a esta cartera." };
        if (used.length === 0) return { ...base, result: null, problem: "Todos los pesos están en 0%." };
        const missing = used.filter((id) => !seriesById[id]);
        if (missing.length > 0) return { ...base, result: null, problem: listProblem(missing) };
        const own = dataset && pickAssets(dataset, used);
        const result = own && runBacktest(own, specOf(portfolio, settings), { riskFree: riskFreeHistory, benchmarkReturns: benchmark?.returns ?? null });
        return { ...base, result, problem: result ? null : "Los activos no tienen ruedas en común en el período elegido." };
      }),
    [shown.portfolios, settings, dataset, benchmark, seriesById, riskFreeHistory]
  );
  const active = runs.find((r) => r.portfolio.slot === shown.activeSlot) ?? runs[0];
  const activePortfolioShown = shown.portfolios.find((p) => p.slot === shown.activeSlot) ?? shown.portfolios[0];
  const activeAlignment = useMemo(
    () => alignActivePortfolio(activePortfolioShown, settings, seriesById),
    [activePortfolioShown, settings, seriesById]
  );
  const activeBenchmark = useMemo(() => {
    const own = activeAlignment?.benchmarkDataset ?? null;
    if (!own || !benchmarkId) return null;
    const spec = specOf({ slot: 0, name: labelOf(benchmarkId), weights: [{ id: benchmarkId, pct: 100 }], rebalance: "none", origin: "manual" }, settings);
    const result = runBacktest(own, spec, { riskFree: riskFreeHistory });
    return result && { label: labelOf(benchmarkId), result, returns: own.returns[0] };
  }, [activeAlignment, benchmarkId, settings, riskFreeHistory]);
  const activeOwnRun = useMemo<PortfolioRun>(() => {
    const base = { portfolio: activePortfolioShown, color: SLOT_COLOR[activePortfolioShown.slot] };
    const used = held(activePortfolioShown);
    if (activePortfolioShown.weights.length === 0) return { ...base, result: null, problem: "Agregale activos a esta cartera." };
    if (used.length === 0) return { ...base, result: null, problem: "Todos los pesos están en 0%." };
    const missing = used.filter((id) => !seriesById[id]);
    if (missing.length > 0) return { ...base, result: null, problem: listProblem(missing) };
    const own = activeAlignment ? pickAssets(activeAlignment.activeDataset, used) : null;
    const result =
      own &&
      runBacktest(own, specOf(activePortfolioShown, settings), {
        riskFree: riskFreeHistory,
        benchmarkReturns: activeBenchmark?.returns ?? null,
      });
    return { ...base, result, problem: result ? null : "Los activos no tienen ruedas en común en el período elegido." };
  }, [activePortfolioShown, seriesById, activeAlignment, settings, riskFreeHistory, activeBenchmark]);
  const compareActiveDataset = useMemo(() => {
    // Uno en 0% también es candidato para optimizar; si no tiene historia, queda afuera y lo dice su renglón.
    const candidates = active.portfolio.weights.filter((w) => w.pct > 0 || seriesById[w.id]).map((w) => w.id);
    const own = dataset && pickAssets(dataset, candidates);
    return own && own.dates.length > 2 ? own : null;
  }, [dataset, active.portfolio.weights, seriesById]);
  const yieldByAsset = useMemo(() => dollarYields(valuations), [valuations]);
  const isSinglePortfolioTab = SINGLE_PORTFOLIO_TABS.has(tab);
  const shownDataset = isSinglePortfolioTab ? (activeAlignment?.activeDataset ?? dataset) : dataset;
  const shownSeries = useMemo(
    () => (shownDataset?.assetIds ?? []).flatMap((id) => (seriesById[id] ? [seriesById[id]] : [])),
    [shownDataset, seriesById]
  );

  const place = (origin: LabOrigin, name: string, weights: LabWeight[], keepActive: boolean) => {
    const slot = slotFor(lab.portfolios, origin);
    if (slot === null) return;
    const next: LabPortfolio = { slot, name, weights: toHundred(weights), rebalance: "quarterly", origin };
    updateLab((prev) => ({ ...prev, portfolios: putPortfolio(prev.portfolios, next), activeSlot: keepActive ? prev.activeSlot : slot }));
  };

  const bringSlot = slotFor(lab.portfolios, "cartera");
  const bringPortfolio = async () => {
    const hasRoom = roomFor(lab, bringSlot);
    const brought = await bridge.bring((id: ResearchAssetId, own) => hasRoom(id, own), preferForeignUsd);
    const left = brought.leftOut.map((l) => `${l.symbol} (${l.reason})`).join(", ");
    if (brought.weights.length > 0) place("cartera", "Mi Cartera", brought.weights, false);
    setNotes([
      brought.weights.length > 0
        ? `Se trajeron ${brought.weights.length} activos de tu Cartera, el ${formatNumberAR(brought.coveragePct, 0)}% del valor de tus títulos en todas tus cuentas. Los pesos se llevaron a 100% y el efectivo no cuenta.`
        : "No se pudo traer ningún activo de tu Cartera.",
      ...brought.mappedNotes,
      ...(left ? [`Quedaron afuera: ${left}.`] : []),
      ...(brought.quotesFailed ? ["No respondieron las cotizaciones de acciones, CEDEARs y fondos. Reintentá en un rato."] : []),
      ...(brought.unchecked.length > 0
        ? [`No respondió la historia de ${brought.unchecked.join(", ")}: puede faltar un split y los pesos estar mal. Volvé a traerla en un rato.`]
        : []),
    ]);
  };

  useEffect(() => {
    if (!autoBringNonce || autoBringNonce === handledBringRef.current || bridge.isLoading) return;
    if (bridge.isEmpty || bringSlot === null) {
      handledBringRef.current = autoBringNonce;
      return;
    }
    let active = true;
    void Promise.resolve().then(() => {
      if (!active || autoBringNonce === handledBringRef.current) return;
      handledBringRef.current = autoBringNonce;
      void bringPortfolio();
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoBringNonce, bridge.isLoading, bridge.isEmpty, bringSlot]);

  const resetDefaults = () => {
    clearLabDraft();
    clearSharedXrayFromUrl();
    hasSharedUrlRef.current = false;
    setLab(initialLab());
    setMethod("ledoit_wolf");
    setOptimizer(DEFAULT_OPTIMIZER);
    setStrategy(DEFAULT_STRATEGY_CONFIG);
    setPreferForeignUsd(true);
    setFitCandidates([...DEFAULT_FIT_CANDIDATES]);
    setFitWeightPct(5);
    setFitFunding({ kind: "pro_rata" });
    setNotes([]);
  };

  const failures = ids.flatMap((id) => (failedById[id] ? [failedById[id]] : []));
  const problems = runs.flatMap((r) => (r.problem && !(isLoading && r.portfolio.weights.length > 0) ? [`${r.portfolio.name || "Sin nombre"}: ${r.problem}`] : []));
  const benchmarkFailure = lab.settings.benchmark ? failedById[lab.settings.benchmark] : undefined;
  const compareTabProps: ResearchTabProps = {
    runs,
    active,
    benchmark,
    dataset,
    activeDataset: compareActiveDataset,
    seriesById,
    riskFree,
    riskFreeHistory,
    isLoading,
  };
  const singleTabProps: ResearchTabProps = {
    runs,
    active: activeOwnRun,
    benchmark: activeBenchmark,
    dataset: activeAlignment?.activeDataset ?? null,
    activeDataset: activeAlignment?.activeDataset ?? null,
    seriesById,
    riskFree,
    riskFreeHistory,
    isLoading,
  };

  const activePortfolio = lab.portfolios.find((p) => p.slot === lab.activeSlot) ?? lab.portfolios[0];
  const isEditorShown = editorOpen || activePortfolio.weights.length === 0;
  const hasRange = shownDataset !== null && shownDataset.effectiveStartDate !== null && shownDataset.tradingDays > 1;
  const isLowSample = hasRange && shownDataset.tradingDays - 1 < LOW_SAMPLE;
  const priceOnly = shownSeries.filter((s) => s.returnType === "price_return");
  const hasDataWarning = isLowSample || priceOnly.length > 0;
  const longerActiveStart =
    !isSinglePortfolioTab &&
    activeAlignment?.activeDataset.effectiveStartDate &&
    dataset?.effectiveStartDate &&
    activeAlignment.activeDataset.effectiveStartDate < dataset.effectiveStartDate
      ? activeAlignment.activeDataset.effectiveStartDate
      : null;
  const isChangedFromDefault = !isDefaultLab(lab);

  return (
    <section aria-label="Investigación" className="space-y-3">
      <h2 className="sr-only">Investigación</h2>
      <div className="space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-2.5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div role="group" aria-label="Cartera activa" className="flex flex-wrap items-center gap-1.5">
              {lab.portfolios.map((p) => {
                const isSelected = p.slot === activePortfolio.slot;
                return (
                  <button
                    key={p.slot}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => updateLab((prev) => ({ ...prev, activeSlot: p.slot }))}
                    className={`inline-flex min-h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[0.8125rem] font-medium transition-colors ${
                      isSelected
                        ? "border-[var(--border-strong)] bg-[var(--surface-muted)] text-[var(--ink-primary)]"
                        : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: SLOT_COLOR[p.slot] }} />
                    <span className="truncate max-w-40">{p.name || "Sin nombre"}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-[var(--ink-secondary)]">
              <span className={activePortfolio.weights.length > 0 && !addsUp(activePortfolio.weights) ? "font-medium text-[var(--signal-warn)]" : undefined}>
                {activePortfolio.weights.length} {activePortfolio.weights.length === 1 ? "activo" : "activos"}
                {activePortfolio.weights.length > 0 && !addsUp(activePortfolio.weights) ? ` (${formatNumberAR(totalPct(activePortfolio.weights), 1)}%)` : ""}
              </span>
              {hasRange && (
                <>
                  {" · "}
                  <span className={isLowSample ? "font-medium text-[var(--signal-warn)]" : undefined}>
                    {formatDateAR(shownDataset.effectiveStartDate!)} a {formatDateAR(shownDataset.effectiveEndDate!)} ({formatNumberAR(shownDataset.tradingDays, 0)} ruedas)
                  </span>
                </>
              )}
              {lab.settings.benchmark && <> · vs {labelOf(lab.settings.benchmark)}</>}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-expanded={isEditorShown}
              aria-controls="inv-editor-panel"
              onClick={() => setEditorOpen((open) => !open)}
              className={BUTTON}
            >
              {isEditorShown ? <ChevronUp aria-hidden className="h-4 w-4" /> : <SlidersHorizontal aria-hidden className="h-4 w-4" />}
              {isEditorShown ? "Ocultar editor" : "Editar carteras y condiciones"}
            </button>
            <button
              type="button"
              aria-expanded={transparencyOpen}
              aria-controls="inv-datos"
              onClick={() => setTransparencyOpen((open) => !open)}
              className={BUTTON}
            >
              <Database aria-hidden className="h-4 w-4" />
              Datos
              {hasDataWarning && <span aria-hidden className="h-2 w-2 rounded-full bg-[var(--signal-warn)]" />}
              {transparencyOpen ? <ChevronUp aria-hidden className="h-3.5 w-3.5" /> : <ChevronDown aria-hidden className="h-3.5 w-3.5" />}
            </button>
            {!(bridge.isEmpty && !bridge.isLoading) && (
              <>
                <label className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
                  <input
                    type="checkbox"
                    checked={preferForeignUsd}
                    onChange={(e) => setPreferForeignUsd(e.target.checked)}
                    className="h-3.5 w-3.5 cursor-pointer accent-[var(--brand-accent)]"
                  />
                  <span>CEDEARs/ADRs EE.UU.</span>
                </label>
                <button
                  type="button"
                  onClick={() => void bringPortfolio()}
                  disabled={bridge.isBringing || bridge.isLoading || bringSlot === null}
                  title={bringSlot === null ? "Las tres carteras están ocupadas: quitá una para traer la tuya" : "Solo lee tu Cartera: no la cambia"}
                  className={BUTTON}
                >
                  <Wallet aria-hidden className="h-4 w-4" />
                  {bridge.isBringing ? "Trayendo…" : "Traer mi Cartera"}
                </button>
                <button type="button" onClick={onOpenPortfolio} className={BUTTON}>
                  Ir a Cartera
                </button>
              </>
            )}
            {bridge.isEmpty && !bridge.isLoading && (
              <button type="button" onClick={onOpenPortfolio} className={BUTTON}>
                <Wallet aria-hidden className="h-4 w-4" />
                Cargar mi Cartera
              </button>
            )}
            <button
              type="button"
              disabled={!runs.some((r) => r.result !== null)}
              title="Descargar resumen, pesos, evolución, retornos mensuales y crisis en Excel"
              onClick={() => {
                const exportRuns = runs.flatMap((r) => (r.result ? [{ name: r.portfolio.name || "Sin nombre", result: r.result }] : []));
                const exportActive = active.result ? { name: active.portfolio.name || "Sin nombre", result: active.result } : exportRuns[0];
                if (!exportActive) return;
                exportResearchXlsx({
                  runs: exportRuns,
                  activeName: exportActive.name,
                  activeResult: exportActive.result,
                  benchmark: benchmark ? { label: benchmark.label, result: benchmark.result } : null,
                  settings: lab.settings,
                  riskFreeHistory,
                  dataset,
                });
              }}
              className={BUTTON}
            >
              <FileSpreadsheet aria-hidden className="h-4 w-4" />
              Exportar .xlsx
            </button>
            {isChangedFromDefault && (
              <button type="button" onClick={resetDefaults} className={`${TEXT_BUTTON} gap-1 px-1`}>
                <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                Restablecer
              </button>
            )}
          </div>
        </div>
        {!transparencyOpen && hasDataWarning && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--ink-secondary)]">
            {isLowSample && <span className="text-[var(--signal-warn)]">Muestra corta ({shownDataset!.tradingDays - 1} ruedas).</span>}
            {priceOnly.length > 0 && <span>Solo precio (sin dividendos/cupones): {priceOnly.map((s) => labelOf(s.id)).join(", ")}.</span>}
            <button
              type="button"
              onClick={() => setTransparencyOpen(true)}
              className="cursor-pointer underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
            >
              Ver datos
            </button>
          </p>
        )}
        {(notes.length > 0 || bringSlot === null) && (
          <div role="status" className="pt-0.5">
            <Notices items={bringSlot === null ? ["Las tres carteras están ocupadas: quitá una para traer la tuya.", ...notes] : notes} />
          </div>
        )}
      </div>

      {isEditorShown && (
        <div id="inv-editor-panel">
          <PortfolioEditor
            lab={lab}
            valuations={valuations}
            seriesById={seriesById}
            failedById={failedById}
            onSelect={(activeSlot) => updateLab((prev) => ({ ...prev, activeSlot }))}
            onAddPortfolio={() =>
              updateLab((prev) => {
                const slot = freeSlot(prev.portfolios);
                if (slot === null) return prev;
                const next: LabPortfolio = { slot, name: `Cartera ${slot + 1}`, weights: [], rebalance: "quarterly", origin: "manual" };
                return { ...prev, portfolios: putPortfolio(prev.portfolios, next), activeSlot: slot };
              })
            }
            onRemovePortfolio={(slot) => {
              setNotes([]);
              updateLab((prev) => {
                const portfolios = prev.portfolios.filter((p) => p.slot !== slot);
                return portfolios.length === 0 ? prev : { ...prev, portfolios, activeSlot: portfolios[0].slot };
              });
            }}
            onChange={(portfolio) => updateLab((prev) => ({ ...prev, portfolios: putPortfolio(prev.portfolios, portfolio) }))}
            onSettings={(patch) => updateLab((prev) => ({ ...prev, settings: { ...prev.settings, ...patch } }))}
          />
        </div>
      )}

      {(error || failures.length > 0 || problems.length > 0) && (
        <div role="alert" className="flex flex-wrap items-start gap-x-4 gap-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4">
          <div className="min-w-0 flex-1 basis-64">
            <Notices
              items={[
                ...(error ? [error] : []),
                ...(error ? [] : problems),
                ...(benchmarkFailure ? [`Benchmark: ${benchmarkFailure.message}`] : []),
              ]}
            />
          </div>
          {(error || failures.some((f) => RETRYABLE_FAILURES.includes(f.code))) && (
            <button type="button" onClick={history.retry} className={BUTTON}>
              <RefreshCw aria-hidden className="h-4 w-4" />
              Reintentar
            </button>
          )}
        </div>
      )}

      {transparencyOpen && (
        <Transparency
          dataset={shownDataset}
          series={shownSeries}
          riskFree={riskFree}
          riskFreeHistory={riskFreeHistory}
          isLoading={isLoading}
          isRateLoading={isRateLoading}
          scopeLabel={isSinglePortfolioTab ? "Período de la cartera activa" : "Período común entre carteras"}
          longerActiveStart={longerActiveStart}
        />
      )}

      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-2 shadow-[var(--shadow-card)]">
        <SideStrip as="div" label="Secciones de Investigación" active={tab}>
          <div role="tablist" aria-label="Secciones de Investigación" onKeyDown={(e) => moveTab(e, TABS.map((t) => t.key), tab, selectTab)} className="flex w-max gap-1">
            {TABS.map(({ key, label }) => (
              <button
                key={key}
                id={`inv-tab-${key}`}
                type="button"
                role="tab"
                aria-selected={tab === key}
                aria-controls="inv-panel"
                tabIndex={tab === key ? 0 : -1}
                onClick={() => selectTab(key)}
                className={`min-h-9 shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-3 text-[0.8125rem] font-medium transition-colors ${
                  tab === key ? "accent-solid" : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </SideStrip>
      </div>

      <div id="inv-panel" role="tabpanel" aria-labelledby={`inv-tab-${tab}`}>
        {tab === "radiografia" ? (
          <ResearchXrayTab
            {...singleTabProps}
            method={method}
            settings={lab.settings}
            onLoadPreset={(name, weights) => {
              setNotes([]);
              updateLab((prev) => {
                const current = prev.portfolios.find((p) => p.slot === prev.activeSlot);
                const next: LabPortfolio = {
                  slot: prev.activeSlot,
                  name,
                  weights: toHundred(weights),
                  rebalance: current?.rebalance ?? "quarterly",
                  origin: "manual",
                };
                return { ...prev, portfolios: putPortfolio(prev.portfolios, next) };
              });
            }}
          />
        ) : tab === "backtest" ? (
          <ResearchBacktestTab {...compareTabProps} />
        ) : tab === "encaje" ? (
          <ResearchFitTab
            active={activeOwnRun}
            valuations={valuations}
            labAssetIds={labAssetIds}
            seriesById={seriesById}
            failedById={failedById}
            riskFreeHistory={riskFreeHistory}
            settings={lab.settings}
            method={method}
            onMethod={setMethod}
            candidates={fitCandidates}
            onCandidates={setFitCandidates}
            weightPct={fitWeightPct}
            onWeightPct={setFitWeightPct}
            funding={fitFunding}
            onFunding={setFitFunding}
            canTestMerged={(mergedWeights) => {
              const testSlot = slotFor(lab.portfolios, "optimizer");
              if (testSlot === null) return "Las tres carteras están ocupadas: quitá una para probar el resultado.";
              const others = assetsOf({ ...lab, portfolios: lab.portfolios.filter((p) => p.slot !== testSlot) });
              return new Set([...others, ...Object.keys(mergedWeights)]).size > MAX_RESEARCH_ASSETS
                ? `Supera el máximo de ${MAX_RESEARCH_ASSETS} activos simultáneos.`
                : null;
            }}
            canAddToActive={(candidateId) => {
              const current = lab.portfolios.find((p) => p.slot === lab.activeSlot) ?? lab.portfolios[0];
              const own = new Set<string>(current.weights.map((w) => w.id));
              if (own.has(candidateId)) return null;
              return roomFor(lab, current.slot)(candidateId, own)
                ? null
                : `Se llegó al máximo de ${MAX_RESEARCH_ASSETS} activos simultáneos.`;
            }}
            onTestMerged={(name, weights) => {
              place("optimizer", name, weights, true);
              selectTab("backtest");
            }}
            onAddToOptimizer={(candidateId) => {
              updateLab((prev) => {
                const current = prev.portfolios.find((p) => p.slot === prev.activeSlot) ?? prev.portfolios[0];
                if (current.weights.some((w) => w.id === candidateId)) return prev;
                const own = new Set<string>(current.weights.map((w) => w.id));
                if (!roomFor(prev, current.slot)(candidateId, own)) return prev;
                const next: LabPortfolio = { ...current, weights: [...current.weights, { id: candidateId, pct: 0 }], origin: "manual" };
                return { ...prev, portfolios: putPortfolio(prev.portfolios, next) };
              });
              selectTab("optimizacion");
            }}
          />
        ) : tab === "regimenes" ? (
          <ResearchRegimesTab {...compareTabProps} />
        ) : tab === "estrategias" ? (
          <ResearchStrategyTab
            {...singleTabProps}
            settings={lab.settings}
            config={strategy}
            onConfig={(patch) => setStrategy((prev) => ({ ...prev, ...patch }))}
            optimizer={optimizer}
            covarianceMethod={method}
            onOpenOptimizer={() => selectTab("optimizacion")}
          />
        ) : tab === "optimizacion" ? (
          <ResearchOptimizerTab
            {...singleTabProps}
            method={method}
            onMethod={setMethod}
            settings={optimizer}
            onSettings={setOptimizer}
            yieldByAsset={yieldByAsset}
            canTest={slotFor(lab.portfolios, "optimizer") !== null}
            onTest={(name, weights) => {
              place("optimizer", name, weights, true);
              selectTab("backtest");
            }}
            onWalkForward={(optimizerKind) => {
              setStrategy((prev) => ({ ...prev, kind: "walk_forward", optimizerKind }));
              selectTab("estrategias");
            }}
          />
        ) : (
          <ResearchRiskTab {...singleTabProps} settings={lab.settings} method={method} onMethod={setMethod} />
        )}
      </div>
    </section>
  );
}
