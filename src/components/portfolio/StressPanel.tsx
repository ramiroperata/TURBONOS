"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ExternalLink, Trash2 } from "lucide-react";
import { NumericInput } from "@/components/NumericInput";
import { MARKET_EPISODES, type MarketEpisode } from "@/data/portfolio/episodes";
import type { ShockContext } from "@/engine/bondShocks";
import {
  episodeImpact,
  nextIpcMonth,
  runCustomScenario,
  runPresetScenarios,
  type EpisodeHolding,
  type EpisodeImpact,
  type HoldingMove,
  type PortfolioEpisodesResponse,
  type StressBetas,
  type StressResult,
} from "@/engine/portfolio/stress";
import { formatAxisCompact, formatDateAR, formatMonthLabel, formatNumberAR, formatPct } from "@/lib/format";
import { formatDayMonth, NBSP } from "@/lib/macro/formatMacro";
import {
  MAX_SCENARIOS,
  NO_MOVES,
  parseScenarios,
  readRawScenarios,
  saveScenarios,
  SCENARIO_MOVE_LIMITS,
  SCENARIO_NAME_MAX,
  type CustomScenario,
  type ScenarioMoves,
} from "@/lib/portfolio/scenariosStorage";
import { fetchEpisodes } from "@/lib/portfolio/marketRequests";
import { subscribeStorage } from "@/lib/storage";
import type { Ccy, FeedKey, PortfolioBook } from "@/types/portfolio";
import type { BondValuation, LiveFxSnapshot, RemDefaults, ScenarioAssumptions } from "@/types/turbonos";
import { Card, DataTable, EmptyChart, MAIN_COLOR, SignedNumber, SourceIssue } from "./ui";
import { HowItWorks } from "@/components/macro/TrendBlock";

/** "-$1,2 M": en las tablas importa el orden de magnitud. */
export function signedMoney(value: number | null, currency: Ccy): string {
  if (value === null) return "sin dato";
  const text = formatAxisCompact(Math.abs(value), { prefix: currency === "USD" ? "US$" : "$" }).replaceAll(" ", NBSP);
  return /[1-9]/.test(text) ? `${value > 0 ? "+" : "-"}${text}` : text;
}

const signedPct = (value: number | null, decimals = 1) =>
  value === null ? <span className="whitespace-nowrap text-[var(--ink-secondary)]">sin dato</span> : <SignedNumber value={value} decimals={decimals} suffix="%" />;

const BUTTON =
  "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-50";
const LINK =
  "cursor-pointer underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]";
const IN_ARS = `En${NBSP}pesos`;
const IN_USD = `En${NBSP}US$`;
const WIDE_ONLY = "hidden whitespace-nowrap @2xl:table-cell";

// ---------------------------------------------------------------------------
// Resultado por activo
// ---------------------------------------------------------------------------

function ruleText(m: HoldingMove, fxMoved: boolean): string {
  const beta = m.beta === null ? "" : formatNumberAR(m.beta, 2);
  const assumed = m.assumedBeta ? " (sin historia para medirla)" : "";
  switch (m.rule) {
    case "bono":
      return "revaluado flujo por flujo";
    case "dolar":
      return "1 a 1 con el dólar";
    case "pesos":
      return fxMoved ? "quieto en pesos" : "no cambia";
    case "supuesto-pesos":
      return "se toma quieto en pesos: no se sabe qué tiene adentro";
    case "sin-cambio":
      return "no cambia en este escenario";
    case "beta-dolar":
      return `beta ${beta} contra el dólar${assumed}`;
    case "beta-soberanos":
      return `beta ${beta} contra los soberanos${assumed}`;
    case "beta-acciones":
      return `beta ${beta} contra la canasta argentina${assumed}`;
    case "beta-spx":
      return `beta ${beta} contra el S&P 500${assumed}`;
    case "sin-dato":
      return "sin precio para calcularlo";
  }
}

