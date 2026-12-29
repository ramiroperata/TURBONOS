"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { CartesianGrid, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import {
  CORPORATE_CREDIT_KEYS,
  NO_CORPORATE_FILTERS,
  corporateYield,
  filterCorporateRows,
  flagCorporateYields,
  sortCorporateRows,
  type CallStatus,
  type CorporateCreditKey,
  type CorporateFilters,
  type CorporateSort,
  type CorporateSortKey,
} from "@/engine/corporateScreen";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { Grid3x3 } from "lucide-react";
import { ebitdaGapReason } from "@/engine/issuerCredit";
import { buildCorporateHeatmapRows } from "@/engine/yieldHeatmap";
import { DOLLAR_NAME } from "@/engine/yieldDisplay";
import { formatDateAR, formatMoney, formatMonthLabel, formatNumberAR, formatPct, formatTimeAR } from "@/lib/format";
import { emptyPricesText, type PriceStatus } from "@/lib/priceStatus";
import type { BondValuation, CorporateBondRow, CorporatePurchase, UsdPriceBasis, UsdYieldConvention } from "@/types/turbonos";
import { PurchaseYieldCell } from "./CorporatePurchase";
import { preloadIssuerCreditCard } from "./credit/LazyIssuerCreditCard";
import { YieldToWorstCell } from "./YieldToWorst";
import { DataTableBox, PriceFlash } from "./dataTable";
import { InfoTip } from "./InfoTip";
import { SourceIssue } from "./macro/parts";
import { SEGMENT_ON } from "./segmented";
import { HEATMAP_SUBTITLE, YieldHeatmap } from "./YieldHeatmap";

const MIN_YIELDS = [4, 5, 6, 7, 8, 9, 10];
const CALL_LABEL: Record<CallStatus, string> = {
  NOT_CALLABLE: "El emisor no puede",
  CALLABLE: "El emisor puede",
  UNVERIFIED: "Sin verificar",
};

/** "issuer" es la deuda del emisor ON por ON; "company", la comparación entre empresas. */
export type CorporateView = TableView | "company";
type TableView = "price" | "purchase" | "issuer";
type ColumnKey = Exclude<CorporateSortKey, "ticker">;
type IssuerCreditsModule = typeof import("./credit/issuerCredits");

const TABS: ReadonlyArray<{ view: TableView; label: string }> = [
  { view: "price", label: "Precio y tasa" },
  { view: "purchase", label: "Compra" },
  { view: "issuer", label: "Deuda de la empresa" },
];
const DEBT_VIEWS: ReadonlyArray<{ view: CorporateView; label: string }> = [
  { view: "issuer", label: "Por ON" },
  { view: "company", label: "Por empresa" },
];

/** Columnas de cada vista, además de la ON (primera) y lo operado (última). */
const VIEW_COLUMNS: Record<TableView, readonly ColumnKey[]> = {
  price: ["yield", "maturity", "price", "technicalValue", "parity", "currentYield", "duration", "worst", "spread", "coupon"],
  purchase: ["yield", "maturity", "price", "worst", "buyMep", "buyCable", "duration", "coupon"],
  issuer: ["yield", ...CORPORATE_CREDIT_KEYS, "spread", "maturity"],
};

const COLUMNS: Record<Exclude<ColumnKey, CorporateCreditKey>, { label: string; help?: string }> = {
  maturity: { label: "Vence" },
  yield: { label: "TIR" },
  price: { label: "Precio" },
  technicalValue: { label: "V. técnico", help: "Capital que falta devolver más el interés corrido, cada 100 nominales" },
  parity: { label: "Paridad", help: "Precio sobre valor técnico: menos de 100% es bajo la par" },
  currentYield: { label: "Current yield", help: "Cupón de un año sobre el precio. No cuenta lo que se gana o se pierde de capital al vencimiento" },
  worst: { label: "Peor TIR", help: "La menor entre la TIR a vencimiento y la de cada rescate que el emisor puede ejercer" },
  buyMep: { label: "Compra MEP", help: "TIR y peor TIR comprando la especie D a la punta vendedora, con comisión" },
  buyCable: { label: "Compra cable", help: "TIR y peor TIR comprando la especie C a la punta vendedora, con comisión" },
  duration: { label: "Duration", help: "Duration modificada, en años" },
  spread: { label: "vs UST", help: "TIR menos la del Tesoro de EE.UU. del mismo plazo, en puntos básicos" },
  coupon: { label: "Cupón" },
  volume: { label: "Op. (M)", help: "Operado en la rueda, en millones de pesos" },
};

