"use client";

import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { FileSpreadsheet, RefreshCw, Wallet } from "lucide-react";
import { alignSeries } from "@/engine/research/alignSeries";
import { runBacktest } from "@/engine/research/backtest";
import { DEFAULT_STRATEGY_CONFIG } from "@/engine/research/strategies";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { exportResearchXlsx } from "@/lib/research/exportResearch";
import { parseXrayParams } from "@/lib/research/xrayUrl";
import { moveTab } from "@/lib/tabKeys";
import {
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
import { PortfolioEditor } from "./PortfolioEditor";
import { ResearchBacktestTab } from "./ResearchBacktestTab";
import { ResearchFitTab, DEFAULT_FIT_CANDIDATES } from "./ResearchFitTab";
import { DEFAULT_OPTIMIZER, ResearchOptimizerTab, type OptimizerSettings } from "./ResearchOptimizerTab";
import { ResearchRegimesTab } from "./ResearchRegimesTab";
import { ResearchRiskTab } from "./ResearchRiskTab";
import { ResearchStrategyTab } from "./ResearchStrategyTab";
import { ResearchXrayTab } from "./ResearchXrayTab";
import { BUTTON, Notices, pct, SLOT_COLOR, type PortfolioRun, type ResearchTabProps } from "./shared";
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

// Vive mientras la app está abierta. No se guarda en el navegador: la vista no escribe nada.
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

/** Con qué datos se calculó todo lo de abajo. */
function Transparency({
  dataset,
  series,
  riskFree,
  isLoading,
}: {
  dataset: AlignedDataset | null;
  series: readonly ResearchSeries[];
  riskFree: ResearchTabProps["riskFree"];
  isLoading: boolean;
}) {
  const [showSources, setShowSources] = useState(false);
  const limiting = dataset?.limitingAssetId ? labelOf(dataset.limitingAssetId) : null;
  const hasRange = dataset !== null && dataset.effectiveStartDate !== null && dataset.tradingDays > 1;
  const priceOnly = series.filter((s) => s.returnType === "price_return");
  const stored = series.filter((s) => s.isStored);
  const badge = (label: string, tone: string) => <span className={`${BADGE} ${tone}`}>{label}</span>;
  const facts: Array<{ label: string; value: string; hint?: string }> = [
    {
      label: "Período común",
      value: hasRange ? `${formatDateAR(dataset.effectiveStartDate!)} a ${formatDateAR(dataset.effectiveEndDate!)}` : isLoading ? "Bajando…" : "Sin datos",
      hint: hasRange ? `${formatNumberAR(dataset.tradingDays, 0)} ruedas con precio de todos` : undefined,
    },
    { label: "Quién lo limita", value: limiting ?? (hasRange ? "Ninguno" : "—"), hint: limiting ? "Es el que empieza más tarde" : undefined },
    {
      label: "Tasa sin riesgo",
      value: riskFree ? `${riskFree.label}: ${pct(riskFree.annualRate, 2)}` : isLoading ? "Bajando…" : "Sin dato",
      hint: riskFree
        ? `${riskFree.source === "STATIC_FALLBACK" ? "De respaldo, del" : "Del"} ${formatDateAR(riskFree.asOfDate)}. La misma para todo el período`
        : isLoading
          ? undefined
          : "Sin ella no hay Sharpe, Sortino ni Omega",
    },
  ];

  return (
    <section aria-label="Datos usados" className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)]">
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

/** Laboratorio cuantitativo: compara, optimiza y mide el riesgo de carteras en dólares. Solo lee la Cartera. */
export function ResearchView({ market, onOpenPortfolio }: { market: BridgeMarket; onOpenPortfolio: () => void }) {
  const [lab, setLab] = useState<LabState>(() => {
    const parsed = readInitialXray();
    if (!parsed || (!parsed.portfolio && Object.keys(parsed.settingsPatch).length === 0)) return session.lab;
    return {
      ...session.lab,
      ...(parsed.portfolio ? { portfolios: [parsed.portfolio], activeSlot: 0 } : {}),
      settings: { ...session.lab.settings, ...parsed.settingsPatch },
    };
  });
  const [tab, setTab] = useState<Tab>(() => (readInitialXray()?.openXray ? "radiografia" : session.tab));
  const [method, setMethod] = useState(session.method);
  const [optimizer, setOptimizer] = useState(session.optimizer);
  const [strategy, setStrategy] = useState(session.strategy);
  const [preferForeignUsd, setPreferForeignUsd] = useState(session.preferForeignUsd);
  const [fitCandidates, setFitCandidates] = useState(session.fitCandidates);
  const [fitWeightPct, setFitWeightPct] = useState(session.fitWeightPct);
  const [fitFunding, setFitFunding] = useState(session.fitFunding);
  const [notes, setNotes] = useState<string[]>([]);
  useEffect(() => {
    session = { lab, tab, method, optimizer, strategy, preferForeignUsd, fitCandidates, fitWeightPct, fitFunding };
  }, [lab, tab, method, optimizer, strategy, preferForeignUsd, fitCandidates, fitWeightPct, fitFunding]);

  const { valuations } = market;
  const bridge = usePortfolioBridge(market);
  const ids = useMemo(() => assetsOf(lab), [lab]);
  const labAssetIds = useMemo(() => new Set<string>(ids), [ids]);
  const history = useResearchHistory(ids);
  const { series: seriesById, failed: failedById, riskFree, isLoading, error } = history;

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
    const result = runBacktest(own, spec, { riskFreeAnnual: riskFree?.annualRate ?? null });
    return result && { label: labelOf(benchmarkId), result, returns: own.returns[0] };
  }, [dataset, benchmarkId, settings, riskFree]);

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
        const result = own && runBacktest(own, specOf(portfolio, settings), { riskFreeAnnual: riskFree?.annualRate ?? null, benchmarkReturns: benchmark?.returns ?? null });
        return { ...base, result, problem: result ? null : "Los activos no tienen ruedas en común en el período elegido." };
      }),
    [shown.portfolios, settings, dataset, benchmark, seriesById, riskFree]
  );
  const active = runs.find((r) => r.portfolio.slot === shown.activeSlot) ?? runs[0];
  const activeDataset = useMemo(() => {
    // Uno en 0% también es candidato para optimizar; si no tiene historia, queda afuera y lo dice su renglón.
    const candidates = active.portfolio.weights.filter((w) => w.pct > 0 || seriesById[w.id]).map((w) => w.id);
    const own = dataset && pickAssets(dataset, candidates);
    return own && own.dates.length > 2 ? own : null;
  }, [dataset, active.portfolio.weights, seriesById]);
  const yieldByAsset = useMemo(() => dollarYields(valuations), [valuations]);
  const usedSeries = useMemo(() => (dataset?.assetIds ?? []).map((id) => seriesById[id]), [dataset, seriesById]);

  const place = (origin: LabOrigin, name: string, weights: LabWeight[], keepActive: boolean) => {
    const slot = slotFor(lab.portfolios, origin);
    if (slot === null) return;
    const next: LabPortfolio = { slot, name, weights: toHundred(weights), rebalance: "quarterly", origin };
    setLab((prev) => ({ ...prev, portfolios: putPortfolio(prev.portfolios, next), activeSlot: keepActive ? prev.activeSlot : slot }));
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

  const failures = ids.flatMap((id) => (failedById[id] ? [failedById[id]] : []));
  const problems = runs.flatMap((r) => (r.problem && !(isLoading && r.portfolio.weights.length > 0) ? [`${r.portfolio.name || "Sin nombre"}: ${r.problem}`] : []));
  const benchmarkFailure = lab.settings.benchmark ? failedById[lab.settings.benchmark] : undefined;
  const tabProps: ResearchTabProps = { runs, active, benchmark, dataset, activeDataset, seriesById, riskFree, isLoading };

  return (
    <section aria-label="Investigación" className="space-y-3">
      <h2 className="sr-only">Investigación</h2>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-2 shadow-[var(--shadow-card)]">
        <p className="px-2 text-[0.8125rem] text-[var(--ink-secondary)]">Compará, optimizá y medí el riesgo de carteras en dólares.</p>
        <div className="flex flex-wrap items-center gap-3 px-2">
          {!(bridge.isEmpty && !bridge.isLoading) && (
            <label className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={preferForeignUsd}
                onChange={(e) => setPreferForeignUsd(e.target.checked)}
                className="h-3.5 w-3.5 cursor-pointer accent-[var(--brand-accent)]"
              />
              <span>CEDEARs y ADRs desde EE.UU.</span>
            </label>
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
                riskFree,
                dataset,
              });
            }}
            className={BUTTON}
          >
            <FileSpreadsheet aria-hidden className="h-4 w-4" />
            Exportar .xlsx
          </button>
          {bridge.isEmpty && !bridge.isLoading ? (
            <button type="button" onClick={onOpenPortfolio} className={BUTTON}>
              <Wallet aria-hidden className="h-4 w-4" />
              Cargar mi Cartera
            </button>
          ) : (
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
          )}
        </div>
        {(notes.length > 0 || bringSlot === null) && (
          <div role="status" className="basis-full px-2 pb-1">
            <Notices items={bringSlot === null ? ["Las tres carteras están ocupadas: quitá una para traer la tuya.", ...notes] : notes} />
          </div>
        )}
      </div>

      <PortfolioEditor
        lab={lab}
        valuations={valuations}
        seriesById={seriesById}
        failedById={failedById}
        onSelect={(activeSlot) => setLab((prev) => ({ ...prev, activeSlot }))}
        onAddPortfolio={() =>
          setLab((prev) => {
            const slot = freeSlot(prev.portfolios);
            if (slot === null) return prev;
            const next: LabPortfolio = { slot, name: `Cartera ${slot + 1}`, weights: [], rebalance: "quarterly", origin: "manual" };
            return { ...prev, portfolios: putPortfolio(prev.portfolios, next), activeSlot: slot };
          })
        }
        onRemovePortfolio={(slot) => {
          setNotes([]);
          setLab((prev) => {
            const portfolios = prev.portfolios.filter((p) => p.slot !== slot);
            return portfolios.length === 0 ? prev : { ...prev, portfolios, activeSlot: portfolios[0].slot };
          });
        }}
        onChange={(portfolio) => setLab((prev) => ({ ...prev, portfolios: putPortfolio(prev.portfolios, portfolio) }))}
        onSettings={(patch) => setLab((prev) => ({ ...prev, settings: { ...prev.settings, ...patch } }))}
      />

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

      <Transparency dataset={dataset} series={usedSeries} riskFree={riskFree} isLoading={isLoading} />

      <div className="no-scrollbar overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-2 shadow-[var(--shadow-card)]">
        <div role="tablist" aria-label="Secciones de Investigación" onKeyDown={(e) => moveTab(e, TABS.map((t) => t.key), tab, setTab)} className="flex w-max gap-1">
          {TABS.map(({ key, label }) => (
            <button
              key={key}
              id={`inv-tab-${key}`}
              type="button"
              role="tab"
              aria-selected={tab === key}
              aria-controls="inv-panel"
              tabIndex={tab === key ? 0 : -1}
              onClick={() => setTab(key)}
              className={`min-h-9 cursor-pointer rounded-lg px-3 text-[0.8125rem] font-medium transition-colors ${
                tab === key ? "accent-solid" : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div id="inv-panel" role="tabpanel" aria-labelledby={`inv-tab-${tab}`}>
        {tab === "radiografia" ? (
          <ResearchXrayTab
            {...tabProps}
            method={method}
            settings={lab.settings}
            canImportPortfolio={!(bridge.isEmpty && !bridge.isLoading) && bringSlot !== null}
            onImportPortfolio={() => void bringPortfolio()}
            onLoadPreset={(name, weights) => {
              setNotes([]);
              setLab((prev) => {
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
          <ResearchBacktestTab {...tabProps} />
        ) : tab === "encaje" ? (
          <ResearchFitTab
            active={active}
            valuations={valuations}
            labAssetIds={labAssetIds}
            seriesById={seriesById}
            failedById={failedById}
            riskFree={riskFree}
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
              setTab("backtest");
            }}
            onAddToOptimizer={(candidateId) => {
              setLab((prev) => {
                const current = prev.portfolios.find((p) => p.slot === prev.activeSlot) ?? prev.portfolios[0];
                if (current.weights.some((w) => w.id === candidateId)) return prev;
                const own = new Set<string>(current.weights.map((w) => w.id));
                if (!roomFor(prev, current.slot)(candidateId, own)) return prev;
                const next: LabPortfolio = { ...current, weights: [...current.weights, { id: candidateId, pct: 0 }], origin: "manual" };
                return { ...prev, portfolios: putPortfolio(prev.portfolios, next) };
              });
              setTab("optimizacion");
            }}
          />
        ) : tab === "regimenes" ? (
          <ResearchRegimesTab {...tabProps} />
        ) : tab === "estrategias" ? (
          <ResearchStrategyTab
            {...tabProps}
            settings={lab.settings}
            config={strategy}
            onConfig={(patch) => setStrategy((prev) => ({ ...prev, ...patch }))}
            optimizer={optimizer}
            covarianceMethod={method}
            onOpenOptimizer={() => setTab("optimizacion")}
          />
        ) : tab === "optimizacion" ? (
          <ResearchOptimizerTab
            {...tabProps}
            method={method}
            onMethod={setMethod}
            settings={optimizer}
            onSettings={setOptimizer}
            yieldByAsset={yieldByAsset}
            canTest={slotFor(lab.portfolios, "optimizer") !== null}
            onTest={(name, weights) => {
              place("optimizer", name, weights, true);
              setTab("backtest");
            }}
            onWalkForward={(optimizerKind) => {
              setStrategy((prev) => ({ ...prev, kind: "walk_forward", optimizerKind }));
              setTab("estrategias");
            }}
          />
        ) : (
          <ResearchRiskTab {...tabProps} settings={lab.settings} method={method} onMethod={setMethod} />
        )}
      </div>
    </section>
  );
}
