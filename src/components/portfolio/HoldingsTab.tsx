"use client";

import { Fragment, useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ListOrdered, Pencil, Search, Trash2 } from "lucide-react";
import { dayPctOf, isTotalKnown, missingArsByFx } from "@/engine/portfolio/book";
import { SPECIES_NAME } from "@/engine/yieldDisplay";
import { formatAxisCompact, formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { assetInfo } from "@/lib/portfolio/assetInfo";
import { withoutKnownSplits } from "@/lib/portfolio/splitsStorage";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import type { BookHolding, Ccy, HoldingClass } from "@/types/portfolio";
import type { PortfolioTabProps } from "./context";
import { EmptyPortfolio, SplitNotice } from "./OverviewTab";
import { CashPanel } from "./CashPanel";
import { PurchasesTable } from "./PurchasesTable";
import { Card, Segmented } from "./ui";
import { DataTableBox, PINNED_CELL } from "../dataTable";
import { HowItWorks } from "../macro/TrendBlock";

type Filter = "todas" | HoldingClass;
const CLASS_LABEL: Record<HoldingClass, string> = {
  bond: "Bonos",
  on: "ONs",
  stock: "Acciones",
  cedear: "CEDEARs",
  fci: "Fondos",
  cash: "Efectivo",
  other: "Otros",
};
const CLASS_ORDER: readonly HoldingClass[] = ["bond", "on", "stock", "cedear", "fci", "cash", "other"];
const SEARCH_FROM = 12;

const YIELD_NAME: Record<string, string> = {
  TEM: "TEM",
  Real: "real",
  USD: "en USD",
  TEA: "TEA",
};

type SortKey = "activo" | "cantidad" | "precio" | "dia" | "valor" | "resultado" | "resultadoDia" | "peso" | "tir" | "duration";

interface Column {
  key: SortKey;
  label: string;
  /** Cuándo aparece la columna; en una pantalla más angosta va en el detalle de la fila. */
  className: string;
  sortValue: (h: BookHolding, currency: Ccy) => number | string | null;
}

const MD = "max-md:hidden";
const LG = "max-lg:hidden";
const XL = "max-xl:hidden";

const COLUMNS: readonly Column[] = [
  { key: "activo", label: "Activo", className: "", sortValue: (h) => h.symbol },
  { key: "cantidad", label: "Cantidad", className: LG, sortValue: (h) => h.quantity },
  { key: "precio", label: "Precio", className: MD, sortValue: (h) => h.price },
  { key: "dia", label: "Var. día", className: "", sortValue: (h) => h.dayChangePct },
  { key: "valor", label: "Valor", className: "", sortValue: (h) => h.valueArs },
  { key: "resultado", label: "Resultado", className: "", sortValue: (h, c) => (c === "ARS" ? h.pnlArs : h.pnlUsd) },
  { key: "resultadoDia", label: "Result. día", className: XL, sortValue: (h, c) => (c === "ARS" ? h.dayPnlArs : h.dayPnlUsd) },
  { key: "peso", label: "Peso", className: MD, sortValue: (h) => h.weightPct },
  { key: "tir", label: "TIR", className: XL, sortValue: (h) => h.yieldPct },
  { key: "duration", label: "Duration", className: XL, sortValue: (h) => h.modifiedDuration },
];

const quantityText = (h: BookHolding) => formatNumberAR(h.quantity, Number.isInteger(h.quantity) ? 0 : 2);
const signClass = (value: number, zero: number) =>
  Math.abs(value) < zero ? "" : value > 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]";
const SMALL = "block whitespace-nowrap text-xs text-[var(--ink-secondary)]";
const displayName = (h: BookHolding) =>
  (h.holdingClass === "stock" || h.holdingClass === "cedear") ? (assetInfo(h.holdingClass, h.symbol)?.name ?? h.name) : h.name;