const isCreditKey = (key: ColumnKey): key is CorporateCreditKey => (CORPORATE_CREDIT_KEYS as readonly string[]).includes(key);

/** Columnas que se leen primero de menor a mayor. */
const ASCENDING_FIRST: ReadonlySet<CorporateSortKey> = new Set(["ticker", "maturity"]);

function FilterSelect({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string | number | null;
  options: ReadonlyArray<{ value: string | number; label: string }>;
  onChange: (value: string | null) => void;
}) {
  return (
    <label htmlFor={id} className="min-w-0 text-[0.625rem] text-[var(--ink-secondary)]">
      {label}
      <select
        id={id}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value || null)}
        className={`mt-1 block w-full cursor-pointer rounded-md border bg-[var(--surface-subtle)] px-2 py-1.5 text-xs text-[var(--ink-primary)] ${
          value === null ? "border-[var(--border-hairline)]" : "border-[var(--brand-accent)]"
        }`}
      >
        <option value="">Cualquiera</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Qué quiere decir la TIR en el dólar elegido: el canje no es riesgo de crédito. */
function DollarNote({ basis, canjePct }: { basis: UsdPriceBasis; canjePct: number | null }) {
  const canje = canjePct === null ? "" : ` (hoy, ${formatPct(canjePct, 1)})`;
  return (
    <p id="corporate-dollar-note">
      {basis === "mep" ? (
        <>
          <strong>TIR en MEP:</strong> lo que rinde pagar con dólares MEP y cobrar en una cuenta
          en Argentina. En cable la misma ON se ve con más TIR por el canje{canje}, no por más riesgo.
        </>
      ) : (
        <>
          <strong>TIR en cable:</strong> lo que rinde pagar con dólares cable y cobrar en el
          exterior. Un dólar cable vale más que uno MEP{canje}: por eso el precio es menor y la TIR más alta, sobre todo en las
          ONs cortas. Si vas a cobrar en Argentina, mirá la TIR en MEP.
        </>
      )}
    </p>
  );
}

