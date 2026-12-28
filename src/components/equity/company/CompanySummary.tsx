"use client";

import type { ReactNode } from "react";
import { asOfYearBefore, buildBankMetrics, returnOnEquityPct } from "@/engine/equity/bankMetrics";
import { bondYieldRange } from "@/engine/equity/bondYields";
import { marginPct } from "@/engine/equity/companyResults";
import { fundamentalYearBefore, netDebtToEbitda, type CompanyAccounts } from "@/engine/equity/fundamentals";
import { MULTIPLE_GAPS, type Multiple } from "@/engine/equity/multiples";
import { bandOf, coversWindow, windowStart, type BandMultiple, type MultiplePoint } from "@/engine/equity/valuationBands";
import { foreignCompanyOf, hasIssuerSheet } from "@/lib/equity/companies";
import { formatDateAR, formatPct } from "@/lib/format";
import { NO_DATA, moneyText, timesText } from "./companyFormat";
import { LINK, SourceLink } from "./companyParts";
import { yieldRangeText } from "./DebtCard";
import { Pending } from "../equityParts";
import type { EquityList } from "@/types/equity";
import { InfoTip } from "../../InfoTip";
import type { CompanyView } from "./useCompanyView";

interface Item {
  label: string;
  /** null: todavía está llegando. */
  value: ReactNode;
  hint?: string;
}

const SHORT_GAP: Partial<Record<keyof typeof MULTIPLE_GAPS, string>> = { perdida: "con pérdida", "ebitda-negativo": "EBITDA negativo", "empresa-negativo": "valor empresa negativo", "patrimonio-negativo": "patrimonio negativo", "sin-ebitda": "sin EBITDA", participaciones: "no aplica" };

const roaOf = (accounts: CompanyAccounts) => buildBankMetrics(accounts)?.roaPct ?? null;

/** Contra qué se compara un múltiplo en el resumen. */
const MEDIAN_YEARS = 5;

function medianText(points: readonly MultiplePoint[], key: BandMultiple, decimals: number): string {
  const endISO = points.at(-1)?.date;
  if (!endISO) return "";
  const fromISO = windowStart(endISO, MEDIAN_YEARS);
  const band = bandOf(points, key, fromISO);
  if (!band) return "sin un año de historia";
  return `mediana ${coversWindow(band, fromISO) ? `de ${MEDIAN_YEARS} años` : `desde el ${formatDateAR(band.startISO)}`}: ${timesText(band.p50, decimals)}`;
}

function multipleItem(label: string, multiple: Multiple | undefined, key: BandMultiple, points: readonly MultiplePoint[], decimals = 1): Item {
  const hint = medianText(points, key, decimals);
  if (!multiple) return { label, value: null, hint };
  if (multiple.gap) return { label, value: <span title={MULTIPLE_GAPS[multiple.gap]}>—</span>, hint: [SHORT_GAP[multiple.gap] ?? NO_DATA, points.some((p) => p[key] !== null) && hint].filter(Boolean).join("; ") };
  return { label, value: timesText(multiple.value, decimals), hint };
}

/** La moneda en la que lleva sus cuentas una empresa de afuera. */
const CURRENCY_NAMES: Record<string, string> = {
  BRL: "reales",
  CAD: "dólares canadienses",
  CLP: "pesos chilenos",
  CNY: "yuanes",
  DKK: "coronas danesas",
  EUR: "euros",
  GBP: "libras",
  INR: "rupias",
  JPY: "yenes",
  KRW: "wones",
  MXN: "pesos mexicanos",
  SEK: "coronas suecas",
  TWD: "dólares taiwaneses",
};

/** Lo que vale la empresa en el mercado y lo que rinden sus ONs, al pie del precio. */
export function CompanyLine({ view, ccl }: { view: CompanyView; ccl: number | null }) {
  const { structure, bonds, isUs } = view;
  const range = bondYieldRange(bonds.rows, bonds.convention);
  const issuer = bonds.rows[0]?.item.issuer;
  const { onOpenIssuer } = bonds;
  const cap = structure?.marketCap ?? null;
  if (cap === null && !range) return null;
  return (
    <p className="mt-1 flex flex-wrap gap-x-4 text-[0.8125rem] text-[var(--ink-secondary)]">
      {structure && cap !== null && (
        <span>
          Valor de mercado <span className="tabular-nums text-[var(--ink-primary)]">{moneyText(cap, structure.base)}</span>
          {structure.base === "ARS" && ccl ? ` (${moneyText(cap / ccl, "USD")} al CCL)` : isUs ? ", al precio de Nueva York" : " al CCL"}
        </span>
      )}
      {range && (
        <span>
          {onOpenIssuer && issuer && hasIssuerSheet(issuer) ? (
            <button type="button" onClick={() => onOpenIssuer(issuer)} className={`cursor-pointer ${LINK}`}>
              TIR de sus ONs
            </button>
          ) : (
            "TIR de sus ONs"
          )}{" "}
          <span className="tabular-nums text-[var(--ink-primary)]">{yieldRangeText(range)}</span>, en dólares
        </span>
      )}
    </p>
  );
}

