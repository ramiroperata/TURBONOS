"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import {
  NO_CORPORATE_FILTERS,
  corporateYield,
  filterCorporateRows,
  flagCorporateYields,
  sortCorporateRows,
  type CallStatus,
  type CorporateFilters,
  type CorporateSort,
  type CorporateSortKey,
} from "@/engine/corporateScreen";
import { DOLLAR_NAME } from "@/engine/yieldDisplay";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import type { CorporateBondRow, CorporatePurchase, UsdPriceBasis, UsdYieldConvention } from "@/types/turbonos";
import { PurchaseYieldCell } from "./CorporatePurchase";
import { YieldToWorstCell } from "./YieldToWorst";

const MIN_YIELDS = [4, 5, 6, 7, 8, 9, 10];
const CALL_LABEL: Record<CallStatus, string> = {
  NOT_CALLABLE: "El emisor no puede",
  CALLABLE: "El emisor puede",
  UNVERIFIED: "Sin verificar",
};

const COLUMNS: Array<{ key: CorporateSortKey; label: string; help?: string }> = [
  { key: "maturity", label: "Vence" },
  { key: "yield", label: "TIR" },
  { key: "price", label: "Precio" },
  { key: "worst", label: "Peor TIR", help: "La menor entre la TIR a vencimiento y la de cada rescate que el emisor puede ejercer" },
  { key: "buyMep", label: "Compra MEP", help: "TIR y peor TIR comprando la especie D a la punta vendedora, con comisión" },
  { key: "buyCable", label: "Compra cable", help: "TIR y peor TIR comprando la especie C a la punta vendedora, con comisión" },
  { key: "duration", label: "MD", help: "Duration modificada, en años" },
  { key: "spread", label: "vs UST", help: "TIR menos la del Tesoro de EE.UU. del mismo plazo, en puntos básicos" },
  { key: "coupon", label: "Cupón" },
];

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
    <p id="corporate-dollar-note" className="text-xs leading-relaxed text-[var(--ink-secondary)]">
      {basis === "mep" ? (
        <>
          <strong className="text-[var(--ink-primary)]">TIR en MEP:</strong> lo que rinde pagar con dólares MEP y cobrar en una cuenta
          en Argentina. En cable la misma ON se ve con más TIR por el canje{canje}, no por más riesgo.
        </>
      ) : (
        <>
          <strong className="text-[var(--ink-primary)]">TIR en cable:</strong> lo que rinde pagar con dólares cable y cobrar en el
          exterior. Un dólar cable vale más que uno MEP{canje}: por eso el precio es menor y la TIR más alta, sobre todo en las
          ONs cortas. Si vas a cobrar en Argentina, mirá la TIR en MEP.
        </>
      )}
    </p>
  );
}