/** Entero en la computadora y compacto en el celular, donde no entran once dígitos por columna. */
function Amount({ value, currency, showSign = false }: { value: number; currency: Ccy; showSign?: boolean }) {
  const sign = showSign && value > 0 ? "+" : value < 0 ? "-" : "";
  return (
    <span className={showSign ? signClass(value, 0.5) : undefined}>
      <span className="max-md:hidden">{formatMoney(value, currency, showSign, 0)}</span>
      <span className="whitespace-nowrap md:hidden">
        {sign}
        {formatAxisCompact(Math.abs(value), { prefix: currency === "USD" ? "US$" : "$" })}
      </span>
    </span>
  );
}

/** Sin precio de mercado: ningún activo (ni bono ni ON) suma al total. */
const isOutOfTotal = (h: BookHolding) => h.price === null;

function PriceCell({ h }: { h: BookHolding }) {
  if (h.holdingClass === "cash") return "—";
  if (h.price === null && h.missingLiveFx) {
    return (
      <span className="text-[var(--signal-warn)]">
        sin dato
        <span className={SMALL}>falta tipo de cambio</span>
      </span>
    );
  }
  if (h.price === null) {
    return (
      <span className="text-[var(--signal-warn)]">
        sin precio
        <span className={SMALL}>no suma al total</span>
      </span>
    );
  }
  return (
    <>
      {formatMoney(h.price, h.currency)}
      {h.priceSource !== "live" ? (
        <span className={`block whitespace-nowrap text-xs ${h.holdingClass === "fci" ? "text-[var(--ink-secondary)]" : "text-[var(--signal-warn)]"}`}>
          {h.priceDate ? `del ${formatDateAR(h.priceDate)}` : "sin fecha"}</span>
      ) : h.priceEstimatedFrom ? (
        <span className="block text-xs text-[var(--signal-warn)]">estimado con la especie {SPECIES_NAME[h.priceEstimatedFrom]}</span>
      ) : (
        h.priceUnit === 100 && <span className={SMALL}>cada 100 VN</span>
      )}
    </>
  );
}

function ResultCell({ h, currency, onEditCost }: { h: BookHolding; currency: Ccy; onEditCost: (h: BookHolding) => void }) {
  if (h.holdingClass === "cash") return "—";
  if (h.costArs === null) {
    return (
      <>
        <span className="whitespace-nowrap">sin costo</span>
        <span className="block">
          <button
            type="button"
            onClick={() => onEditCost(h)}
            className="inline-flex min-h-7 cursor-pointer items-center text-xs text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
          >
            cargar<span className="sr-only"> el costo de {h.symbol}</span>
          </button>
        </span>
      </>
    );
  }
  const [value, pct] = currency === "ARS" ? [h.pnlArs, h.pnlArsPct] : [h.pnlUsd, h.pnlUsdPct];
  if (value === null) return "sin precio";
  return (
    <>
      <Amount value={value} currency={currency} showSign />
      <span className={`block text-xs ${signClass(pct ?? 0, 0.005)}`}>{formatPct(pct, 1, true)}</span>
    </>
  );
}

function DayPnl({ h, currency }: { h: BookHolding; currency: Ccy }) {
  const value = currency === "ARS" ? h.dayPnlArs : h.dayPnlUsd;
  return value === null ? <span className="whitespace-nowrap">sin dato</span> : <Amount value={value} currency={currency} showSign />;
}

const yieldText = (h: BookHolding) => (h.yieldPct === null ? "—" : formatPct(h.yieldPct, 2));

export interface HoldingsUiState {
  filter: Filter;
  query: string;
  sort: { key: SortKey; descending: boolean };
}