/** Las ONs en un dólar: filtros, gráfico de TIR contra duration y tabla ordenable. */
export function CorporateBondsPanel({
  priceStatus,
  staleSince,
  rows,
  purchases,
  valuations,
  basis,
  convention,
  canjePct,
  view,
  onChangeView,
  onSelectBond,
  children,
}: {
  priceStatus: PriceStatus;
  /** Hora de los precios guardados, cuando Data912 no contesta. */
  staleSince?: string | null;
  rows: CorporateBondRow[];
  purchases?: Record<string, CorporatePurchase>;
  valuations?: Record<string, BondValuation>;
  basis: UsdPriceBasis;
  convention: UsdYieldConvention;
  canjePct: number | null;
  view: CorporateView;
  onChangeView: (view: CorporateView) => void;
  onSelectBond: (ticker: string) => void;
  /** La comparación entre empresas: se muestra en su vista, sin perder los filtros de la tabla. */
  children: ReactNode;
}) {
  const [filters, setFilters] = useState<CorporateFilters>(NO_CORPORATE_FILTERS);
  const [sort, setSort] = useState<CorporateSort>({ key: "volume", desc: true });
  const [showHeatmap, setShowHeatmap] = useState(false);
  // Los balances pesan: se bajan recién al abrir la vista del emisor.
  const [creditsModule, setCreditsModule] = useState<IssuerCreditsModule | null>(null);
  const [creditsFailed, setCreditsFailed] = useState(false);
  useEffect(() => {
    if (view !== "issuer" || creditsModule) return;
    let active = true;
    import("./credit/issuerCredits").then(
      (m) => active && setCreditsModule(m),
      () => active && setCreditsFailed(true)
    );
    return () => {
      active = false;
    };
  }, [view, creditsModule]);

  // La ficha del emisor se baja al ver la lista, no al tocar una ON.
  useEffect(() => {
    preloadIssuerCreditCard().catch(() => {});
  }, []);

  const changeView = (next: CorporateView) => {
    onChangeView(next);
    setCreditsFailed(false);
    if (next === "company") return;
    // Sin la columna a la vista no se entendería el orden.
    setSort((s) => (s.key === "ticker" || s.key === "volume" || VIEW_COLUMNS[next].includes(s.key) ? s : { key: "volume", desc: true }));
  };
  const patch = (next: Partial<CorporateFilters>) => setFilters((f) => ({ ...f, ...next }));

  const flags = useMemo(() => flagCorporateYields(rows), [rows]);
  const credits = useMemo(
    () => creditsModule && Object.fromEntries(creditsModule.ISSUER_CREDITS.map((c) => [c.issuer.name, c.latest])),
    [creditsModule]
  );
  const shown = useMemo(
    () => sortCorporateRows(filterCorporateRows(rows, filters, convention), sort, { purchases, valuations, credits: credits ?? undefined }),
    [rows, filters, convention, sort, purchases, valuations, credits]
  );
  const corporateHeatmapRows = useMemo(
    () => (valuations ? buildCorporateHeatmapRows(shown, valuations) : []),
    [shown, valuations]
  );
  const issuers = useMemo(() => [...new Set(rows.map((r) => r.item.issuer))].sort((a, b) => a.localeCompare(b, "es")), [rows]);
  const years = useMemo(() => [...new Set(rows.map((r) => Number(r.item.maturityDate.slice(0, 4))))].sort(), [rows]);

  const isFiltered = Object.values(filters).some((v) => v !== null);
  const hasPrices = rows.some((r) => r.price !== null);
  const unpriced = shown.filter((r) => r.price === null).length;
  const withYield = shown.flatMap((r) => {
    const y = corporateYield(r, convention);
    return y === null || r.modifiedDuration === null
      ? []
      : [
          {
            ticker: r.displayTicker,
            issuer: r.item.issuer,
            maturity: r.item.maturityDate,
            x: Number(r.modifiedDuration.toFixed(2)),
            y: Number(y.toFixed(2)),
            ust: r.spreadOverUstBps,
            baseTicker: r.item.ticker,
          },
        ];
  });
  // Una TIR negativa aplasta la escala: queda en la tabla y se avisa abajo del gráfico.
  const points = withYield.filter((d) => d.y > 0);
  const negative = withYield.length - points.length;
  const notes = [
    unpriced > 0 && hasPrices ? `${unpriced} sin precio en ${DOLLAR_NAME[basis]}` : null,
    negative > 0 ? `${negative} con TIR negativa` : null,
  ].filter((n) => n !== null);

  const header = (key: CorporateSortKey, label: string, help?: string, className = "px-1.5 py-2 text-right") => (
    <th
      key={key}
      data-corner={key === "ticker" || undefined}
      aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}
      className={className}
      title={help}
    >
      <button
        type="button"
        onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : !ASCENDING_FIRST.has(key) }))}
        className={`cursor-pointer uppercase tracking-wider hover:text-[var(--ink-primary)] ${key === "ticker" ? "text-left" : "text-right"} ${
          sort.key === key ? "text-[var(--ink-primary)]" : ""
        }`}
      >
        {label}
        {sort.key === key && (sort.desc ? " ↓" : " ↑")}
      </button>
    </th>
  );

  const creditCell = (row: CorporateBondRow, key: CorporateCreditKey): ReactNode => {
    if (!creditsModule) return <span className="text-[var(--ink-muted)]">{creditsFailed ? "sin dato" : "…"}</span>;
    const credit = creditsModule.findIssuerCredit(row.item.issuer);
    if (!credit) return <span className="font-sans text-[0.6875rem] text-[var(--ink-muted)]">sin dato</span>;
    const empty = credit.latest?.[key] == null;
    return (
      <span
        title={empty && key.toLowerCase().includes("ebitda") ? (ebitdaGapReason(credit) ?? undefined) : undefined}
        className={empty ? "font-sans text-[0.6875rem] text-[var(--ink-muted)]" : "text-[var(--ink-primary)]"}
      >
        {creditsModule.formatIndicator(credit, credit.latest, creditsModule.indicator(key))}
      </span>
    );
  };

  const cell = (r: CorporateBondRow, key: ColumnKey): ReactNode => {
    if (isCreditKey(key)) return creditCell(r, key);
    const valuation = valuations?.[r.item.ticker];
    switch (key) {
      case "maturity":
        return formatDateAR(r.item.maturityDate);
      case "yield": {
        const flag = flags[r.item.ticker];
        return (
          <span title={flag?.detail}>
            <span className={`font-bold ${flag ? "text-[var(--signal-warn)]" : "text-[var(--brand-accent)]"}`}>
              <PriceFlash price={r.price} series={`${r.displayTicker}-${convention}`}>
                {formatPct(corporateYield(r, convention), 2)}
              </PriceFlash>
            </span>
            {flag && <span className="block font-sans text-[0.625rem] text-[var(--signal-warn)]">{flag.label}</span>}
          </span>
        );
      }
      case "price":
        return (
          <span className="font-semibold text-[var(--ink-primary)]">
            {r.price !== null ? (
              <PriceFlash price={r.price} series={r.displayTicker}>
                {formatMoney(r.price, "USD")}
              </PriceFlash>
            ) : (
              <span className="font-sans text-[0.625rem] font-normal text-[var(--ink-muted)]">sin precio</span>
            )}
            {r.priceWarning && (
              <span title={r.priceWarning} aria-label={r.priceWarning} className="ml-1 text-[var(--signal-warn)]">
                ≈
              </span>
            )}
          </span>
        );
      case "technicalValue":
        return formatMoney(valuation?.technicalValue ?? null, "USD");
      case "parity":
        return formatPct(valuation?.parityPct ?? null, 2);
      case "currentYield":
        return formatPct(valuation?.currentYieldPct ?? null, 2);
      case "worst":
        return <YieldToWorstCell row={r} convention={convention} />;
      case "buyMep":
        return <PurchaseYieldCell side={purchases?.[r.item.ticker]?.mep} convention={convention} />;
      case "buyCable":
        return <PurchaseYieldCell side={purchases?.[r.item.ticker]?.cable} convention={convention} />;
      case "duration":
        return formatNumberAR(r.modifiedDuration, 2);
      case "spread":
        return r.spreadOverUstBps !== null ? `${r.spreadOverUstBps > 0 ? "+" : ""}${formatNumberAR(r.spreadOverUstBps, 0)} pb` : "—";
      case "coupon":
        return formatPct(r.item.couponTnaPct, 2);
      case "volume":
        return formatNumberAR(r.volumeArsM, 1);
    }
  };
  /** Las celdas de dos renglones se parten solas; el resto va en uno. */
  const wraps = (key: ColumnKey) => key === "worst" || key === "buyMep" || key === "buyCable";
  const column = (key: ColumnKey) => {
    if (!isCreditKey(key)) return COLUMNS[key];
    const info = creditsModule?.indicator(key);
    return { label: info?.short ?? "…", help: info?.help };
  };
  const closeOf = (issuer: string) => creditsModule?.findIssuerCredit(issuer)?.latest?.closeISO ?? null;

  const isDebt = view === "issuer" || view === "company";
  const tabs = (
    <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-[var(--border-hairline)] px-4 pt-2">
      <div id="corporate-table-view" className="flex max-w-full gap-1 overflow-x-auto" role="group" aria-label="Qué ver de las ONs">
        {TABS.map((tab) => {
          const active = tab.view === "issuer" ? isDebt : view === tab.view;
          return (
            <button
              key={tab.view}
              id={`corporate-view-${tab.view}`}
              type="button"
              aria-pressed={active}
              onClick={() => changeView(tab.view)}
              className={`cursor-pointer whitespace-nowrap border-b-2 px-2.5 py-2 text-xs font-semibold ${
                active
                  ? "border-[var(--brand-accent)] text-[var(--brand-accent)]"
                  : "border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      {isDebt && (
        <div
          className="mb-1.5 inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
          role="group"
          aria-label="Cómo ver la deuda"
        >
          {DEBT_VIEWS.map((option) => (
            <button
              key={option.view}
              id={`corporate-debt-${option.view}`}
              type="button"
              aria-pressed={view === option.view}
              onClick={() => changeView(option.view)}
              className={`cursor-pointer rounded-md px-2.5 py-1 text-[0.6875rem] font-semibold ${
                view === option.view ? SEGMENT_ON : "text-[var(--ink-secondary)]"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  if (view === "company")
    return (
      <>
        {tabs}
        {children}
      </>
    );

  return (
    <>
      {tabs}
      <div className="space-y-4 p-4">
        {staleSince && (
          <SourceIssue
            text={`Data912 no responde: hay ONs con precios guardados el ${formatDateAR(getTodayBuenosAiresISO(new Date(staleSince)))} a las ${formatTimeAR(staleSince).slice(0, 5)}.`}
          />
        )}
        <div id="corporate-filters" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" role="group" aria-label="Filtros de ONs">
          <FilterSelect
            id="corporate-filter-issuer"
            label="Emisor"
            value={filters.issuer}
            options={issuers.map((i) => ({ value: i, label: i }))}
            onChange={(issuer) => patch({ issuer })}
          />
          <FilterSelect
            id="corporate-filter-year"
            label="Vence hasta"
            value={filters.maxYear}
            options={years.map((y) => ({ value: y, label: `Fin de ${y}` }))}
            onChange={(v) => patch({ maxYear: v === null ? null : Number(v) })}
          />
          <FilterSelect
            id="corporate-filter-yield"
            label={`TIR mínima (${convention === "sa" ? "semestral" : "TEA"})`}
            value={filters.minYieldPct}
            options={MIN_YIELDS.map((y) => ({ value: y, label: `${y}% o más` }))}
            onChange={(v) => patch({ minYieldPct: v === null ? null : Number(v) })}
          />
          <FilterSelect
            id="corporate-filter-law"
            label="Ley"
            value={filters.law}
            options={[
              { value: "NY", label: "Nueva York" },
              { value: "ARG", label: "Argentina" },
            ]}
            onChange={(law) => patch({ law: law as CorporateFilters["law"] })}
          />
          <FilterSelect
            id="corporate-filter-call"
            label="Rescate anticipado"
            value={filters.call}
            options={(Object.keys(CALL_LABEL) as CallStatus[]).map((c) => ({ value: c, label: CALL_LABEL[c] }))}
            onChange={(call) => patch({ call: call as CallStatus | null })}
          />
        </div>

        {!isDebt && (
          <div className="h-[16.25rem]">
            {points.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 10, right: 16, left: -7, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                  <XAxis
                    type="number"
                    dataKey="x"
                    name="MD"
                    tick={{ fontSize: "0.625rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
                    tickFormatter={(v: number) => `${formatNumberAR(v, 1)}a`}
                  />
                  <YAxis
                    type="number"
                    dataKey="y"
                    name="TIR"
                    tick={{ fontSize: "0.625rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
                    tickFormatter={(v: number) => `${formatNumberAR(v, 1)}%`}
                  />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const d = payload[0].payload as (typeof points)[number];
                      return (
                        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 font-mono text-xs tabular-nums shadow-md">
                          <div className="font-bold text-[var(--ink-primary)]">
                            {d.ticker} · {d.issuer}
                          </div>
                          <div>Vence {formatDateAR(d.maturity)}</div>
                          <div>
                            MD {formatNumberAR(d.x, 2)}a · TIR {formatPct(d.y, 2)}
                          </div>
                          {d.ust !== null && (
                            <div className="text-[var(--ink-muted)]">
                              vs UST {d.ust > 0 ? "+" : ""}
                              {d.ust} pb
                            </div>
                          )}
                        </div>
                      );
                    }}
                  />
                  <Scatter
                    name="ONs"
                    data={points}
                    fill="var(--brand-accent)"
                    isAnimationActive={false}
                    cursor="pointer"
                    onClick={(_, index) => onSelectBond(points[index].baseTicker)}
                  />
                </ScatterChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-[var(--border-hairline)] text-xs text-[var(--ink-muted)]">
                {hasPrices ? "Ninguna ON con estos filtros tiene TIR para graficar." : emptyPricesText(priceStatus, `Sin cotizaciones en vivo de ONs en ${DOLLAR_NAME[basis]}.`)}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-[var(--ink-secondary)]">
          <div className="flex items-center gap-0.5">
            <p id="corporate-count" aria-live="polite">
              {isFiltered ? `${shown.length} de ${rows.length} ONs` : `${rows.length} ONs`}
              {!isDebt && notes.length > 0 && `. Fuera del gráfico: ${notes.join(" y ")}`}.
              {!isDebt && shown.some((r) => r.priceWarning) && " ≈: precio sin puntas razonables, es el último operado."}
            </p>
            {(!isDebt || view === "issuer") && (
              <InfoTip label="TIR y balances de las ONs">
                <div className="space-y-1.5">
                  {!isDebt && <DollarNote basis={basis} canjePct={canjePct} />}
                  {view === "issuer" && (
                    <p id="corporate-credit-note">
                      EBITDA de los últimos 12 meses. Los costos financieros pueden incluir diferencias de cambio, además de los intereses: la CNV no
                      los separa. Endeudamiento: pasivo total sobre patrimonio. Son datos de balance, no una calificación. Si falta el EBITDA, el
                      motivo está en la ficha de la ON.
                      {creditsModule &&
                        ` Fuente: ${creditsModule.CREDIT_METADATA.source}; dólares al A3500. Actualizado el ${formatDateAR(creditsModule.CREDIT_METADATA.updatedISO)}.`}
                    </p>
                  )}
                  {Object.keys(flags).length > 0 && (
                    <p>
                      Las TIR marcadas se salen de lo común: negativas, por debajo del Treasury o más de 400 pb por encima de la mediana de las
                      ONs. Puede ser riesgo del emisor, un vencimiento muy cercano o un precio viejo.
                    </p>
                  )}
                </div>
              </InfoTip>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {view === "price" && valuations && corporateHeatmapRows.length > 0 && (
              <button
                type="button"
                id="corporate-heatmap-toggle"
                aria-expanded={showHeatmap}
                onClick={() => setShowHeatmap((v) => !v)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 font-semibold transition-colors ${
                  showHeatmap
                    ? `border-transparent ${SEGMENT_ON}`
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <Grid3x3 aria-hidden className="h-3 w-3" />
                Mapa de calor ({corporateHeatmapRows.length} ONs)
              </button>
            )}
            {isFiltered && (
              <button
                type="button"
                id="corporate-clear-filters"
                onClick={() => setFilters(NO_CORPORATE_FILTERS)}
                className="cursor-pointer rounded-md border border-[var(--border-hairline)] px-2 py-1 font-semibold text-[var(--brand-accent)] hover:bg-[var(--surface-hover)]"
              >
                Limpiar filtros
              </button>
            )}
          </div>
        </div>

        {view === "price" && showHeatmap && corporateHeatmapRows.length > 0 && (
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4">
            <div className="mb-3">
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                Mapa de calor · ONs en {DOLLAR_NAME[basis]} (TIR TEA)
              </h3>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">{HEATMAP_SUBTITLE}</p>
            </div>
            <YieldHeatmap
              family="CORPORATES"
              rows={corporateHeatmapRows}
              usdPriceBasis={basis}
              yieldLabel={`TIR ${basis.toUpperCase()}`}
              onSelectBond={onSelectBond}
            />
          </div>
        )}

        {shown.length > 0 && (
          <DataTableBox>
            <table id="corporate-table" className="w-full min-w-[58rem] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold text-[var(--ink-muted)]">
                  {header("ticker", "ON", undefined, "left-0 py-2 pl-2 pr-2")}
                  {VIEW_COLUMNS[view].map((key) => header(key, column(key).label, column(key).help))}
                  {view === "issuer" ? (
                    <th className="px-1.5 py-2 text-right uppercase tracking-wider">Balance</th>
                  ) : (
                    <th className="px-1.5 py-2 text-center uppercase tracking-wider">Ley</th>
                  )}
                  {header("volume", COLUMNS.volume.label, COLUMNS.volume.help, "px-2 py-2 text-right")}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {shown.map((r) => {
                  const closeISO = closeOf(r.item.issuer);
                  return (
                    <tr key={r.item.ticker} onClick={() => onSelectBond(r.item.ticker)} className="group cursor-pointer hover:bg-[var(--surface-hover)]">
                      <td className="sticky left-0 z-10 max-w-[8.5rem] bg-[var(--surface-panel)] py-2 pl-2 pr-2 group-hover:bg-[var(--surface-hover)]">
                        <button
                          type="button"
                          aria-label={`Ver detalle de ${r.displayTicker}`}
                          className="cursor-pointer font-bold text-[var(--ink-primary)] hover:underline"
                        >
                          {r.displayTicker}
                        </button>
                        <div className="truncate font-sans text-[0.625rem] text-[var(--ink-secondary)]" title={`${r.item.issuer} · ${r.item.sector}`}>
                          {r.item.issuer}
                        </div>
                      </td>
                      {VIEW_COLUMNS[view].map((key) => (
                        <td key={key} className={`px-1.5 py-2 text-right text-[var(--ink-secondary)] ${wraps(key) ? "" : "whitespace-nowrap"}`}>
                          {cell(r, key)}
                        </td>
                      ))}
                      {view === "issuer" ? (
                        <td className="whitespace-nowrap px-1.5 py-2 text-right text-[var(--ink-secondary)]">
                          {closeISO ? formatMonthLabel(closeISO.slice(0, 7)) : "—"}
                        </td>
                      ) : (
                        <td className="whitespace-nowrap px-1.5 py-2 text-center text-[var(--ink-secondary)]">{r.item.law === "NY" ? "NY" : "AR"}</td>
                      )}
                      <td className="whitespace-nowrap px-2 py-2 text-right text-[var(--ink-muted)]">{cell(r, "volume")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableBox>
        )}
        {view === "issuer" && creditsFailed && (
          <p className="text-[0.6875rem] text-[var(--signal-warn)]">No se pudieron cargar los balances: probá de nuevo.</p>
        )}
      </div>
    </>
  );
}
