"use client";

import { useMemo, useState } from "react";
import { buildComparables, sortComparables, type ComparableGroup } from "@/engine/equity/comparables";
import { useComparables } from "@/lib/equity/useCompany";
import type { EquityRow } from "@/types/equity";
import { EmptyChart, MacroCard, Segmented } from "../macro/parts";
import { SectionLink } from "./company/companyParts";
import { BankNote, CompanyNotes } from "./ComparableNotes";
import { ComparablesTable } from "./ComparablesTable";
import { INITIAL_COMPARABLES, sortForView, tableOf, type ComparableColumnKey, type ComparableTableSpec, type ComparableView } from "./comparablesSpec";
import { RetryNotice } from "./equityParts";

/** Lo que entra en la ficha. El resto de las columnas está en Fundamentales. */
const COMPACT: Record<ComparableGroup, readonly ComparableColumnKey[]> = {
  no_financieras: ["marketCap", "pe", "evEbitda", "pb", "netDebtToEbitda", "ebitdaMargin", "roe"],
  bancos: ["marketCap", "pb", "pe", "roe", "roa", "arrears"],
  otras: ["marketCap", "pe", "pb", "netDebtToEv", "roe"],
};

function compactSpec(group: ComparableGroup): ComparableTableSpec {
  const spec = tableOf(group);
  return { ...spec, columns: spec.columns.filter((c) => COMPACT[group].includes(c.key)) };
}

/** Las empresas del mismo grupo, con la de la ficha marcada. La cuenta y la tabla son las de Fundamentales. */
export function PeersCard({
  symbol,
  papers,
  isWaitingPrices,
  ccl,
  sessionISO,
  onOpen,
  onOpenAll,
  className,
}: {
  symbol: string;
  papers: readonly EquityRow[];
  isWaitingPrices: boolean;
  ccl: number | null;
  sessionISO: string;
  onOpen: (symbol: string) => void;
  /** Dentro de la app pasa a Fundamentales sin recargar. */
  onOpenAll?: () => void;
  className?: string;
}) {
  const { data, status, refresh } = useComparables();
  const [sort, setSort] = useState(INITIAL_COMPARABLES.sorts.no_financieras);
  const [view, setView] = useState<ComparableView>("multiplos");
  const bySymbol = useMemo(() => new Map(papers.map((p) => [p.symbol, p])), [papers]);
  const rows = useMemo(() => {
    const all = data ? buildComparables(data.companies, new Map(papers.map((p) => [p.symbol, { priceArs: p.last, priceISO: p.priceDate }])), ccl) : [];
    const own = all.find((r) => r.symbol === symbol);
    return own ? all.filter((r) => r.group === own.group) : [];
  }, [data, papers, ccl, symbol]);
  const noteNumbers = useMemo(() => new Map(sortComparables(rows.filter((r) => r.note), { key: "symbol", desc: false }).map((r, i) => [r.symbol, i + 1])), [rows]);

  const link = (
    <SectionLink section="fundamentales" onOpen={onOpenAll}>
      Ver tabla comparativa completa
    </SectionLink>
  );
  const group = rows[0]?.group;
  if (!group || isWaitingPrices) {
    return (
      <MacroCard id="ficha-pares" title="Pares locales" note="Las empresas argentinas del mismo grupo, con su último balance." className={className}>
        {status === "error" && !data ? <RetryNotice text="No llegaron los balances de las demás empresas." onRetry={refresh} /> : <EmptyChart text={data && !isWaitingPrices ? "No hay balance para comparar." : "Cargando los pares…"} />}
        {link}
      </MacroCard>
    );
  }
  const spec = compactSpec(group);
  const own = rows.filter((r) => r.symbol === symbol);
  const notedOthers = sortComparables(rows.filter((r) => r.note && r.symbol !== symbol), { key: "symbol", desc: false });
  const bankSystem = group === "bancos" ? (data?.bankSystem ?? null) : null;
  return (
    <MacroCard
      id="ficha-pares"
      title={`Pares locales: ${spec.title.toLowerCase()}`}
      note={`${symbol} está marcada${spec.hasMedian ? ", y abajo va la mediana del grupo" : ""}. Un clic abre la ficha de otra empresa.`}
      controls={
        <div className="@min-[40rem]:hidden">
          <Segmented
            label="Columnas a la vista"
            options={spec.views}
            value={view}
            onChange={(next) => {
              setView(next);
              setSort((now) => sortForView(spec, next, now));
            }}
          />
        </div>
      }
      className={`${className ?? ""} @container`}
    >
      {/* En la ficha la tabla es corta: el encabezado y la mediana no se quedan fijos al desplazarse. */}
      <div className="-mx-4 [&_tfoot_td]:static [&_thead_th]:static">
        <ComparablesTable
          spec={spec}
          rows={sortComparables(rows, sort)}
          papers={bySymbol}
          noteNumbers={noteNumbers}
          bankSystem={bankSystem}
          ccl={ccl}
          sessionISO={sessionISO}
          sort={sort}
          onSort={(key) => setSort((now) => ({ key, desc: now.key === key ? !now.desc : key !== "symbol" }))}
          view={view}
          openSymbol={symbol}
          onOpen={(other) => other !== symbol && onOpen(other)}
        />
        {group === "bancos" && data && <BankNote bankSystem={bankSystem} href={data.sources.bank} />}
        <CompanyNotes rows={own} numbers={noteNumbers} />
        {notedOthers.length > 0 && (
          <details className="px-3 pt-2 text-xs text-[var(--ink-secondary)]">
            <summary className="cursor-pointer underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]">Notas de {notedOthers.map((r) => r.symbol).join(", ")}</summary>
            <div className="-mx-3">
              <CompanyNotes rows={notedOthers} numbers={noteNumbers} />
            </div>
          </details>
        )}
      </div>
      {link}
    </MacroCard>
  );
}