export function HoldingsTab({
  book,
  v2,
  history,
  onSelectBond,
  onSelectEquity,
  displayCurrency,
  onDisplayCurrency,
  onOpenTab,
  onEditCost,
  onEditPosition,
  editablePositionIds,
  onRemovePosition,
  onImport,
  onAddAsset,
  onMature,
  uiState,
  onUiState,
}: PortfolioTabProps & {
  onEditCost: (h: BookHolding) => void;
  onEditPosition?: (h: BookHolding) => void;
  editablePositionIds?: ReadonlySet<string>;
  onRemovePosition: (h: BookHolding) => void;
  onImport: () => void;
  onAddAsset: () => void;
  onMature: (eventId: string) => void;
  uiState?: HoldingsUiState;
  onUiState?: (patch: Partial<HoldingsUiState>) => void;
}) {
  const [localCurrency, setLocalCurrency] = useState<Ccy>("ARS");
  const [localFilter, setLocalFilter] = useState<Filter>("todas");
  const [localQuery, setLocalQuery] = useState("");
  const [localSort, setLocalSort] = useState<{ key: SortKey; descending: boolean }>({ key: "valor", descending: true });
  const [openKey, setOpenKey] = useState<string | null>(null);

  const currency = displayCurrency ?? localCurrency;
  const setCurrency = onDisplayCurrency ?? setLocalCurrency;
  const filter = uiState?.filter ?? localFilter;
  const setFilter = (next: Filter) => (onUiState ? onUiState({ filter: next }) : setLocalFilter(next));
  const query = uiState?.query ?? localQuery;
  const setQuery = (next: string) => (onUiState ? onUiState({ query: next }) : setLocalQuery(next));
  const sort = uiState?.sort ?? localSort;
  const setSort = (next: HoldingsUiState["sort"] | ((prev: HoldingsUiState["sort"]) => HoldingsUiState["sort"])) => {
    const resolved = typeof next === "function" ? next(sort) : next;
    if (onUiState) onUiState({ sort: resolved });
    else setLocalSort(resolved);
  };

  const { holdings } = book;
  const classes = CLASS_ORDER.filter((c) => holdings.some((h) => h.holdingClass === c));
  const activeFilter = filter !== "todas" && classes.includes(filter) ? filter : "todas";
  const rows = useMemo(() => {
    const wanted = query.trim().toLocaleLowerCase("es");
    const column = COLUMNS.find((c) => c.key === sort.key)!;
    const direction = sort.descending ? -1 : 1;
    return holdings
      .filter((h) => activeFilter === "todas" || h.holdingClass === activeFilter)
      .filter((h) => !wanted || `${h.symbol} ${displayName(h)}`.toLocaleLowerCase("es").includes(wanted))
      .map((h) => ({ h, value: column.sortValue(h, currency) }))
      .sort((a, b) => {
        // Lo que no tiene dato va siempre al final, en los dos sentidos.
        if (a.value === null || b.value === null) return Number(a.value === null) - Number(b.value === null);
        const order = typeof a.value === "string" ? a.value.localeCompare(String(b.value)) : a.value - Number(b.value);
        return order * direction;
      })
      .map((r) => r.h);
  }, [holdings, activeFilter, query, sort, currency]);

  if (holdings.length === 0) {
    return book.results.length === 0 ? (
      <EmptyPortfolio onImport={onImport} onAddAsset={onAddAsset} />
    ) : (
      <Card id="pf-tenencias" title="Tenencias" note="No hay ninguna posición abierta.">
        <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
          Lo que ya vendiste está en Rendimiento.{" "}
          <button type="button" onClick={() => onOpenTab("rendimiento")} className="cursor-pointer text-[var(--ink-primary)] underline underline-offset-4">
            Ver el resultado
          </button>
        </p>
      </Card>
    );
  }

  const inCurrency = (h: BookHolding): number | null => (currency === "ARS" ? (missingArsByFx(h) ? null : h.valueArs) : h.valueUsd);
  const sum = (list: readonly BookHolding[], pick: (h: BookHolding) => number | null) => list.reduce((s, h) => s + (pick(h) ?? 0), 0);
  const measured = rows.filter((h) => (currency === "ARS" ? h.pnlArs : h.pnlUsd) !== null);
  const totalPnl = sum(measured, (h) => (currency === "ARS" ? h.pnlArs : h.pnlUsd));
  const totalCost = sum(measured, (h) => (currency === "ARS" ? h.costArs : h.costUsd));
  const moved = rows.filter((h) => (currency === "ARS" ? h.dayPnlArs : h.dayPnlUsd) !== null);
  const dayPnl = sum(moved, (h) => (currency === "ARS" ? h.dayPnlArs : h.dayPnlUsd));
  const dayPct = dayPctOf(rows, currency);
  const outOfTotal = rows.filter(isOutOfTotal);
  const isKnown = isTotalKnown(book);
  const missingTotalValue = rows.some((h) => (h.price !== null || h.missingLiveFx === true) && inCurrency(h) === null);
  const unknownSplits = history.panel ? withoutKnownSplits(rows, history.splits) : [];
  const withoutCost = rows.filter((h) => h.holdingClass !== "cash" && (currency === "ARS" ? h.costArs : h.costUsd) === null);

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, descending: !s.descending } : { key, descending: key !== "activo" }));

  const theoretical = (h: BookHolding) => (currency === "ARS" ? h.theoreticalValueArs : h.theoreticalValueUsd) ?? null;
  const cells = (h: BookHolding): Record<Exclude<SortKey, "activo">, ReactNode> => {
    const val = inCurrency(h);
    return {
      cantidad: h.holdingClass === "cash" ? "—" : quantityText(h),
      precio: <PriceCell h={h} />,
      dia:
        h.dayChangePct === null ? (
          <span className="whitespace-nowrap">sin dato</span>
        ) : h.holdingClass === "cash" ? (
          "—"
        ) : (
          <span className={signClass(h.dayChangePct, 0.005)}>{formatPct(h.dayChangePct, 2, true)}</span>
        ),
      valor: isOutOfTotal(h) && !h.missingLiveFx ? (
        <>
          <span className="text-[var(--signal-warn)]">sin precio</span>
          {theoretical(h) !== null && (
            <span className="mt-0.5 block whitespace-nowrap rounded border border-dashed border-[var(--border-strong)] px-1 text-xs text-[var(--ink-secondary)]" title="Valor teórico, fuera del total">
              DCF <Amount value={theoretical(h)!} currency={currency} />
            </span>
          )}
        </>
      ) : val === null ? (
        <span className="whitespace-nowrap text-[var(--signal-warn)]">sin dato</span>
      ) : (
        <Amount value={val} currency={currency} />
      ),
      resultado: <ResultCell h={h} currency={currency} onEditCost={onEditCost} />,
      resultadoDia: <DayPnl h={h} currency={currency} />,
      peso: !isKnown || isOutOfTotal(h) || missingArsByFx(h) || h.valueArs < 0 ? "—" : formatPct(h.weightPct, 1),
      tir: (
        <>
          {yieldText(h)}
          {h.yieldPct !== null && h.yieldLabel && <span className={SMALL}>{YIELD_NAME[h.yieldLabel] ?? h.yieldLabel}</span>}
        </>
      ),
      duration: h.modifiedDuration === null ? "—" : formatNumberAR(h.modifiedDuration, 2),
    };
  };

  const totals: Record<Exclude<SortKey, "activo">, ReactNode> = {
    cantidad: null,
    precio: null,
    dia: dayPct !== null ? <span className={signClass(dayPnl, 0.5)}>{formatPct(dayPct, 2, true)}</span> : null,
    valor: missingTotalValue ? <span className="whitespace-nowrap text-[var(--signal-warn)]">sin dato</span> : <Amount value={sum(rows, inCurrency)} currency={currency} />,
    resultado:
      measured.length === 0 ? (
        "sin dato"
      ) : (
        <>
          <Amount value={totalPnl} currency={currency} showSign />
          <span className={`block text-xs ${signClass(totalPnl, 0.5)}`}>{totalCost > 0 ? formatPct((totalPnl / totalCost) * 100, 1, true) : "—"}</span>
        </>
      ),
    resultadoDia: moved.length > 0 ? <Amount value={dayPnl} currency={currency} showSign /> : "sin dato",
    peso: isKnown ? formatPct(sum(rows, (h) => h.weightPct), 1) : "—",
    tir: null,
    duration: null,
  };

  const actions = (h: BookHolding) => {
    const style =
      "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]";
    if (h.fromTrades || h.positionId === null) {
      return (
        <button type="button" onClick={() => onOpenTab("operaciones")} className={style}>
          <ListOrdered aria-hidden className="h-3.5 w-3.5" />
          Ver sus operaciones
        </button>
      );
    }
    const canEditPosition = Boolean(onEditPosition && editablePositionIds?.has(h.positionId));
    return (
      <>
        {canEditPosition ? (
          <button type="button" onClick={() => onEditPosition!(h)} className={style}>
            <Pencil aria-hidden className="h-3.5 w-3.5" />
            Editar tenencia
          </button>
        ) : (
          h.holdingClass !== "cash" && (
            <button type="button" onClick={() => onEditCost(h)} className={style}>
              <Pencil aria-hidden className="h-3.5 w-3.5" />
              {h.costArs === null ? "Cargar costo" : "Editar costo"}
            </button>
          )
        )}
        <button type="button" onClick={() => onRemovePosition(h)} className={style}>
          <Trash2 aria-hidden className="h-3.5 w-3.5" />
          Quitar de la cartera
        </button>
      </>
    );
  };

  const nameCell = (h: BookHolding) => {
    const isEquity = h.holdingClass === "stock" || h.holdingClass === "cedear";
    const title =
      h.holdingClass === "bond" || h.holdingClass === "on" ? (
        <button
          type="button"
          onClick={() => onSelectBond(h.symbol)}
          className="cursor-pointer font-semibold underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-[var(--ink-primary)]"
        >
          {h.symbol}
        </button>
      ) : isEquity && onSelectEquity ? (
        <button
          type="button"
          onClick={() => onSelectEquity({ list: h.holdingClass === "cedear" ? "cedears" : "stocks", symbol: h.symbol })}
          className="cursor-pointer font-semibold underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-[var(--ink-primary)]"
        >
          {h.symbol}
        </button>
      ) : (
        <span className="font-semibold">{h.symbol}</span>
      );
    const species = h.species === "mep" ? " (D)" : h.species === "ccl" ? " (C)" : "";
    const name = displayName(h);
    const showName = h.holdingClass !== "cash" && name !== h.symbol;
    return (
      <>
        <span className="block truncate max-md:max-w-20 md:max-w-40 xl:max-w-48 2xl:max-w-80" title={h.symbol}>
          {title}
        </span>
        <span className={`${SMALL} truncate max-md:max-w-20 md:max-w-40 xl:max-w-48 2xl:max-w-80`} title={name}>
          {h.familyLabel}
          {species}
          {showName && <span className="max-md:hidden"> · {name}</span>}
        </span>
      </>
    );
  };

  const detail = (h: BookHolding) => {
    const cell = cells(h);
    const items: Array<{ label: string; value: ReactNode; className: string }> = [
      { label: h.priceUnit === 100 ? "Valor nominal" : "Cantidad", value: cell.cantidad, className: "lg:hidden" },
      { label: "Precio", value: cell.precio, className: "md:hidden" },
      {
        label: "Precio de compra",
        value: h.avgCost === null ? "sin costo" : formatMoney(h.avgCost, h.currency),
        className: "",
      },
      { label: "Resultado del día", value: cell.resultadoDia, className: "xl:hidden" },
      { label: "Peso", value: cell.peso, className: "md:hidden" },
      ...(h.yieldPct === null ? [] : [{ label: "TIR", value: cell.tir, className: "xl:hidden" }]),
      ...(h.modifiedDuration === null ? [] : [{ label: "Duration", value: cell.duration, className: "xl:hidden" }]),
      ...(h.maturityDate === null ? [] : [{ label: "Vencimiento o put", value: formatDateAR(h.maturityDate), className: "" }]),
      ...(h.firstBuyDate === null ? [] : [{ label: "Primera compra", value: formatDateAR(h.firstBuyDate), className: "" }]),
      ...(h.price === null && (h.theoreticalValueArs != null || h.theoreticalValueUsd != null)
        ? [
            {
              label: "Valor teórico (DCF, fuera del total)",
              value:
                currency === "ARS"
                  ? h.theoreticalValueArs != null
                    ? formatMoney(h.theoreticalValueArs, "ARS", false, 0)
                    : "sin dato"
                  : h.theoreticalValueUsd != null
                    ? formatMoney(h.theoreticalValueUsd, "USD", false, 0)
                    : "sin dato",
              className: "",
            },
          ]
        : []),
      ...(h.tradedArs === null ? [] : [{ label: "Operado en la rueda", value: formatMoney(h.tradedArs, "ARS", false, 0), className: "" }]),
    ];
    return (
      <div className="pb-3 pt-1">
        {displayName(h) !== h.symbol && <p className="mb-2 text-[0.8125rem] text-[var(--ink-secondary)] md:hidden">{displayName(h)}</p>}
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[0.8125rem] sm:grid-cols-3 lg:flex lg:flex-wrap lg:gap-x-10">
          {items.map(({ label, value, className }) => (
            <div key={label} className={className}>
              <dt className="text-xs text-[var(--ink-secondary)]">{label}</dt>
              <dd className="font-mono tabular-nums text-[var(--ink-primary)]">{value}</dd>
            </div>
          ))}
        </dl>
        <PurchasesTable holding={h} lots={v2.unified.lots} currency={currency} />
        <div className="mt-3 flex flex-wrap gap-2">{actions(h)}</div>
      </div>
    );
  };

  const TD = "py-2 pl-2 md:pl-3 text-right align-baseline font-mono text-[0.8125rem] tabular-nums";
  return (
    <div className="space-y-4">
      <Card
        id="pf-tenencias"
        title="Tenencias"
        note={`${holdings.length === 1 ? "1 posición abierta" : `${holdings.length} posiciones abiertas`}, a los precios de la rueda del ${formatDayMonth(book.dateISO)}.`}
        className="overflow-clip"
        controls={
          <Segmented
            label="Moneda del valor y del resultado"
            options={[
              { value: "ARS", label: "ARS" },
              { value: "USD", label: "USD MEP" },
            ]}
            value={currency}
            onChange={setCurrency}
          />
        }
      >
        <div className="mb-2 empty:hidden">
          <SplitNotice book={book} history={history} />
        </div>
        {(classes.length > 1 || holdings.length > SEARCH_FROM) && (
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {classes.length > 1 && (
              <div className="no-scrollbar max-w-full overflow-x-auto">
                <Segmented
                  label="Clase de activo"
                  options={[{ value: "todas" as Filter, label: "Todas" }, ...classes.map((c) => ({ value: c as Filter, label: CLASS_LABEL[c] }))]}
                  value={activeFilter}
                  onChange={setFilter}
                />
              </div>
            )}
            {holdings.length > SEARCH_FROM && (
              <label className="relative min-w-40 flex-1 sm:max-w-64">
                <span className="sr-only">Buscar un activo</span>
                <Search aria-hidden className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Buscar"
                  className="min-h-9 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] pl-8 pr-2.5 text-[0.8125rem] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                />
              </label>
            )}
          </div>
        )}

        <DataTableBox>
          <table className="w-full border-collapse">
            <caption className="sr-only">Tenencias abiertas de la cartera</caption>
            <thead>
              <tr className="border-b border-[var(--border-strong)]">
                {COLUMNS.map((c) => {
                  const isActive = sort.key === c.key;
                  const Arrow = sort.descending ? ArrowDown : ArrowUp;
                  return (
                    <th
                      key={c.key}
                      scope="col"
                      aria-sort={isActive ? (sort.descending ? "descending" : "ascending") : "none"}
                      data-corner={c.key === "activo" || undefined}
                      className={`${c.key === "activo" ? "pl-2 pr-2 text-left max-md:left-0" : "pl-2 text-right md:pl-3"} ${c.className}`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleSort(c.key)}
                        className={`inline-flex min-h-9 cursor-pointer items-center gap-1 text-[0.8125rem] font-medium hover:text-[var(--ink-primary)] ${
                          isActive ? "text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        {isActive && c.key !== "activo" && <Arrow aria-hidden className="h-3 w-3" />}
                        {c.label}
                        {isActive && c.key === "activo" && <Arrow aria-hidden className="h-3 w-3" />}
                      </button>
                    </th>
                  );
                })}
                <th scope="col" className="w-10">
                  <span className="sr-only">Detalle</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {rows.map((h) => {
                const cell = cells(h);
                const isOpen = openKey === h.key;
                return (
                  <Fragment key={h.key}>
                    <tr className={isOpen ? "group border-b-0" : "group hover:bg-[var(--surface-hover)]"}>
                      <th scope="row" className={`${PINNED_CELL} py-2 pl-2 pr-2 text-left align-baseline text-[0.8125rem] font-normal text-[var(--ink-primary)]`}>
                        {nameCell(h)}
                      </th>
                      {COLUMNS.map(
                        (c) =>
                          c.key !== "activo" && (
                            <td key={c.key} className={`${TD} text-[var(--ink-primary)] ${c.className}`}>
                              {cell[c.key]}
                            </td>
                          )
                      )}
                      <td className="py-1 text-right align-top">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() => setOpenKey(isOpen ? null : h.key)}
                          className="inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                        >
                          <ChevronDown aria-hidden className={`h-4 w-4 transition-transform ${isOpen ? "rotate-180" : ""}`} />
                          <span className="sr-only">
                            {isOpen ? "Cerrar" : "Ver"} el detalle de {h.symbol}
                          </span>
                        </button>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={COLUMNS.length + 1}>{detail(h)}</td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={COLUMNS.length + 1} className="py-6 text-center text-[0.8125rem] text-[var(--ink-secondary)]">
                    Ninguna tenencia coincide con la búsqueda.
                  </td>
                </tr>
              )}
            </tbody>
            {rows.length > 0 && (
              <tfoot>
                <tr className="group border-t border-[var(--border-strong)] font-semibold">
                  <th scope="row" className={`${PINNED_CELL} py-2 pl-2 pr-2 text-left align-baseline text-[0.8125rem] text-[var(--ink-primary)]`}>
                    {rows.length === holdings.length ? "Total" : "Subtotal"}
                  </th>
                  {COLUMNS.map(
                    (c) =>
                      c.key !== "activo" && (
                        <td key={c.key} className={`${TD} text-[var(--ink-primary)] ${c.className}`}>
                          {totals[c.key]}
                        </td>
                      )
                  )}
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </DataTableBox>

        <div className="mt-2 space-y-1 text-xs leading-snug text-[var(--ink-secondary)] empty:hidden">
          {outOfTotal.length > 0 && (
            <p className="text-[var(--signal-warn)]">Sin precio y fuera del total: {outOfTotal.map((h) => h.symbol).join(", ")}. El valor teórico (DCF) es una cuenta, no un precio al que se pueda vender.</p>
          )}
          {unknownSplits.length > 0 && (
            <p>
              Sin historia de precios: {unknownSplits.map((h) => h.symbol).join(", ")}. Si{" "}
              {unknownSplits.length === 1 ? "tuvo" : "alguno tuvo"} un split después de tu compra, la cantidad no lo cuenta.
            </p>
          )}
          <HowItWorks>
            Bonos y ONs: precio cada 100 de valor nominal. La variación del día es en la moneda del precio; el resultado, en{" "}
            {currency === "ARS" ? "pesos" : "dólares, con cada compra al MEP de su día"}
            {withoutCost.length > 0 && `, sin contar ${withoutCost.length === 1 ? "la posición" : `las ${withoutCost.length} posiciones`} sin costo`}.
          </HowItWorks>
        </div>
      </Card>
      <CashPanel v2={v2} onMature={onMature} />
    </div>
  );
}