interface BreakdownRow {
  key: string;
  symbol: string;
  detail: string | null;
  arsPct: number | null;
  usdPct: number | null;
  /** Barra: resultado en pesos. */
  pnlArs: number;
}

/** De la que más mueve el resultado a la que menos; las que no se pudieron medir, al final. */
function BreakdownTable({ caption, rows }: { caption: string; rows: readonly BreakdownRow[] }) {
  const scale = Math.max(0, ...rows.map((r) => Math.abs(r.pnlArs)));
  const size = (r: BreakdownRow) => (r.arsPct === null ? -1 : Math.abs(r.pnlArs));
  return (
    <DataTable
      caption={caption}
      rows={[...rows].sort((a, b) => size(b) - size(a))}
      rowKey={(r) => r.key}
      minHeight="min-h-72"
      columns={[
        {
          key: "activo",
          header: "Activo",
          align: "left",
          cell: (r) => (
            <>
              <span className="break-words">{r.symbol}</span>
              {r.detail && <span className="block text-xs text-[var(--ink-secondary)]">{r.detail}</span>}
            </>
          ),
        },
        { key: "pct", header: IN_ARS, cell: (r) => signedPct(r.arsPct) },
        { key: "usd", header: IN_USD, cell: (r) => signedPct(r.usdPct) },
        {
          key: "plata",
          header: "Resultado",
          className: "w-24 whitespace-nowrap",
          cell: (r) => (
            <>
              {r.arsPct === null ? "—" : signedMoney(r.pnlArs, "ARS")}
              <span aria-hidden className="mt-1 flex h-1 justify-end">
                <span
                  className="rounded-[2px]"
                  style={{
                    width: `${scale > 0 ? (Math.abs(r.pnlArs) / scale) * 100 : 0}%`,
                    backgroundColor: `var(${r.pnlArs >= 0 ? "--signal-pos" : "--signal-neg"})`,
                  }}
                />
              </span>
            </>
          ),
        },
      ]}
    />
  );
}

/** Cada tenencia con la regla que la movió. */
export function AssetBreakdown({ caption, result, fxPct }: { caption: string; result: StressResult; fxPct: number }) {
  const rows = result.moves.map((m) => ({
    key: m.key,
    symbol: m.symbol,
    detail: ruleText(m, fxPct !== 0),
    arsPct: m.move === null ? null : m.move * 100,
    usdPct: m.move === null ? null : ((1 + m.move) / (1 + fxPct / 100) - 1) * 100,
    pnlArs: m.pnlArs,
  }));
  return <BreakdownTable caption={caption} rows={rows} />;
}

const Unmeasured = ({ result }: { result: StressResult }) =>
  result.unmeasured.length === 0 ? null : (
    <p className="mt-2 text-[0.8125rem] text-[var(--ink-secondary)]">
      {result.coveragePct < 99.5 && `Sobre el ${formatPct(result.coveragePct, 0)} de la cartera. `}Sin precio para calcularlo: {result.unmeasured.join(", ")}.
    </p>
  );

