"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, type ReactNode } from "react";
import { buildComparables, comparableSectors, sortComparables, type ComparableGroup, type ComparableRow, type ComparablesResponse } from "@/engine/equity/comparables";
import { useComparables } from "@/lib/equity/useCompany";
import type { EquityMarket } from "@/lib/equity/useEquityMarket";
import { formatDateAR, formatMonthLabel, formatMoney, formatPct } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import type { EquityRow } from "@/types/equity";
import { Segmented, SourceIssue } from "../macro/parts";
import { monthYear } from "./company/companyFormat";
import { SourceLink } from "./company/companyParts";
import { comparableRowId, ComparablesTable, DollarTag } from "./ComparablesTable";
import { COMPARABLE_TABLES, keepAmounts, sortForView, type ComparablesPrefs, type ComparableTableSpec } from "./comparablesSpec";
import { CARD, clockAR, Notes, Pending, RetryNotice, type EquitySession } from "./equityParts";

const CHART_BOX = "min-h-[45rem] md:min-h-[38.375rem]";
const ComparablesChart = dynamic(() => import("./ComparablesChart").then((m) => m.ComparablesChart), {
  ssr: false,
  loading: () => <div className={`${CARD} ${CHART_BOX}`} />,
});

const ALL = "";

/** De un solo valor, ese; de varios, el primero y el último. */
function spanText(values: readonly string[], text: (value: string) => string): string {
  const sorted = [...new Set(values)].sort();
  return sorted.length < 2 ? sorted.map(text).join("") : `${text(sorted[0])} a ${text(sorted.at(-1)!)}`;
}

