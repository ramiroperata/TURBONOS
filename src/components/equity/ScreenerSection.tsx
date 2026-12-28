"use client";

import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { equityReturnPanel } from "@/engine/equity/equityRows";
import {
  activeMetrics,
  buildScreenerRows,
  crossedMetrics,
  NO_FILTERS,
  screen,
  sortScreener,
  type MetricRange,
  type ScreenerDividends,
  type ScreenerFilters,
  type ScreenerMetric,
  type ScreenerRow,
} from "@/engine/equity/screener";
import { yearDividends } from "@/engine/equity/totalReturn";
import { perShareFactor } from "@/lib/equity/splits";
import { useScreener } from "@/lib/equity/useCompany";
import type { EquityMarket } from "@/lib/equity/useEquityMarket";
import type { EquityList, EquityRow } from "@/types/equity";
import type { FeedKey } from "@/types/portfolio";
import { InfoTip } from "../InfoTip";
import { CardNote, Segmented, SourceIssue } from "../macro/parts";
import { NumericInput } from "../NumericInput";
import { CARD, NoData, NoteList, plural, RetryNotice, TableSkeleton, type EquitySession } from "./equityParts";
import { BASE_BOUND, SCREENER_COLUMNS, SCREENER_VIEWS, type ScreenerColumn, type ScreenerPrefs } from "./screenerSpec";
import { ScreenerTable } from "./ScreenerTable";

const SELECT = "min-h-9 w-full cursor-pointer rounded-lg border bg-[var(--surface-subtle)] px-2 text-[0.8125rem] text-[var(--ink-primary)]";
const TEXT_LINK = "min-h-8 cursor-pointer text-[0.8125rem] font-medium text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-4";

const LISTS: ReadonlyArray<{ value: EquityList | "all"; label: string }> = [
  { value: "all", label: "Todas" },
  { value: "stocks", label: "Argentinas" },
  { value: "cedears", label: "CEDEARs" },
];
const BASES: ReadonlyArray<{ value: ScreenerFilters["base"]; label: string }> = [
  { value: "all", label: "Balance en pesos o dólares" },
  { value: "ARS", label: "Balance en pesos" },
  { value: "USD", label: "Balance en dólares" },
];

const NOTES = [
  "Resultados, flujos y ventas son de los últimos 12 meses. Los múltiplos son los mismos de la ficha: el precio es el de la última rueda y el balance, el último presentado. Un clic en la fila abre la ficha, con cada cuenta.",
  "En una acción argentina el precio es el de Buenos Aires; en un CEDEAR, el de la empresa en Nueva York. Lo operado es siempre lo de Buenos Aires.",
  "El ROE, el ROIC y las ventas son reales, sin la inflación, en las empresas con balance en pesos. En las que lo llevan en dólares se miden en dólares.",
  "«Sin dato» no es que no cumpla: falta alguno de los números pedidos, o no tiene sentido en esa empresa, como el P/E con pérdida o el EV/EBITDA de un banco. El motivo está al pasar el mouse por la raya.",
  "Los ETF no están: no tienen balances.",
];

/** Un filtro: el nombre de la medida, y desde y hasta dónde. */
function RangeField({ column, range, onChange }: { column: ScreenerColumn; range: MetricRange; onChange: (range: MetricRange) => void }) {
  const { label, unit, suffix, help } = column;
  const isActive = range.min !== undefined || range.max !== undefined;
  const field = (side: "min" | "max", placeholder: string, name: string) => (
    <NumericInput
      value={range[side]}
      onChange={(value) => onChange({ ...range, [side]: value })}
      placeholder={placeholder}
      ariaLabel={`${label}, ${name}`}
      suffix={range[side] === undefined ? undefined : suffix}
      allowEmpty
      comma
      thousands={unit !== undefined}
      className="min-h-9 w-full"
    />
  );
  return (
    <fieldset className="min-w-0" title={help}>
      <legend className={`mb-1 truncate text-xs ${isActive ? "font-semibold text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]"}`}>
        {label}
        {unit && `, ${unit}`}
      </legend>
      <div className="grid grid-cols-2 gap-1.5">
        {field("min", "desde", "mínimo")}
        {field("max", "hasta", "máximo")}
      </div>
    </fieldset>
  );
}