/** De dónde salen los números de una empresa de afuera de EE.UU. Va arriba de las solapas: cambia cómo se leen todos. */
export function ForeignSourceNote({ list, symbol, view }: { list: EquityList; symbol: string; view: CompanyView }) {
  if (!foreignCompanyOf(list, symbol)) return null;
  const check = view.company.data?.us?.foreign;
  return (
    <div className="mt-2 text-pretty text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
      Balances de Yahoo Finance, una fuente no oficial, controlados contra el {check ? <SourceLink href={check.url}>{`${check.form} al ${formatDateAR(check.closeISO)}`}</SourceLink> : "último balance anual"}.{" "}
      {check && check.currency !== "USD" && `La empresa lleva sus cuentas en ${CURRENCY_NAMES[check.currency] ?? check.currency}: acá van en dólares. `}
      {check && !check.isSharesChecked && "La cantidad de acciones no se pudo controlar. "}
      <InfoTip label="Cómo se controlan los balances">
        Cada renglón de Yahoo se compara con el balance anual más reciente que se puede leer de la SEC. El que no coincide, o no se puede comparar, queda sin dato. Los trimestres posteriores no tienen ese control.
        {check && check.currency !== "USD" && " Los resultados se pasan al dólar promedio del período y los saldos, al del cierre: las variaciones incluyen el movimiento de la moneda."}
      </InfoTip>
    </div>
  );
}

/** Cuatro cifras de la empresa, cada una contra su propia historia. La cuenta de cada una está en su solapa. */
export function CompanySummary({ view, points }: { view: CompanyView; points: readonly MultiplePoint[] }) {
  const { company, structure, accounts, isCovered, model } = view;
  if (!isCovered || (company.status === "error" && !company.data)) return null;
  const { data } = company;
  const before = accounts && asOfYearBefore(accounts);
  const against = (now: number | null | undefined, then: number | null | undefined, text: (v: number) => string): Pick<Item, "value" | "hint"> => ({
    value: !data ? null : now == null ? NO_DATA : text(now),
    hint: !data ? undefined : then == null ? "sin dato de un año antes" : `un año antes: ${text(then)}`,
  });
  const pct = (v: number) => formatPct(v, 1);
  const isReal = (structure?.base ?? accounts?.latest?.base) === "ARS";
  const roe: Item = { label: isReal ? "ROE real" : "ROE", ...against(accounts && returnOnEquityPct(accounts), before && returnOnEquityPct(before), pct) };
  const pe = multipleItem("P/E", structure?.multiples.pe, "pe", points);
  const pb = multipleItem("P/B", structure?.multiples.pb, "pb", points, 2);

  let shown: Item[];
  if (model === "banco") {
    // La mora sale del BCRA: de un banco de afuera no hay.
    const last: Item = data?.us
      ? { label: "ROA", ...against(accounts && roaOf(accounts), before && roaOf(before), pct) }
      : { label: "Mora del banco", ...against(data?.bank?.latest.irregularPct, data?.bank?.yearBefore?.irregularPct, pct) };
    shown = [pb, pe, roe, last];
  } else if (model === "aseguradora") {
    const equity = accounts && fundamentalYearBefore(accounts)?.equityOwners;
    shown = [pb, pe, roe, { label: "Patrimonio", ...against(accounts?.latest?.equityOwners, equity, (v) => moneyText(v, structure?.base ?? "USD")) }];
  } else if (model === "mercado") {
    shown = [pe, pb, roe, { label: "Margen operativo", ...against(marginPct(accounts?.latest ?? null, "operatingResult"), marginPct(accounts && fundamentalYearBefore(accounts), "operatingResult"), pct) }];
  } else if (model === "inmobiliaria") {
    const amount = (v: number) => moneyText(v, structure?.base ?? "ARS");
    shown = [pe, pb, roe, { label: "Deuda neta", ...against(accounts?.latest?.netDebt, accounts && fundamentalYearBefore(accounts)?.netDebt, amount) }];
  } else {
    const past = accounts && fundamentalYearBefore(accounts);
    // La de una argentina es la de la ficha de su emisor de ONs: en dólares del cierre.
    const [now, then] = data?.us ? [netDebtToEbitda(data.us.latest), past && netDebtToEbitda(past)] : [data?.credit?.latest?.netDebtToEbitda, data?.credit?.yearBefore?.netDebtToEbitda];
    shown = [pe, multipleItem("EV/EBITDA", structure?.multiples.evEbitda, "evEbitda", points), roe, { label: "Deuda neta / EBITDA", ...against(now, then, (v) => timesText(v, 2)) }];
  }
  return (
    <dl
      aria-label="Resumen de la empresa"
      className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--border-hairline)] shadow-[var(--shadow-card)] @4xl:grid-cols-4"
    >
      {shown.map(({ label, value, hint }) => (
        <div key={label} className="min-w-0 bg-[var(--surface-panel)] px-3.5 py-2.5">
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