/** Las ONs en un dólar: filtros, gráfico de TIR contra duration y tabla ordenable. */
export function CorporateBondsPanel({
  rows,
  purchases,
  basis,
  convention,
  canjePct,
  onSelectBond,
}: {
  rows: CorporateBondRow[];
  purchases?: Record<string, CorporatePurchase>;
  basis: UsdPriceBasis;
  convention: UsdYieldConvention;
  canjePct: number | null;
  onSelectBond: (ticker: string) => void;
}) {
  const [filters, setFilters] = useState<CorporateFilters>(NO_CORPORATE_FILTERS);
  const [sort, setSort] = useState<CorporateSort>({ key: "volume", desc: true });
  const patch = (next: Partial<CorporateFilters>) => setFilters((f) => ({ ...f, ...next }));

  const flags = useMemo(() => flagCorporateYields(rows), [rows]);
  const shown = useMemo(
    () => sortCorporateRows(filterCorporateRows(rows, filters, convention), sort, purchases),
    [rows, filters, convention, sort, purchases]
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
      aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}
      className={className}
      title={help}
    >
      <button
        type="button"
        onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : !ASCENDING_FIRST.has(key) }))}
        className={`cursor-pointer whitespace-nowrap uppercase tracking-wider hover:text-[var(--ink-primary)] ${
          sort.key === key ? "text-[var(--ink-primary)]" : ""
        }`}
      >
        {label}
        {sort.key === key && (sort.desc ? " ↓" : " ↑")}
      </button>
    </th>
  );

  return (
    <div className="space-y-4 p-4">
      <DollarNote basis={basis} canjePct={canjePct} />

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
            {hasPrices ? "Ninguna ON con estos filtros tiene TIR para graficar." : `Sin cotizaciones en vivo de ONs en ${DOLLAR_NAME[basis]}.`}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-[var(--ink-secondary)]">
        <p id="corporate-count" aria-live="polite">
          {isFiltered ? `${shown.length} de ${rows.length} ONs` : `${rows.length} ONs`}
          {notes.length > 0 && `. Fuera del gráfico: ${notes.join(" y ")}`}.
          {shown.some((r) => r.priceWarning) && " ≈: precio sin puntas razonables, es el último operado."}
        </p>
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

      {shown.length > 0 && (
        <div className="overflow-x-auto">
          <table id="corporate-table" className="w-full min-w-[58rem] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold text-[var(--ink-muted)]">
                {header("ticker", "ON", undefined, "sticky left-0 z-10 bg-[var(--surface-subtle)] py-2 pl-2 pr-2")}
                {COLUMNS.map((c) => header(c.key, c.label, c.help))}
                <th className="px-1.5 py-2 text-center uppercase tracking-wider">Ley</th>
                {header("volume", "Op. (M)", "Operado en la rueda, en millones de pesos", "px-2 py-2 text-right")}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
              {shown.map((r) => {
                const flag = flags[r.item.ticker];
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
                    <td className="whitespace-nowrap px-1.5 py-2 text-right text-[var(--ink-secondary)]">{formatDateAR(r.item.maturityDate)}</td>
                    <td className="px-1.5 py-2 text-right" title={flag?.detail}>
                      <span className={`font-bold ${flag ? "text-[var(--signal-warn)]" : "text-[var(--brand-accent)]"}`}>
                        {formatPct(corporateYield(r, convention), 2)}
                      </span>
                      {flag && (
                        <span className="block whitespace-nowrap font-sans text-[0.625rem] text-[var(--signal-warn)]">{flag.label}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-1.5 py-2 text-right font-semibold text-[var(--ink-primary)]">
                      {r.price !== null ? (
                        formatMoney(r.price, "USD")
                      ) : (
                        <span className="font-sans text-[0.625rem] font-normal text-[var(--ink-muted)]">sin precio</span>
                      )}
                      {r.priceWarning && (
                        <span title={r.priceWarning} aria-label={r.priceWarning} className="ml-1 text-[var(--signal-warn)]">
                          ≈
                        </span>
                      )}
                    </td>
                    <td className="px-1.5 py-2 text-right">
                      <YieldToWorstCell row={r} convention={convention} />
                    </td>
                    <td className="px-1.5 py-2 text-right">
                      <PurchaseYieldCell side={purchases?.[r.item.ticker]?.mep} convention={convention} />
                    </td>
                    <td className="px-1.5 py-2 text-right">
                      <PurchaseYieldCell side={purchases?.[r.item.ticker]?.cable} convention={convention} />
                    </td>
                    <td className="px-1.5 py-2 text-right text-[var(--ink-secondary)]">{formatNumberAR(r.modifiedDuration, 2)}</td>
                    <td className="whitespace-nowrap px-1.5 py-2 text-right text-[var(--ink-secondary)]">
                      {r.spreadOverUstBps !== null ? `${r.spreadOverUstBps > 0 ? "+" : ""}${formatNumberAR(r.spreadOverUstBps, 0)} pb` : "—"}
                    </td>
                    <td className="px-1.5 py-2 text-right text-[var(--ink-secondary)]">{formatPct(r.item.couponTnaPct, 2)}</td>
                    <td className="whitespace-nowrap px-1.5 py-2 text-center text-[var(--ink-secondary)]">{r.item.law === "NY" ? "NY" : "AR"}</td>
                    <td className="px-2 py-2 text-right text-[var(--ink-muted)]">{formatNumberAR(r.volumeArsM, 1)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {Object.keys(flags).length > 0 && (
        <p className="text-[0.6875rem] leading-relaxed text-[var(--ink-muted)]">
          Las TIR marcadas se salen de lo común: negativas, por debajo del Treasury o más de 400 pb por encima de la mediana de las
          ONs. Puede ser riesgo del emisor, un vencimiento muy cercano o un precio viejo.
        </p>
      )}
    </div>
  );
}