/** De cuándo es cada cosa que entra en un múltiplo. El precio lo dice el encabezado; esto, el resto. */
export function ComparablesDates({ ccl, isFxPending, sessionISO }: { ccl: number | null; isFxPending: boolean; sessionISO: string }) {
  const { data, status } = useComparables();
  const waiting = status === "loading" ? <Pending /> : "sin dato";
  const items: Array<{ label: string; value: ReactNode }> = [
    { label: `CCL al ${formatDayMonth(sessionISO)}`, value: ccl !== null ? formatMoney(ccl, "ARS") : isFxPending ? <Pending /> : "sin dato" },
    { label: "Balances al", value: data ? spanText(data.companies.map((c) => c.accounts.latest!.closeISO), formatDateAR) : waiting },
    { label: "IPC, pesos de", value: data ? spanText(data.companies.map((c) => c.accounts.ipcMonth), formatMonthLabel).toLowerCase() : waiting },
  ];
  return (
    <dl className="grid w-full grid-cols-3 gap-x-4 sm:w-auto sm:gap-x-6">
      {items.map(({ label, value }) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs leading-snug text-[var(--ink-secondary)]">{label}</dt>
          <dd className="font-mono text-[0.8125rem] leading-snug tabular-nums text-[var(--ink-primary)]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Con el alto de las tablas que vienen, notas incluidas, para que nada se corra al llegar. */
function Skeleton() {
  return (
    <div role="status" className="flex flex-col gap-3.5">
      <span className="sr-only">Cargando los balances y los precios</span>
      {["min-h-[115.25rem] md:min-h-[57.75rem]", "min-h-[39.625rem] md:min-h-[26.625rem]", "min-h-[27rem] md:min-h-[16rem]", CHART_BOX].map((height) => (
        <div key={height} className={`${CARD} ${height} p-4 motion-safe:animate-pulse`}>
          <div className="h-5 w-56 max-w-full rounded bg-[var(--surface-subtle)]" />
        </div>
      ))}
    </div>
  );
}

/** Las notas de las empresas que se ven en una tabla, con el mismo número que llevan en su fila. */
function CompanyNotes({ rows, numbers }: { rows: readonly ComparableRow[]; numbers: ReadonlyMap<string, number> }) {
  const noted = rows.flatMap(({ symbol, note }) => (note ? [{ symbol, note, number: numbers.get(symbol)! }] : [])).sort((a, b) => a.number - b.number);
  if (noted.length === 0) return null;
  return (
    <ol className={`gap-x-8 space-y-1 px-3 pt-2.5 text-xs leading-snug text-[var(--ink-secondary)] ${noted.length > 1 ? "@min-[62rem]:columns-2" : ""}`}>
      {noted.map(({ symbol, note, number }) => (
        <li key={symbol} className="flex break-inside-avoid gap-1.5">
          <span className="min-w-3 shrink-0 font-semibold tabular-nums text-[var(--ink-primary)]">{number}</span>
          <span>
            <span className="font-mono font-semibold text-[var(--ink-primary)]">{symbol}</span>. {keepAmounts(note.text)} <span className="text-[0.6875rem]">[{note.source}.]</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Los múltiplos, la rentabilidad y la deuda de cada empresa, una al lado de la otra. */
export function ComparablesSection({
  papers,
  market,
  ccl,
  isFxPending,
  session,
  prefs,
  onChangePrefs,
  openSymbol,
  comparedSymbol,
  onFound,
  onOpen,
}: {
  /** Las filas del panel: de ahí salen el precio, su fecha y si opera poco. */
  papers: readonly EquityRow[];
  market: EquityMarket;
  ccl: number | null;
  /** Todavía no contestaron los bonos de los que sale el CCL. */
  isFxPending: boolean;
  session: EquitySession;
  prefs: ComparablesPrefs;
  onChangePrefs: (prefs: ComparablesPrefs) => void;
  openSymbol: string | null;
  /** La empresa desde cuya ficha se vino a comparar: se la busca en la tabla. */
  comparedSymbol: string | null;
  onFound: () => void;
  onOpen: (symbol: string) => void;
}) {
  const { data, status, refresh } = useComparables();
  const bySymbol = useMemo(() => new Map(papers.map((p) => [p.symbol, p])), [papers]);
  const rows = useMemo(() => {
    const quotes = new Map(papers.map((p) => [p.symbol, { priceArs: p.last, priceISO: p.priceDate }]));
    return data ? buildComparables(data.companies, quotes, ccl) : [];
  }, [data, papers, ccl]);
  /** Un número por empresa, en el orden de las tablas: no cambia al ordenar ni al filtrar. */
  const noteNumbers = useMemo(() => {
    const noted = COMPARABLE_TABLES.flatMap(({ group }) => sortComparables(rows.filter((r) => r.group === group && r.note), { key: "symbol", desc: false }));
    return new Map(noted.map(({ symbol }, i) => [symbol, i + 1]));
  }, [rows]);

  // Las tablas aparecen de una vez, ya ordenadas: si primero llegaran los balances, las filas saltarían con los precios.
  const { panel, panelStatus, historyStatus } = market;
  const isWaitingPrices = !panel && (panelStatus === "loading" || historyStatus === "loading");
  const isReady = !!data && !isWaitingPrices && !isFxPending;
  useEffect(() => {
    if (!isReady || comparedSymbol === null) return;
    const row = document.getElementById(comparableRowId(comparedSymbol));
    row?.scrollIntoView({ block: "center" });
    row?.querySelector("button")?.focus({ preventScroll: true });
    onFound();
  }, [isReady, comparedSymbol, onFound]);

  if (!data && status === "error") return <RetryNotice text="No responden los balances: sin ellos no hay múltiplos para comparar." onRetry={refresh} />;
  if (!data || !isReady) return <Skeleton />;

  const patch = (next: Partial<ComparablesPrefs>) => onChangePrefs({ ...prefs, ...next });
  const { bankSystem, sources } = data;
  const hasPrices = rows.some((r) => r.structure.price !== null);
  // Cuánto más bajo que el CCL está el oficial al que las empresas pasan a pesos sus balances en dólares.
  const official = market.history?.today.official ?? null;
  const fxGap = official !== null && ccl !== null ? (1 - official / ccl) * 100 : null;
  const isHistoryDone = historyStatus === "ready" || historyStatus === "error";
  const undated = isHistoryDone ? rows.filter((r) => r.structure.price !== null && r.structure.priceISO === null).map((r) => r.symbol) : [];

  const card = (spec: ComparableTableSpec) => {
    const { group, title, views } = spec;
    const ofGroup = rows.filter((r) => r.group === group);
    const sectors = group === "no_financieras" ? comparableSectors(ofGroup) : [];
    const sector = sectors.some((s) => s.sector === prefs.sector) ? prefs.sector : null;
    const shown = sectors.length > 0 && sector !== null ? ofGroup.filter((r) => r.sector === sector) : ofGroup;
    const sort = prefs.sorts[group];
    const byGroup = <T,>(all: Record<ComparableGroup, T>, value: T) => ({ ...all, [group]: value });
    return (
      <section key={group} aria-labelledby={`fundamentales-${group}`} className={`${CARD} @container min-w-0 pb-2`}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 pb-1 pt-2.5 [&_button]:scroll-mt-[calc(var(--app-header-height,3rem)+1rem)]">
          <h3 id={`fundamentales-${group}`} className="text-[0.9375rem] font-semibold leading-snug text-[var(--ink-primary)]">
            {title}
          </h3>
          {sectors.length > 0 && (
            <div className="no-scrollbar max-w-full overflow-x-auto [&_button]:whitespace-nowrap @max-[40rem]:[&_button]:px-2 @max-[40rem]:[&_button]:text-xs">
              <Segmented
                label="Sector"
                options={[{ value: ALL, label: "Todas" }, ...sectors.map((s) => ({ value: s.sector, label: s.sector }))]}
                value={sector ?? ALL}
                onChange={(next) => patch({ sector: next || null })}
              />
            </div>
          )}
          <div className="@min-[40rem]:hidden">
            <Segmented label={`Columnas a la vista: ${title}`} options={views} value={prefs.views[group]} onChange={(view) => patch({ views: byGroup(prefs.views, view), sorts: byGroup(prefs.sorts, sortForView(spec, view, sort)) })} />
          </div>
        </div>
        <ComparablesTable
          spec={spec}
          rows={sortComparables(shown, sort)}
          papers={bySymbol}
          noteNumbers={noteNumbers}
          bankSystem={group === "bancos" ? bankSystem : null}
          ccl={ccl}
          sessionISO={session.iso}
          sort={sort}
          onSort={(key) => patch({ sorts: byGroup(prefs.sorts, { key, desc: sort.key === key ? !sort.desc : key !== "symbol" }) })}
          view={prefs.views[group]}
          openSymbol={openSymbol}
          onOpen={onOpen}
        />
        {group === "bancos" && <BankNote bankSystem={bankSystem} href={sources.bank} />}
        <CompanyNotes rows={shown} numbers={noteNumbers} />
      </section>
    );
  };

  return (
    <>
      {panelStatus === "error" && (
        <RetryNotice
          text={
            panel
              ? `La última consulta falló: los precios son los de las ${clockAR(panel.updatedAt)}.`
              : hasPrices
                ? "No responden los precios en vivo: los múltiplos usan el último cierre guardado."
                : "No responden los precios: faltan el valor de mercado y los múltiplos. El resto sale de los balances."
          }
          onRetry={market.refresh}
        />
      )}
      {historyStatus === "error" && hasPrices && (
        <RetryNotice text="No responde la historia de precios: no se puede marcar qué precios son viejos ni qué papeles operan poco." onRetry={market.refresh} />
      )}
      {ccl === null && (
        <div className="-mt-2.5">
          <SourceIssue text="Falta el CCL: no hay valores en dólares, ni múltiplos de las empresas que llevan sus cuentas en dólares." />
        </div>
      )}

      {COMPARABLE_TABLES.map(card)}

      <ComparablesChart rows={rows} pairId={prefs.pair} onChangePair={(pair) => patch({ pair })} onOpen={onOpen} />

      <Notes
        items={[
          "Ventas, EBITDA y resultados son de 12 meses. Los balances en pesos se llevan con el IPC al último mes publicado, y el precio es el de la última rueda. Un clic en la fila abre la ficha, con la cuenta de cada múltiplo.",
          <>
            <DollarTag /> Lleva sus cuentas en dólares: su ROE y sus ventas se miden en dólares, y en las demás en pesos sin la inflación. Si en una tabla hay de las dos, esas columnas no tienen mediana. Su precio se pasa a
            dólares al CCL y su balance está al oficial{fxGap !== null && fxGap >= 0.5 && ` (hoy, ${formatPct(fxGap, 0)} más bajo)`}: esa diferencia achica sus múltiplos frente a los de las demás.
          </>,
          "Valor empresa: valor de mercado más deuda, menos caja e inversiones corrientes, más la parte de otros accionistas en las controladas a valor de libros. La deuda de YPF y TGS incluye arrendamientos; la de las demás, no. No se usa en bancos ni en BYMA.",
          ...(undated.length > 0 && historyStatus !== "error" ? [`Sin confirmar de qué rueda es el precio: ${undated.join(", ")}.`] : []),
          `Balances: ${sources.filings}. IPC: ${sources.ipc}.`,
        ]}
      />
    </>
  );
}

/** La mora es de otra fuente, de otro mes y del banco solo: no es de la misma cuenta que las demás columnas. */
function BankNote({ bankSystem, href }: { bankSystem: ComparablesResponse["bankSystem"]; href: string }) {
  return (
    <p className="px-3 pt-2 text-xs leading-snug text-[var(--ink-secondary)]">
      Mora y previsiones: del banco solo, según el <SourceLink href={href}>BCRA</SourceLink>
      {bankSystem && `, a ${monthYear(bankSystem.month)}`}. El resto sale del balance de la sociedad que cotiza.
    </p>
  );
}