/** Acciones y CEDEARs en una sola lista, para quedarse con los que cumplen lo que se pide. */
export function ScreenerSection({
  stocks,
  cedears,
  stockRows,
  cedearRows,
  fx,
  isFxPending,
  session,
  prefs,
  onChangePrefs,
  openKey,
  onOpen,
}: {
  stocks: EquityMarket;
  cedears: EquityMarket;
  stockRows: readonly EquityRow[];
  cedearRows: readonly EquityRow[];
  fx: { mep: number | null; ccl: number | null };
  isFxPending: boolean;
  session: EquitySession;
  prefs: ScreenerPrefs;
  onChangePrefs: (prefs: ScreenerPrefs) => void;
  openKey: string | null;
  onOpen: (symbol: string) => void;
}) {
  const { data, status, refresh } = useScreener();
  /** En el celular los filtros arrancan cerrados: si no, tapan la lista. */
  const [isOpen, setIsOpen] = useState(false);
  const { filters, sort, view } = prefs;
  const { mep, ccl } = fx;

  const panel = useMemo(
    () => equityReturnPanel({ list: "stocks", panel: stocks.panel, history: stocks.history, fx: { mep, ccl }, sessionISO: session.iso, isOpen: session.isOpen, elapsed: session.elapsed }),
    [stocks.panel, stocks.history, mep, ccl, session]
  );
  const rows = useMemo(() => {
    if (!data) return [];
    const adjustments = stocks.history?.adjustments ?? [];
    const dividendsOf = (symbol: string, dividends: ScreenerDividends) => {
      const key: FeedKey = `stocks:${symbol}`;
      return panel && yearDividends(panel, dividends, (date) => perShareFactor(key, date, session.iso, adjustments), session.iso);
    };
    return buildScreenerRows({ papers: [...stockRows, ...cedearRows], data, quotes: stocks.panel?.quotes ?? {}, newYork: cedears.panel?.newYork ?? {}, ccl, sessionISO: session.iso, dividendsOf });
  }, [data, stocks.panel, stocks.history, panel, stockRows, cedearRows, cedears.panel, ccl, session.iso]);
  const sectors = useMemo(() => [...new Set(rows.flatMap((r) => r.paper.sector ?? []))].sort((a, b) => a.localeCompare(b, "es")), [rows]);
  const result = useMemo(() => screen(rows, filters), [rows, filters]);
  const shows = result.unknown.length > 0 ? prefs.shows : "cumplen";
  const shown = useMemo(() => sortScreener(shows === "cumplen" ? result.matches : result.unknown, sort), [result, shows, sort]);

  if (!data && status === "error") return <NoData text="No responden los balances: sin ellos no hay con qué filtrar." onRetry={refresh} />;
  const isWaiting = ({ panel: quotes, panelStatus, historyStatus }: EquityMarket) => !quotes && (panelStatus === "loading" || historyStatus === "loading");
  if (!data || isFxPending || isWaiting(stocks) || isWaiting(cedears)) return <TableSkeleton label="Cargando los balances y los precios" />;

  const patch = (next: Partial<ScreenerPrefs>) => onChangePrefs({ ...prefs, ...next });
  const patchFilters = (next: Partial<ScreenerFilters>) => patch({ filters: { ...filters, ...next } });
  const active = activeMetrics(filters);
  const crossed = crossedMetrics(filters);
  const count = active.length + (filters.sector ? 1 : 0) + (filters.base === "all" ? 0 : 1);
  const isFiltered = count > 0 || filters.list !== "all";

  const markets = [
    { market: stocks, name: "las acciones argentinas" },
    { market: cedears, name: "los CEDEARs" },
  ];
  const isLoading = ({ historyStatus }: EquityMarket) => historyStatus === "loading" || historyStatus === "partial";
  // La historia llega en partes: hasta que termina, a un papel le puede faltar lo que opera sin que sea un "sin dato".
  const isPending = ({ paper }: ScreenerRow, key: ScreenerMetric) =>
    (key === "normalUsd" || (key === "dividendYield" && paper.list === "stocks")) && isLoading(paper.list === "stocks" ? stocks : cedears);
  const isHistoryPending = markets.some(({ market }) => isLoading(market)) && active.some((key) => key === "normalUsd" || key === "dividendYield");
  const mixesBases = active.some((key) => BASE_BOUND.includes(key)) && new Set(shown.flatMap((r) => r.base ?? [])).size > 1;
  const withBalance = rows.filter((r) => r.base !== null).length;

  return (
    <>
      {markets.map(
        ({ market, name }) =>
          (market.panelStatus === "error" || market.historyStatus === "error") && (
            <RetryNotice
              key={name}
              text={
                market.panelStatus === "error" && !market.panel
                  ? `No responden los precios en vivo de ${name}: ${name === "los CEDEARs" ? "faltan sus múltiplos" : "se usa el último cierre guardado, si está"}.`
                  : market.panelStatus === "error"
                    ? `La última consulta de ${name} falló: los precios son los de la anterior.`
                    : `No responde la historia de ${name}: falta lo que operan${name === "los CEDEARs" ? "" : " y sus dividendos"}.`
              }
              onRetry={market.refresh}
            />
          )
      )}
      {ccl === null && <SourceIssue text="Falta el CCL: no hay tamaños en dólares de las acciones argentinas ni lo que opera cada papel." />}

      <section aria-label="Filtros" className={`${CARD} @container min-w-0 p-3`}>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Tipo de papel" options={LISTS} value={filters.list} onChange={(list) => patchFilters({ list })} />
          <label className="min-w-36 flex-1 @min-[40rem]:max-w-52">
            <span className="sr-only">Sector</span>
            <select
              id="buscador-sector"
              value={filters.sector ?? ""}
              onChange={(e) => patchFilters({ sector: e.target.value || null })}
              className={`${SELECT} ${filters.sector ? "border-[var(--brand-accent)]" : "border-[var(--border-hairline)]"}`}
            >
              <option value="">Todos los sectores</option>
              {sectors.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className={`min-w-36 flex-1 @min-[40rem]:max-w-60 ${isOpen ? "" : "@max-[40rem]:hidden"}`}>
            <span className="sr-only">Moneda del balance</span>
            <select
              id="buscador-moneda"
              value={filters.base}
              onChange={(e) => patchFilters({ base: e.target.value as ScreenerFilters["base"] })}
              className={`${SELECT} ${filters.base === "all" ? "border-[var(--border-hairline)]" : "border-[var(--brand-accent)]"}`}
            >
              {BASES.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            aria-expanded={isOpen}
            aria-controls="buscador-medidas"
            onClick={() => setIsOpen((v) => !v)}
            className="inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2.5 text-[0.8125rem] font-medium text-[var(--ink-primary)] @min-[40rem]:hidden"
          >
            Filtros{count > 0 && ` (${count})`}
            <ChevronDown aria-hidden className={`h-3.5 w-3.5 transition-transform ${isOpen ? "rotate-180" : ""}`} />
          </button>
          {isFiltered && (
            <button type="button" onClick={() => patch({ filters: NO_FILTERS, shows: "cumplen" })} className={`${TEXT_LINK} @min-[40rem]:ml-auto`}>
              Limpiar los filtros
            </button>
          )}
        </div>
        <div
          id="buscador-medidas"
          className={`mt-3 grid grid-cols-2 gap-x-3 gap-y-2.5 @min-[40rem]:grid-cols-3 @min-[56rem]:grid-cols-4 @min-[72rem]:grid-cols-6 ${isOpen ? "" : "@max-[40rem]:hidden"}`}
        >
          {SCREENER_COLUMNS.map((column) => (
            <RangeField key={column.key} column={column} range={filters.ranges[column.key] ?? {}} onChange={(range) => patchFilters({ ranges: { ...filters.ranges, [column.key]: range } })} />
          ))}
        </div>
      </section>

      <section aria-label="Resultados" className={`${CARD} @container min-w-0`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3 pb-1.5">
          <div className="flex min-w-0 items-center gap-0.5">
            <p aria-live="polite" className="text-[0.9375rem] font-semibold leading-snug text-[var(--ink-primary)]">
              {isFiltered ? `${result.matches.length} de ${plural(rows.length, "papel", "papeles")}` : plural(rows.length, "papel", "papeles")}
            </p>
            <InfoTip label="Buscador">
              <NoteList items={NOTES} />
            </InfoTip>
          </div>
          {!isFiltered && <p className="text-xs text-[var(--ink-secondary)]">{withBalance} con balance</p>}
          {result.unknown.length > 0 && (
            <Segmented
              label="Qué se muestra"
              options={[
                { value: "cumplen", label: `Cumplen ${result.matches.length}` },
                { value: "sin-dato", label: `Sin dato ${result.unknown.length}` },
              ]}
              value={shows}
              onChange={(next) => patch({ shows: next })}
            />
          )}
          <div className="no-scrollbar max-w-full overflow-x-auto @min-[40rem]:hidden [&_button]:whitespace-nowrap [&_button]:px-2 [&_button]:text-xs">
            <Segmented
              label="Columnas a la vista"
              options={SCREENER_VIEWS}
              value={view}
              onChange={(next) => patch({ view: next, sort: sort.key === "symbol" || SCREENER_COLUMNS.some((c) => c.key === sort.key && c.view === next) ? sort : { key: SCREENER_COLUMNS.find((c) => c.view === next)!.key, desc: true } })}
            />
          </div>
        </div>
        <div className="space-y-1 px-3 empty:hidden">
          {shows === "sin-dato" && <CardNote>Cumplen con lo que se sabe, pero les falta algún número de los que pediste. El motivo está en cada raya.</CardNote>}
          {isHistoryPending && <CardNote>Todavía está llegando la historia de precios: la cuenta puede cambiar.</CardNote>}
          {mixesBases && <CardNote>El ROE, el ROIC y las ventas son reales en los balances en pesos y en dólares en el resto: el mismo mínimo no pide lo mismo.</CardNote>}
        </div>
        {shown.length > 0 ? (
          <ScreenerTable
            key={shows}
            rows={shown}
            sort={sort}
            onSort={(key) => patch({ sort: { key, desc: sort.key === key ? !sort.desc : key !== "symbol" } })}
            view={view}
            isPending={isPending}
            openKey={openKey}
            onOpen={onOpen}
          />
        ) : (
          <div className="px-4 py-8 text-center text-[0.8125rem] text-[var(--ink-secondary)]">
            <p>
              {crossed.length > 0
                ? `El mínimo es más alto que el máximo en ${SCREENER_COLUMNS.filter((c) => crossed.includes(c.key)).map((c) => c.label).join(", ")}.`
                : result.unknown.length > 0
                  ? `Ninguno cumple con todos los datos. ${result.unknown.length === 1 ? "A uno le falta" : `A ${result.unknown.length} les falta`} alguno.`
                  : "Ningún papel cumple con todo lo que pediste."}
            </p>
          </div>
        )}
      </section>
    </>
  );
}
