"use client";

import { useMemo, type ReactNode } from "react";
import { Search } from "lucide-react";
import {
  equityBreadth,
  filterEquityRows,
  sortEquityRows,
  type EquityBreadth,
  type EquityGroup,
  type EquitySort,
  type EquitySortKey,
} from "@/engine/equity/equityRows";
import { fxGapPct } from "@/engine/equity/impliedFx";
import { NORMAL_SESSIONS, THIN_NORMAL_USD, THIN_TRADED_SESSIONS } from "@/engine/equity/liquidity";
import { EQUITY_CURRENCIES, EQUITY_PERIODS, type EquityCurrency } from "@/engine/equity/periodReturns";
import { medianOf } from "@/engine/macro/trimmedInflation";
import { indexPeriodAt, LEADING_INDEX_ID } from "@/lib/equity/catalog";
import { CEDEAR_RATIOS } from "@/lib/equity/cedears";
import type { EquityMarket } from "@/lib/equity/useEquityMarket";
import { formatAxisCompact, formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { NBSP } from "@/lib/macro/formatMacro";
import type { EquityList, EquityRow } from "@/types/equity";
import { Segmented } from "../macro/parts";
import { COMPACT_PERIODS, EquityTable, type CompactPeriod } from "./EquityTable";
import {
  CARD,
  clockAR,
  NoData,
  NoteList,
  Pending,
  plural,
  RetryNotice,
  Stat,
  StatStrip,
  TableSkeleton,
  type EquitySession,
} from "./equityParts";
import { RatioNotices } from "./RatioNotices";
import { InfoTip } from "../InfoTip";

/** Lo elegido en cada lista. Vive arriba para no perderse al pasar de una sección a otra. */
export interface PanelFilters {
  group: EquityGroup;
  sector: string | null;
  query: string;
  sort: EquitySort;
  period: CompactPeriod;
}

const BY_TURNOVER: EquitySort = { key: "turnover", desc: true };
export const INITIAL_FILTERS: Record<EquityList, PanelFilters> = {
  stocks: { group: "leaders", sector: null, query: "", sort: BY_TURNOVER, period: "M1" },
  cedears: { group: "all", sector: null, query: "", sort: BY_TURNOVER, period: "M1" },
};

interface ListText {
  caption: string;
  one: string;
  many: string;
  all: string;
  /** El artículo de "Mostrar los 418". */
  article: string;
  groups: ReadonlyArray<{ value: EquityGroup; label: string; scope: string }>;
}

const TEXT: Record<EquityList, ListText> = {
  stocks: {
    caption: "Acciones argentinas",
    one: "acción",
    many: "acciones",
    all: "Todas",
    article: "las",
    groups: [
      { value: "leaders", label: "Líder", scope: "Panel líder" },
      { value: "general", label: "General", scope: "Panel general" },
      { value: "all", label: "Todas", scope: "Todas" },
    ],
  },
  cedears: {
    caption: "CEDEARs",
    one: "CEDEAR",
    many: "CEDEARs",
    all: "Todos",
    article: "los",
    groups: [
      { value: "shares", label: "Acciones", scope: "De acciones" },
      { value: "etfs", label: "ETFs", scope: "De ETFs" },
      { value: "all", label: "Todos", scope: "Todos" },
    ],
  },
};

/** La de BYMA trae todos los programas. */
const ratioList = CEDEAR_RATIOS._metadata.sources[0];

const PERIOD_OPTIONS = COMPACT_PERIODS.map((id) => ({ value: id, label: EQUITY_PERIODS.find((p) => p.id === id)!.label }));
const fxText = (value: number | null) => (value === null ? null : formatMoney(value, "ARS", false, 2));

const FIELD =
  "min-h-9 w-full rounded-lg border bg-[var(--surface-subtle)] text-[0.8125rem] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]";

function Breadth({ breadth }: { breadth: EquityBreadth }) {
  const parts = [
    { n: breadth.up, label: breadth.up === 1 ? "sube" : "suben", color: "var(--signal-pos)" },
    { n: breadth.flat, label: breadth.flat === 1 ? "igual" : "iguales", color: "var(--ink-muted)" },
    { n: breadth.down, label: breadth.down === 1 ? "baja" : "bajan", color: "var(--signal-neg)" },
  ];
  return (
    <span className="block">
      <span className="flex flex-wrap items-baseline gap-x-3">
        {parts.map(({ n, label }) => (
          <span key={label} className="whitespace-nowrap">
            {n} <span className="text-xs font-normal text-[var(--ink-secondary)]">{label}</span>
          </span>
        ))}
      </span>
      <span aria-hidden className="my-1 flex h-1 gap-0.5 overflow-hidden rounded-full">
        {parts.map(({ n, label, color }) => n > 0 && <span key={label} style={{ flexGrow: n, backgroundColor: color }} />)}
      </span>
    </span>
  );
}

/** Un panel: los números de arriba, los filtros y la tabla. Es el mismo para acciones y para CEDEARs. */
export function EquityPanelSection({
  list,
  rows,
  market,
  session,
  currency,
  fx,
  bondCcl,
  filters,
  onChangeFilters,
  openSymbol,
  onOpen,
}: {
  list: EquityList;
  rows: readonly EquityRow[];
  market: EquityMarket;
  session: EquitySession;
  currency: EquityCurrency;
  fx: { mep: number | null; ccl: number | null };
  bondCcl: ReadonlyArray<{ ticker: string; ccl: number | null }>;
  filters: PanelFilters;
  onChangeFilters: (filters: PanelFilters) => void;
  openSymbol: string | null;
  onOpen: (symbol: string) => void;
}) {
  const text = TEXT[list];
  const { panel, panelStatus, historyStatus, refresh } = market;
  const patch = (next: Partial<PanelFilters>) => onChangeFilters({ ...filters, ...next });

  // Sin la composición del índice no se sabe quién es líder: queda una sola lista.
  const hasGroups = list === "cedears" || rows.some((r) => r.isLeader);
  const group = hasGroups ? filters.group : "all";
  const ofGroup = useMemo(() => filterEquityRows(rows, { group, query: "", sector: null }), [rows, group]);
  const sectors = useMemo(
    () => [...new Set(ofGroup.flatMap((r) => (r.sector ? [r.sector] : [])))].sort((a, b) => a.localeCompare(b, "es")),
    [ofGroup]
  );
  const sector = filters.sector !== null && sectors.includes(filters.sector) ? filters.sector : null;
  const scope = useMemo(() => filterEquityRows(ofGroup, { group: "all", query: "", sector }), [ofGroup, sector]);
  const shown = useMemo(
    () => sortEquityRows(filterEquityRows(scope, { group: "all", query: filters.query, sector: null }), filters.sort),
    [scope, filters.query, filters.sort]
  );
  const breadth = useMemo(() => equityBreadth(scope), [scope]);

  if (rows.length === 0 || (!panel && panelStatus === "loading")) {
    return panelStatus === "error" ? (
      <NoData text="No responden los precios ni la historia: no hay nada para mostrar. Se vuelve a intentar sola." onRetry={refresh} />
    ) : (
      <TableSkeleton label={`Cargando ${text.article} ${text.many}`} />
    );
  }

  const isHistoryPending = historyStatus === "loading" || historyStatus === "partial";
  if (panelStatus === "error" && !panel && historyStatus === "error") {
    return <NoData text="No responden los precios ni la historia: no hay nada para mostrar. Se vuelve a intentar sola." onRetry={refresh} />;
  }

  const currencyLabel = EQUITY_CURRENCIES.find((c) => c.value === currency)!;
  const groupScope = text.groups.find((g) => g.value === group)!.scope;
  const scopeText = `${hasGroups ? `${groupScope}, ` : ""}${sector ? `${sector.toLocaleLowerCase("es")}, ` : ""}${scope.length}`;
  const measured = breadth.up + breadth.down + breadth.flat;
  const breadthHint = [
    `${scopeText} en total`,
    breadth.medianDayPct === null ? null : `mediana ${formatPct(breadth.medianDayPct, 2, true)}`,
    breadth.unknown > 0 && measured > 0 ? `${breadth.unknown} sin dato` : null,
  ];

  // Un CEDEAR que casi no opera muestra un precio de hace días: no dice a cuánto está el dólar.
  const implied = rows.flatMap((r) => (r.implied && (list === "stocks" || !r.isThin) ? [r.implied.implied] : []));
  const papersCcl = implied.length > 0 ? medianOf(implied) : null;
  const papersGap = fxGapPct(papersCcl, fx.ccl);
  const bonds = bondCcl.flatMap((b) => (b.ccl === null ? [] : [`${b.ticker} ${formatNumberAR(b.ccl, 2)}`]));

  const onSort = (key: EquitySortKey) =>
    patch({ sort: { key, desc: filters.sort.key === key ? !filters.sort.desc : key !== "symbol" } });

  /** Con el buscador escrito y sin nada en este grupo: puede estar en el otro. */
  const elsewhere = shown.length === 0 && filters.query.trim() ? filterEquityRows(rows, { group: "all", query: filters.query, sector: null }).length : 0;

  const leading = list === "stocks" ? indexPeriodAt(LEADING_INDEX_ID, session.iso) : null;
  const notes: ReactNode[] = [
    <>
      Los retornos son de precio, {currencyLabel.note.charAt(0).toLowerCase() + currencyLabel.note.slice(1)}, y no suman los dividendos en
      efectivo: el retorno total está en la ficha de cada papel. El del día sale contra el cierre oficial de BYMA.
      {currency === "REAL" && " El CER sigue a la inflación con rezago."}
    </>,
    <>
      «Contra lo normal» compara lo operado con la mediana de las últimas {NORMAL_SESSIONS} ruedas. «Opera poco»: menos de US$
      {formatNumberAR(THIN_NORMAL_USD, 0)} en una rueda normal, o no operó en más de {NORMAL_SESSIONS - THIN_TRADED_SESSIONS} de las últimas{" "}
      {NORMAL_SESSIONS}.
    </>,
    ...(list === "stocks"
      ? [
          <>
            CCL implícito: precio local por las acciones que tiene un ADR, dividido por el precio en Nueva York. Los dos cierres no son
            simultáneos.
          </>,
          leading ? (
            <>
              Panel líder: integrantes del MSCI Merval desde el {formatDateAR(leading.from)}, según{" "}
              {leading.source.url ? (
                <a
                  href={leading.source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
                >
                  {leading.source.name}
                </a>
              ) : (
                leading.source.name
              )}
              .
            </>
          ) : (
            <>Sin la composición vigente del MSCI Merval no se separa el panel líder del general.</>
          ),
        ]
      : [
          <>
            CCL implícito: precio local por los CEDEARs que hacen una acción, dividido por el precio en Nueva York, y su diferencia
            contra el de los bonos. Los dos cierres no son simultáneos. Los ETFs no lo tienen porque la fuente no trae su precio en
            Nueva York. La mediana deja afuera a los que operan poco.
          </>,
          <>
            Ratios de la{" "}
            <a
              href={ratioList.url}
              target="_blank"
              rel="noopener noreferrer"
              className="underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
            >
              lista de BYMA
            </a>{" "}
            del {formatDateAR(ratioList.listISO)}.
          </>,
        ]),
  ];

  return (
    <>
      <StatStrip label={`Resumen: ${text.caption}`}>
        <Stat label="CCL de los bonos" value={fxText(fx.ccl)} hint={bonds.join(" · ") || undefined} />
        <Stat
          label="MEP de los bonos"
          value={fxText(fx.mep)}
          hint={fx.ccl !== null && fx.mep !== null ? `Canje ${formatPct(fxGapPct(fx.ccl, fx.mep), 2, true)}` : undefined}
        />
        <Stat
          label={list === "stocks" ? "CCL de los ADR, mediana" : `CCL de ${implied.length} CEDEARs, mediana`}
          value={fxText(papersCcl)}
          hint={papersGap === null ? undefined : `${formatPct(papersGap, 2, true)} contra el de los bonos`}
        />
        <Stat
          label={`Suben y bajan en la rueda, en ${currency === "REAL" ? "términos reales" : currency === "ARS" ? "pesos" : currency}`}
          value={measured > 0 ? <Breadth breadth={breadth} /> : isHistoryPending ? <Pending /> : null}
          hint={breadthHint.filter(Boolean).join(" · ")}
          className="max-sm:order-last max-sm:col-span-2 sm:max-lg:col-span-2"
        />
        <Stat
          label="Operado en la rueda"
          value={
            breadth.turnoverUsd !== null ? (
              formatAxisCompact(breadth.turnoverUsd, { prefix: `US$${NBSP}` })
            ) : isHistoryPending ? (
              <Pending />
            ) : null
          }
          hint={hasGroups ? groupScope : undefined}
        />
      </StatStrip>

      {panelStatus === "error" && (
        <RetryNotice
          text={
            panel
              ? `La última consulta falló: los precios son los de las ${clockAR(panel.updatedAt)}.`
              : "No responden los precios en vivo: lo que se ve sale de los cierres guardados."
          }
          onRetry={refresh}
        />
      )}
      {historyStatus === "error" && (
        <RetryNotice text="No responde la historia de precios: faltan los retornos y lo que opera cada papel en una rueda normal." onRetry={refresh} />
      )}

      {list === "cedears" && <RatioNotices sessionISO={session.iso} />}

      <section aria-label={text.caption} className={`${CARD} @container min-w-0`}>
        <div className="flex flex-wrap items-center gap-2 p-3 pb-1.5">
          {hasGroups && (
            <Segmented label="Grupo" options={text.groups} value={group} onChange={(next) => patch({ group: next })} />
          )}
          <label className="min-w-32 flex-1 @min-[40rem]:max-w-52">
            <span className="sr-only">Sector</span>
            <select
              id={`equity-sector-${list}`}
              value={sector ?? ""}
              onChange={(e) => patch({ sector: e.target.value || null })}
              className={`${FIELD} cursor-pointer px-2 ${sector ? "border-[var(--brand-accent)]" : "border-[var(--border-hairline)]"}`}
            >
              <option value="">Todos los sectores</option>
              {sectors.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="relative min-w-40 flex-1 @min-[40rem]:max-w-64">
            <span className="sr-only">Buscar por código o empresa</span>
            <Search aria-hidden className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <input
              id={`equity-buscar-${list}`}
              type="search"
              value={filters.query}
              onChange={(e) => patch({ query: e.target.value })}
              placeholder="Código o empresa"
              className={`${FIELD} border-[var(--border-hairline)] pl-8 pr-2.5`}
            />
          </label>
          <p aria-live="polite" className="ml-auto whitespace-nowrap text-xs text-[var(--ink-secondary)] @max-[40rem]:hidden">
            {shown.length === rows.length ? plural(rows.length, text.one, text.many) : `${shown.length} de ${plural(rows.length, text.one, text.many)}`}
          </p>
          <InfoTip label={text.caption}>
            <NoteList items={notes} />
          </InfoTip>
          <div className="flex w-full items-center justify-between gap-2 @min-[40rem]:hidden">
            <span aria-hidden className="text-xs text-[var(--ink-secondary)]">
              Retorno a la vista
            </span>
            <Segmented label="Retorno a la vista" options={PERIOD_OPTIONS} value={filters.period} onChange={(period) => patch({ period })} />
          </div>
        </div>
        {shown.length > 0 ? (
          <EquityTable
            caption={text.caption}
            rows={shown}
            sort={filters.sort}
            onSort={onSort}
            period={filters.period}
            history={historyStatus}
            session={session}
            updatedAt={panel?.updatedAt ?? null}
            openSymbol={openSymbol}
            onOpen={onOpen}
            allLabel={(count) => `Mostrar ${text.article} ${count}`}
          />
        ) : (
          <div className="px-4 py-8 text-center text-[0.8125rem] text-[var(--ink-secondary)]">
            <p>Nada coincide con el filtro.</p>
            <button
              type="button"
              onClick={() => patch(elsewhere > 0 ? { group: "all", sector: null } : { sector: null, query: "" })}
              className="mt-1.5 min-h-8 cursor-pointer font-medium text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-4"
            >
              {elsewhere > 0 ? `Buscar en ${text.all.toLocaleLowerCase("es")}: hay ${elsewhere}` : "Limpiar el filtro"}
            </button>
          </div>
        )}
      </section>

    </>
  );
}