/** Nombre de la fila que, al tocarlo, muestra su detalle al lado. */
function PickButton({ label, hint, selected, onPick }: { label: string; hint?: string; selected: boolean; onPick: () => void }) {
  return (
    <button type="button" aria-pressed={selected} onClick={onPick} className="group flex w-full cursor-pointer items-start gap-2 text-left">
      <span
        aria-hidden
        className="mt-1 h-3 w-0.5 shrink-0 rounded-full"
        style={{ backgroundColor: selected ? "var(--brand-accent)" : "transparent" }}
      />
      <span className="min-w-0">
        <span className={`${selected ? "font-semibold" : ""} underline-offset-4 group-hover:underline`}>{label}</span>
        {hint && <span className="block text-xs text-[var(--ink-secondary)]">{hint}</span>}
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Pantalla
// ---------------------------------------------------------------------------

interface StressPanelProps {
  book: PortfolioBook;
  valuations: BondValuation[];
  liveFx: LiveFxSnapshot;
  rem?: RemDefaults;
  globalScenario?: ScenarioAssumptions;
  ctx: ShockContext | null;
  betas: StressBetas;
  onOpenImpact: () => void;
}

export function StressPanel(props: StressPanelProps) {
  return (
    <>
      <DeskScenarios {...props} />
      <CustomScenarios {...props} />
    </>
  );
}

function DeskScenarios({ book, valuations, liveFx, rem, globalScenario, betas, onOpenImpact }: StressPanelProps) {
  const scenarios = useMemo(
    () => runPresetScenarios({ book, valuations, liveFx, rem, globalScenario, betas }),
    [book, valuations, liveFx, rem, globalScenario, betas]
  );
  const [picked, setPicked] = useState<string | null>(null);
  const selected = scenarios.find((s) => s.id === picked) ?? scenarios[0];
  return (
    <Card
      id="pf-estres"
      title="Escenarios de la mesa"
      note={
        <>
          Un movimiento por vez, sobre la cartera entera.{" "}
          <button type="button" onClick={onOpenImpact} className={LINK}>
            Cada bono con tus movimientos, en Macro
          </button>
        </>
      }
    >
      <div className="grid gap-5 @4xl:grid-cols-12">
        <div className="min-w-0 @4xl:col-span-7">
          <DataTable
            caption="Resultado de la cartera en cada escenario"
            rows={scenarios}
            rowKey={(s) => s.id}
            columns={[
              {
                key: "escenario",
                header: "Escenario",
                align: "left",
                cell: (s) => <PickButton label={s.label} selected={s.id === selected.id} onPick={() => setPicked(s.id)} />,
              },
              { key: "pct", header: IN_ARS, cell: (s) => signedPct(s.result.pct) },
              { key: "usd", header: IN_USD, cell: (s) => signedPct(s.result.usdPct) },
              { key: "ars", header: "$", className: WIDE_ONLY, cell: (s) => signedMoney(s.result.pnlArs, "ARS") },
              { key: "usdm", header: "US$", className: WIDE_ONLY, cell: (s) => signedMoney(s.result.pnlUsd, "USD") },
              { key: "peor", header: "El que más se mueve", className: "hidden @5xl:table-cell", cell: (s) => biggestMove(s.result) },
            ]}
          />
          <Unmeasured result={selected.result} />
          <HowItWorks>
            <p>Los bonos se revalúan flujo por flujo. CEDEARs y dólares acompañan 1 a 1 al tipo de cambio.</p>
            <p>
              Las acciones argentinas se mueven con el riesgo país según su beta contra AL30, GD30, AL35 y GD35, y con el dólar según la beta de la
              canasta contra el MEP. Con inflación o tasa en pesos quedan quietas, igual que los CEDEARs: no hay una relación que se pueda medir.
            </p>
          </HowItWorks>
        </div>
        <div className="flex min-w-0 flex-col @4xl:col-span-5">
          <h4 className="text-[0.8125rem] font-medium text-[var(--ink-primary)]">{selected.label}, activo por activo</h4>
          <p className="mb-2 text-xs leading-snug text-[var(--ink-secondary)]">
            {selected.description}
          </p>
          <AssetBreakdown caption={`${selected.label}: resultado de cada tenencia`} result={selected.result} fxPct={selected.fxPct} />
        </div>
      </div>
    </Card>
  );
}

function biggestMove(result: StressResult): string {
  const top = result.moves.reduce<HoldingMove | null>((best, m) => (Math.abs(m.pnlArs) > Math.abs(best?.pnlArs ?? 0) ? m : best), null);
  return top && top.move !== null ? `${top.symbol} ${formatPct(top.move * 100, 1, true)}` : "—";
}

// ---------------------------------------------------------------------------
// Escenarios del usuario
// ---------------------------------------------------------------------------

/** Puntos de partida con números redondos, para no empezar de cero. */
const EXAMPLES: ReadonlyArray<{ name: string; moves: ScenarioMoves }> = [
  { name: "Corrida", moves: { fxPct: 30, countryRiskBps: 600, arsRateBps: 2000, ipcPp: 3, ipcMonths: 3, argStocksPct: -35, spxPct: 0 } },
  { name: "Caída global", moves: { ...NO_MOVES, fxPct: 8, countryRiskBps: 200, argStocksPct: -15, spxPct: -10 } },
  { name: "Baja del riesgo país", moves: { ...NO_MOVES, fxPct: -5, countryRiskBps: -200, arsRateBps: -300, argStocksPct: 25 } },
];

const FIELDS: ReadonlyArray<{ key: Exclude<keyof ScenarioMoves, "ipcMonths">; label: string; suffix: string; hint: string }> = [
  { key: "fxPct", label: "Dólar", suffix: "%", hint: "Oficial, MEP y CCL" },
  { key: "countryRiskBps", label: "Riesgo país", suffix: "pb", hint: "TIR de bonos en US$" },
  { key: "arsRateBps", label: "Tasa en pesos", suffix: "pb", hint: "TEA, todos los plazos" },
  { key: "ipcPp", label: "Inflación", suffix: "pp", hint: "De más por mes" },
  { key: "argStocksPct", label: "Acciones argentinas", suffix: "%", hint: "En dólares" },
  { key: "spxPct", label: "S&P 500", suffix: "%", hint: "En dólares" },
];

const MONTH_OPTIONS = [1, 2, 3, 6, 12];

function describeMoves(m: ScenarioMoves): string {
  const signed = (value: number, decimals = 0) => `${value > 0 ? "+" : ""}${formatNumberAR(value, Number.isInteger(value) ? 0 : decimals)}`;
  const parts = [
    m.fxPct !== 0 && `dólar ${signed(m.fxPct, 1)}%`,
    m.countryRiskBps !== 0 && `riesgo país ${signed(m.countryRiskBps)}${NBSP}pb`,
    m.arsRateBps !== 0 && `tasa ${signed(m.arsRateBps)}${NBSP}pb`,
    m.ipcPp !== 0 && `inflación ${signed(m.ipcPp, 1)}${NBSP}pp × ${m.ipcMonths}`,
    m.argStocksPct !== 0 && `acciones ${signed(m.argStocksPct, 1)}%`,
    m.spxPct !== 0 && `S&P ${signed(m.spxPct, 1)}%`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "sin movimientos";
}

const getServerNull = () => null;
const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `esc-${Date.now()}`);

type Draft = Omit<CustomScenario, "id"> & { id: string | null };

function CustomScenarios({ book, valuations, ctx, betas, rem }: StressPanelProps) {
  const raw = useSyncExternalStore(subscribeStorage, readRawScenarios, getServerNull);
  const saved = useMemo(() => parseScenarios(raw), [raw]);
  // null: nadie tocó nada todavía. Se muestra el primero guardado o, si no hay, un ejemplo.
  const [picked, setDraft] = useState<Draft | null>(null);
  const draft: Draft = picked ?? saved[0] ?? { id: null, name: EXAMPLES[0].name, ...EXAMPLES[0].moves };
  const { fxPct, countryRiskBps, arsRateBps, ipcPp, ipcMonths, argStocksPct, spxPct } = draft;
  const result = useMemo(
    () => runCustomScenario(book, valuations, ctx, betas, { fxPct, countryRiskBps, arsRateBps, ipcPp, ipcMonths, argStocksPct, spxPct }),
    [book, valuations, ctx, betas, fxPct, countryRiskBps, arsRateBps, ipcPp, ipcMonths, argStocksPct, spxPct]
  );
  const savedResults = useMemo(
    () => saved.map((scenario) => ({ scenario, result: runCustomScenario(book, valuations, ctx, betas, scenario) })),
    [saved, book, valuations, ctx, betas]
  );
  const set = (key: keyof ScenarioMoves) => (value: number | undefined) => {
    if (value !== undefined && value !== draft[key]) setDraft({ ...draft, [key]: value });
  };
  const name = draft.name.trim();
  const isFull = draft.id === null && saved.length >= MAX_SCENARIOS;
  const save = () => {
    const scenario: CustomScenario = { ...draft, name, id: draft.id ?? newId() };
    saveScenarios(draft.id === null ? [...saved, scenario] : saved.map((s) => (s.id === scenario.id ? scenario : s)));
    setDraft(scenario);
  };
  const remove = (id: string) => {
    saveScenarios(saved.filter((s) => s.id !== id));
    if (draft.id === id) setDraft(null);
  };

  return (
    <Card id="pf-escenarios" title="Escenarios particulares de la cartera" note="Los que guardes quedan en este navegador.">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-[0.8125rem] text-[var(--ink-secondary)]">Empezar de</span>
        {EXAMPLES.map((e) => (
          <button key={e.name} type="button" onClick={() => setDraft({ id: null, name: e.name, ...e.moves })} className={BUTTON}>
            {e.name}
          </button>
        ))}
        <button type="button" onClick={() => setDraft({ id: null, name: "", ...NO_MOVES })} className={BUTTON}>
          Cero
        </button>
      </div>
      <div className="grid gap-5 @4xl:grid-cols-12">
        <div className="min-w-0 @4xl:col-span-7">
          <div className="grid grid-cols-2 gap-x-3 gap-y-3.5 @2xl:grid-cols-3">
            {FIELDS.map((f) => {
              const [min, max] = SCENARIO_MOVE_LIMITS[f.key];
              return (
                <div key={f.key} className="flex min-w-0 flex-col">
                  <label htmlFor={`pf-esc-${f.key}`} className="mb-1 text-[0.8125rem] font-medium text-[var(--ink-primary)]">
                    {f.label}
                  </label>
                  <div className="flex gap-1.5">
                    <div className="min-w-0 flex-1">
                      <NumericInput
                        id={`pf-esc-${f.key}`}
                        value={draft[f.key]}
                        onChange={set(f.key)}
                        suffix={f.suffix}
                        min={min}
                        max={max}
                        comma
                        className="h-9 px-2.5 text-sm"
                      />
                    </div>
                    {f.key === "ipcPp" && (
                      <select
                        aria-label="Cuántos meses da distinto"
                        value={draft.ipcMonths}
                        onChange={(e) => set("ipcMonths")(Number(e.target.value))}
                        className="h-9 cursor-pointer rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-1.5 text-[0.8125rem] text-[var(--ink-primary)]"
                      >
                        {[...new Set([...MONTH_OPTIONS, draft.ipcMonths])]
                          .sort((a, b) => a - b)
                          .map((n) => (
                            <option key={n} value={n}>
                              × {n} {n === 1 ? "mes" : "meses"}
                            </option>
                          ))}
                      </select>
                    )}
                  </div>
                  <p className="mt-1 text-xs leading-snug text-[var(--ink-secondary)]">
                    {f.hint}
                    {f.key === "ipcPp" && rem ? `, desde ${formatMonthLabel(nextIpcMonth(rem))}` : ""}
                  </p>
                </div>
              );
            })}
          </div>
          <div className="mt-4 flex flex-wrap items-end gap-2">
            <label className="min-w-40 flex-1 text-[0.8125rem] text-[var(--ink-secondary)]">
              Nombre
              <input
                type="text"
                value={draft.name}
                maxLength={SCENARIO_NAME_MAX}
                placeholder="Por ejemplo, PASO 2027"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className="mt-1 block h-9 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
              />
            </label>
            <button type="button" onClick={save} disabled={name === "" || isFull} className={`${BUTTON} border-[var(--border-strong)] font-medium text-[var(--ink-primary)]`}>
              {draft.id === null ? "Guardar" : "Guardar cambios"}
            </button>
            {draft.id !== null && (
              <button type="button" onClick={() => setDraft({ ...draft, id: null, name: `${name} (copia)`.slice(0, SCENARIO_NAME_MAX) })} className={BUTTON}>
                Duplicar
              </button>
            )}
          </div>
          {isFull && <p className="mt-1.5 text-xs text-[var(--ink-secondary)]">Ya hay {MAX_SCENARIOS} guardados: borrá uno para sumar otro.</p>}
          {savedResults.length > 0 && (
            <div className="mt-5">
              <h4 className="mb-1 text-[0.8125rem] font-medium text-[var(--ink-primary)]">Guardados</h4>
              <DataTable
                caption="Escenarios guardados y su resultado"
                rows={savedResults}
                rowKey={(r) => r.scenario.id}
                columns={[
                  {
                    key: "nombre",
                    header: "Escenario",
                    align: "left",
                    cell: ({ scenario }) => (
                      <PickButton
                        label={scenario.name}
                        hint={describeMoves(scenario)}
                        selected={scenario.id === draft.id}
                        onPick={() => setDraft(scenario)}
                      />
                    ),
                  },
                  { key: "ars", header: IN_ARS, cell: (r) => signedPct(r.result.pct) },
                  { key: "usd", header: IN_USD, cell: (r) => signedPct(r.result.usdPct) },
                  { key: "usdm", header: "US$", className: WIDE_ONLY, cell: (r) => signedMoney(r.result.pnlUsd, "USD") },
                  {
                    key: "borrar",
                    header: <span className="sr-only">Borrar</span>,
                    cell: ({ scenario }) => (
                      <button
                        type="button"
                        aria-label={`Borrar ${scenario.name}`}
                        onClick={() => remove(scenario.id)}
                        className="inline-flex min-h-8 min-w-8 cursor-pointer items-center justify-center rounded text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--signal-neg)]"
                      >
                        <Trash2 aria-hidden className="h-3.5 w-3.5" />
                      </button>
                    ),
                  },
                ]}
              />
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-col @4xl:col-span-5">
          <ResultLine ars={result.pct} usd={result.usdPct} pnlArs={result.pnlArs} pnlUsd={result.pnlUsd} />
          {ctx === null && <SourceIssue text="Faltan los supuestos macro: los bonos en pesos quedan sin dato." />}
          <AssetBreakdown caption="Resultado de cada tenencia en el escenario" result={result} fxPct={fxPct} />
          <Unmeasured result={result} />
          <HowItWorks>
            <p>CEDEARs: lo que sube el dólar por lo que mueve cada uno el S&P 500, según su beta.</p>
            <p>Acciones argentinas: igual, con su beta contra GGAL, YPFD, PAMP, BMA y TGSU2 en partes iguales, en dólares.</p>
            <p>Las betas salen de hasta tres años de ruedas. Los bonos se revalúan flujo por flujo.</p>
          </HowItWorks>
        </div>
      </div>
    </Card>
  );
}

const ResultLine = ({ ars, usd, pnlArs, pnlUsd }: { ars: number | null; usd: number | null; pnlArs: number; pnlUsd: number | null }) => (
  <dl className="mb-2 grid grid-cols-2 gap-3">
    {(
      [
        ["En pesos", ars, signedMoney(pnlArs, "ARS")],
        ["En dólares", usd, signedMoney(pnlUsd, "USD")],
      ] as const
    ).map(([label, pct, money]) => (
      <div key={label} className="min-w-0">
        <dt className="text-[0.8125rem] text-[var(--ink-secondary)]">{label}</dt>
        <dd className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-lg font-semibold tabular-nums">{signedPct(pct)}</span>
          <span className="font-mono text-[0.8125rem] tabular-nums text-[var(--ink-secondary)]">{pct === null ? "" : money}</span>
        </dd>
      </div>
    ))}
  </dl>
);

// ---------------------------------------------------------------------------
// Episodios pasados
// ---------------------------------------------------------------------------

type EpisodesState = { status: "loading" | "error"; data: null } | { status: "ready"; data: PortfolioEpisodesResponse };

const episodesCache = new Map<string, PortfolioEpisodesResponse>();

function useEpisodes(book: PortfolioBook): EpisodesState & { retry: () => void } {
  const keys = useMemo(() => [...new Set(book.holdings.flatMap((h) => h.feedKey ?? []))].sort().join(","), [book.holdings]);
  const [attempt, setAttempt] = useState(0);
  const request = `${attempt}|${keys}`;
  const [answer, setAnswer] = useState<{ request: string; data: PortfolioEpisodesResponse | null } | null>(null);
  useEffect(() => {
    if (keys === "") return;
    const cached = episodesCache.get(keys);
    if (cached) {
      let active = true;
      void Promise.resolve(cached).then((data) => {
        if (active) setAnswer({ request, data });
      });
      return () => {
        active = false;
      };
    }
    const controller = new AbortController();
    fetchEpisodes(keys.split(",") as FeedKey[], controller.signal)
      .then((data) => {
        episodesCache.set(keys, data);
        setAnswer({ request, data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setAnswer({ request, data: null });
      });
    return () => controller.abort();
  }, [keys, request]);
  const retry = () => {
    episodesCache.delete(keys);
    setAttempt((n) => n + 1);
  };
  // Una cartera de solo efectivo no necesita precios.
  if (keys === "") return { status: "ready", data: { updatedAt: "", episodes: {}, missing: [] }, retry };
  if (answer?.request !== request) return { status: "loading", data: null, retry };
  return answer.data ? { status: "ready", data: answer.data, retry } : { status: "error", data: null, retry };
}

const STATUS_TEXT: Record<EpisodeHolding["status"], string> = {
  ok: "con su precio real",
  "no-existia": "no cotizaba entonces",
  "sin-dato": "sin precio en esas ruedas",
  "sin-historia": "sin historia de precios",
};

const windowText = (e: MarketEpisode) =>
  e.prev.slice(0, 4) === e.to.slice(0, 4) ? `${formatDayMonth(e.prev)} al ${formatDateAR(e.to)}` : `${formatDateAR(e.prev)} al ${formatDateAR(e.to)}`;
const change = ([from, to]: readonly [number, number]) => formatPct((to / from - 1) * 100, 1, true);

/** Con menos de esto el resultado habla más de lo que falta que de la cartera. */
const LOW_COVERAGE = 60;

function Coverage({ pct }: { pct: number }) {
  return <span className={pct < LOW_COVERAGE ? "text-[var(--signal-warn)]" : undefined}>{formatPct(pct, 0)}</span>;
}

export function EpisodesPanel({ book }: { book: PortfolioBook }) {
  const { status, data, retry } = useEpisodes(book);
  const [picked, setPicked] = useState<string | null>(null);
  const rows = useMemo(
    () => (data ? MARKET_EPISODES.map((episode) => ({ episode, impact: episodeImpact(book, episode, data.episodes[episode.id] ?? {}) })) : []),
    [book, data]
  );
  const selected = rows.find((r) => r.episode.id === picked) ?? rows[0];
  return (
    <Card
      id="pf-episodios"
      title="Episodios pasados"
      note="La cartera de hoy con lo que hizo cada papel en esas fechas."
    >
      {!selected ? (
        status === "error" ? (
          <div className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-lg bg-[var(--surface-subtle)] px-6 text-center text-[0.8125rem] text-[var(--ink-secondary)]">
            <p>No llegaron los precios de esas fechas.</p>
            <button type="button" onClick={retry} className={BUTTON}>
              Probar de nuevo
            </button>
          </div>
        ) : (
          <EmptyChart text="Buscando los precios de esas fechas…" />
        )
      ) : (
        <div className="grid gap-5 @4xl:grid-cols-12">
          <div className="min-w-0 @4xl:col-span-7">
            <DataTable
              caption="Resultado de la cartera de hoy en cada episodio"
              rows={rows}
              rowKey={(r) => r.episode.id}
              columns={[
                {
                  key: "episodio",
                  header: "Episodio",
                  align: "left",
                  cell: ({ episode }) => (
                    <PickButton
                      label={episode.label}
                      hint={windowText(episode)}
                      selected={episode.id === selected.episode.id}
                      onPick={() => setPicked(episode.id)}
                    />
                  ),
                },
                { key: "ars", header: IN_ARS, cell: (r) => signedPct(r.impact.arsPct) },
                { key: "usd", header: IN_USD, cell: (r) => signedPct(r.impact.usdPct) },
                { key: "usdm", header: "US$", className: WIDE_ONLY, cell: (r) => (r.impact.usdPct === null ? "—" : signedMoney(r.impact.pnlUsd, "USD")) },
                { key: "ccl", header: "CCL", className: WIDE_ONLY, cell: (r) => change(r.episode.ccl) },
                { key: "cubre", header: "Cubre", cell: (r) => <Coverage pct={r.impact.coveragePct} /> },
              ]}
            />
            <HowItWorks>
              <p>De cierre a cierre, con los cupones de los bonos. Los dividendos en efectivo no entran: la historia de precios no los trae. En dólares, al CCL.</p>
              <p>
                Cubre: qué parte de la cartera de hoy tenía precio en esas fechas. El resto no entra en la cuenta. Los soberanos actuales salieron en
                septiembre de 2020.
              </p>
            </HowItWorks>
          </div>
          <EpisodeDetail episode={selected.episode} impact={selected.impact} />
        </div>
      )}
    </Card>
  );
}

function EpisodeDetail({ episode, impact }: { episode: MarketEpisode; impact: EpisodeImpact }) {
  const rows = impact.holdings.map((h) => ({
    key: h.key,
    symbol: h.symbol,
    detail: h.ars === null ? STATUS_TEXT[h.status] : null,
    arsPct: h.ars === null ? null : h.ars * 100,
    usdPct: h.usdCcl === null ? null : h.usdCcl * 100,
    pnlArs: h.ars === null ? 0 : h.ars * h.valueArs,
  }));
  return (
    <div className="flex min-w-0 flex-col @4xl:col-span-5">
      <h4 className="text-[0.8125rem] font-medium text-[var(--ink-primary)]">{episode.label}</h4>
      <p className="mb-2 text-xs leading-snug text-[var(--ink-secondary)]">
        {episode.description} MEP {change(episode.mep)}, CCL {change(episode.ccl)}.{" "}
        {episode.sources.map((s) => (
          <a key={s.url} href={s.url} target="_blank" rel="noreferrer" className={`${LINK} mr-2 inline-flex items-center gap-1`}>
            {s.label}
            <ExternalLink aria-hidden className="h-3 w-3" />
          </a>
        ))}
      </p>
      {impact.coveragePct < LOW_COVERAGE && (
        <div className="mb-2">
          <SourceIssue
            text={
              impact.arsPct === null
                ? "Nada de lo que tenés hoy cotizaba entonces."
                : `Solo el ${formatPct(impact.coveragePct, 0)} de la cartera tiene precio en esas fechas: el resultado no la representa entera.`
            }
          />
        </div>
      )}
      <BreakdownTable caption={`${episode.label}: resultado de cada tenencia`} rows={rows} />
    </div>
  );
}

/** Barra fina de una sola medida, dentro de una celda. */
export function CellBar({ share }: { share: number }) {
  return (
    <span aria-hidden className="mt-1 flex h-1 justify-end">
      <span className="rounded-[2px]" style={{ width: `${Math.min(100, Math.max(0, share))}%`, backgroundColor: MAIN_COLOR }} />
    </span>
  );
}

