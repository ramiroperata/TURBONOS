"use client";

import type { ReactNode } from "react";
import { returnOnEquityPct } from "@/engine/equity/bankMetrics";
import { bondYieldRange } from "@/engine/equity/bondYields";
import type { AccountPoint } from "@/engine/equity/fundamentals";
import { MULTIPLE_GAPS, type Multiple } from "@/engine/equity/multiples";
import { formatMonthLabel, formatPct } from "@/lib/format";
import { NO_DATA, moneyText, timesText } from "./companyFormat";
import { yieldRangeText } from "./DebtCard";
import { Pending, plural } from "../equityParts";
import type { CompanyView } from "./useCompanyView";

interface Item {
  label: string;
  /** null: todavía está llegando. */
  value: ReactNode;
  hint?: string;
}

/** La misma cuenta de la ficha de ONs: con EBITDA negativo no dice nada. */
const netDebtToEbitda = (point: AccountPoint | null) =>
  point === null || point.netDebt === null || point.ebitda === null || point.ebitda <= 0 ? null : point.netDebt / point.ebitda;

const SHORT_GAP: Partial<Record<keyof typeof MULTIPLE_GAPS, string>> = { perdida: "con pérdida", "ebitda-negativo": "EBITDA negativo", "patrimonio-negativo": "patrimonio negativo", "sin-ebitda": "sin EBITDA" };

function multipleItem(label: string, multiple: Multiple | undefined, decimals: number, hint: string): Item {
  if (!multiple) return { label, value: null, hint };
  if (multiple.gap) return { label, value: <span title={MULTIPLE_GAPS[multiple.gap]}>—</span>, hint: SHORT_GAP[multiple.gap] ?? NO_DATA };
  return { label, value: timesText(multiple.value, decimals), hint };
}

/** Lo que hay que saber de la empresa de un vistazo. Cada número se abre más abajo, con su cuenta. */
export function CompanySummary({ view, ccl }: { view: CompanyView; ccl: number | null }) {
  const { company, structure, accounts, isCovered, isUs, model, bonds } = view;
  if (!isCovered || (company.status === "error" && !company.data)) return null;
  const { data } = company;
  const base = structure?.base ?? (isUs ? "USD" : "ARS");
  const cap = structure?.marketCap ?? null;
  const roe = accounts ? returnOnEquityPct(accounts) : null;
  const range = bondYieldRange(bonds.rows, bonds.convention);
  const pct = (value: number | null | undefined, decimals = 1) => (value == null ? NO_DATA : formatPct(value, decimals));

  const capItem: Item = {
    label: "Valor de mercado",
    value: structure ? moneyText(cap, base) : null,
    hint: cap === null ? undefined : base === "ARS" && ccl ? `${moneyText(cap / ccl, "USD")} al CCL` : isUs ? "precio de Nueva York" : "al CCL",
  };
  const roeItem: Item = { label: "ROE", value: data ? pct(roe) : null, hint: base === "ARS" ? "12 meses, real" : "12 meses, en dólares" };
  const pe = multipleItem("P/E", structure?.multiples.pe, 1, "resultado de 12 meses");
  const pb = multipleItem("P/B", structure?.multiples.pb, 2, "patrimonio");
  const onItem: Item | null =
    bonds.rows.length === 0
      ? null
      : { label: "TIR de sus ONs", value: range ? yieldRangeText(range) : bonds.status === "loading" ? null : NO_DATA, hint: range ? `${plural(range.count, "ON", "ONs")}, en dólares` : undefined };

  let items: Array<Item | null>;
  if (model === "banco") {
    const month = data?.bank?.latest;
    // La mora sale del BCRA: de un banco de afuera no hay.
    const arrears: Item | null = isUs ? null : { label: "Mora", value: data ? pct(month?.irregularPct) : null, hint: month ? `del banco, ${formatMonthLabel(month.month)}` : undefined };
    items = [capItem, pb, pe, roeItem, arrears, onItem];
  } else if (model === "mercado") {
    items = [capItem, pe, pb, roeItem];
  } else {
    const leverage = data?.us ? netDebtToEbitda(data.us.latest) : (data?.credit?.latest?.netDebtToEbitda ?? null);
    items = [
      capItem,
      pe,
      model === "inmobiliaria"
        ? { label: "Deuda neta / valor", value: structure ? pct(structure.netDebtToEvPct, 0) : null, hint: "del valor empresa" }
        : multipleItem("EV/EBITDA", structure?.multiples.evEbitda, 1, "EBITDA de 12 meses"),
      pb,
      model === "inmobiliaria" ? roeItem : { label: "Deuda neta / EBITDA", value: data ? timesText(leverage, 2) : null, hint: leverage !== null && leverage < 0 ? "más caja que deuda" : "12 meses" },
      onItem ?? (model === "inmobiliaria" ? null : roeItem),
    ];
  }
  const shown = items.filter((i) => i !== null);
  return (
    <dl
      aria-label="Resumen de la empresa"
      className={`grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--border-hairline)] shadow-[var(--shadow-card)] ${
        shown.length === 4 ? "@4xl:grid-cols-4" : shown.length === 5 ? "@4xl:grid-cols-5" : "@lg:grid-cols-3 @4xl:grid-cols-6"
      }`}
    >
      {shown.map(({ label, value, hint }, i) => (
        // Con cinco, el último ocupa la fila entera en dos columnas: no queda un hueco.
        <div key={label} className={`min-w-0 bg-[var(--surface-panel)] px-3.5 py-2.5 ${shown.length === 5 && i === 4 ? "col-span-2 @4xl:col-span-1" : ""}`}>
          <dt className="text-xs text-[var(--ink-secondary)]">{label}</dt>
          <dd>
            <span className={`block font-semibold leading-[1.625rem] tabular-nums ${value === NO_DATA ? "text-[0.8125rem] font-normal text-[var(--ink-secondary)]" : "text-lg text-[var(--ink-primary)]"}`}>{value ?? <Pending />}</span>
            <span className="block min-h-[1.375em] text-xs leading-snug text-[var(--ink-secondary)]">{hint}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Los temas de la ficha, para no tener que buscarlos bajando. */
export function SectionNav({ sections }: { sections: CompanyView["sections"] }) {
  if (sections.length < 3) return null;
  const go = (id: string) => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(id)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  };
  return (
    <nav aria-label="Temas de la ficha" className="flex flex-wrap gap-1.5">
      {sections.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          onClick={() => go(id)}
          className="inline-flex min-h-8 cursor-pointer items-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 text-[0.8125rem] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
        >
          {label}
        </button>
      ))}
    </nav>
  );
}
