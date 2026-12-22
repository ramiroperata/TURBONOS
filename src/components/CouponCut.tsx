"use client";

import { Scissors } from "lucide-react";
import { useTodayISO } from "@/lib/useTodayISO";
import {
  computeCouponCut,
  legStatusLabel,
  type CouponCutInfo,
} from "@/engine/couponCutEngine";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import type {
  BondCatalogItem,
  BondValuation,
  CouponCutFlow,
  ProjectedCashFlow,
} from "@/types/turbonos";

// Cache por objeto bono + fecha: la tabla re-renderiza en cada tick de precios.
const cache = new WeakMap<BondCatalogItem, { date: string; info: CouponCutInfo | null }>();

/** Flujos proyectados de la valuación, incluidos los ex-cupón con pago pendiente. */
export function allProjectedFlows(valuation: BondValuation): ProjectedCashFlow[] {
  return [...valuation.projectedFlows, ...(valuation.exCouponFlows ?? [])];
}

function getCachedCouponCut(
  bond: BondCatalogItem,
  today: string,
  projectedFlows?: ProjectedCashFlow[]
): CouponCutInfo | null {
  const hit = cache.get(bond);
  if (hit && hit.date === today && (hit.info?.amountPer100 != null || !projectedFlows)) {
    return hit.info;
  }
  const info = computeCouponCut(bond, today, { projectedFlows });
  cache.set(bond, { date: today, info });
  return info;
}

function amountText(info: CouponCutInfo): string {
  if (info.amountPer100 === null || info.amountCurrency === null) return "monto variable";
  const cur = info.amountCurrency === "USD" ? "USD" : "$";
  const parts: string[] = [];
  if (info.interestPer100 !== null && info.interestPer100 > 0)
    parts.push(`renta ${formatNumberAR(info.interestPer100, 2)}`);
  if (info.amortizationPer100 !== null && info.amortizationPer100 > 0)
    parts.push(`amort. ${formatNumberAR(info.amortizationPer100, 2)}`);
  const detail = parts.length > 1 ? ` (${parts.join(" + ")})` : "";
  return `${info.amountIsProjected ? "≈ " : ""}${cur} ${formatNumberAR(info.amountPer100, 2)} c/100 VN${detail}`;
}

function lagText(info: CouponCutInfo): string {
  const { kind, days, isDefault } = info.recordLag;
  if (isDefault || (kind === "bdays" && days === 1)) return "el día hábil anterior al pago";
  if (kind === "calendar" && days === 1) return "el día corrido anterior al pago contractual";
  return kind === "calendar"
    ? `${days} días corridos antes del pago contractual`
    : `${days} días hábiles antes del pago`;
}

export function couponCutTooltip(info: CouponCutInfo): string {
  const what = info.includesAmortization ? "el pago" : "el cupón";
  return [
    `Pago ${formatDateAR(info.paymentDate)} · registro ${formatDateAR(info.recordDate)} · ${amountText(info)}`,
    `24 hs: ${legStatusLabel(info.h24.status, info.includesAmortization)} (cobra ${what} si comprás hasta el ${formatDateAR(info.h24.lastCumTradeDate)})`,
    `CI: ${legStatusLabel(info.ci.status, info.includesAmortization)} (cobra ${what} si comprás hasta el ${formatDateAR(info.ci.lastCumTradeDate)})`,
  ].join("\n");
}

function cutFlowAmount(f: CouponCutFlow): string {
  if (f.total === null || f.currency === null) return "monto sin proyectar";
  return `${f.isProjected ? "≈ " : ""}${f.currency === "USD" ? "USD" : "$"} ${formatNumberAR(f.total, 2)} c/100 VN`;
}

/** Tooltip de los flujos afectados: registro, pago y monto excluido. */
export function cutFlowsTooltip(flows: CouponCutFlow[]): string {
  return flows
    .map(
      (f) =>
        `Registro ${formatDateAR(f.recordDate)} · pago ${formatDateAR(f.adjustedPaymentDate)} · excluido ${cutFlowAmount(f)}`
    )
    .join("\n");
}

const BADGE_BASE =
  "inline-flex items-center gap-0.5 whitespace-nowrap rounded border px-1 py-0.5 font-mono text-[10px] font-semibold";

/** Badge de estado de corte: "Corta hoy (24h ex)" o "Ex-cupón". */
export function CouponCutoffBadge({
  kind,
  title,
}: {
  kind: "cuts_today" | "ex_both";
  title?: string;
}) {
  const cls =
    kind === "cuts_today"
      ? "border-[var(--signal-neg)] bg-[var(--signal-neg-soft)] text-[var(--signal-neg)]"
      : "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]";
  return (
    <span title={title} className={`${BADGE_BASE} ${cls}`}>
      <Scissors className="h-2.5 w-2.5" aria-hidden />
      {kind === "cuts_today" ? "Corta hoy (24h ex)" : "Ex-cupón"}
    </span>
  );
}

/**
 * Chip compacto para tablas y encabezados: corte de hoy, ex-cupón o corte cercano.
 * No muestra nada si el corte está lejos.
 */
export function CouponCutBadge({ valuation }: { valuation: BondValuation }) {
  const today = useTodayISO();
  const cutoff = valuation.couponCutoff;
  if (cutoff?.status === "CUTS_TODAY_IN_CI") {
    return <CouponCutoffBadge kind="cuts_today" title={cutFlowsTooltip(cutoff.cutFlows)} />;
  }
  if (cutoff?.status === "EX_COUPON_BOTH") {
    return <CouponCutoffBadge kind="ex_both" title={cutFlowsTooltip(cutoff.cutFlows)} />;
  }
  if (today === null) return null;
  const info = getCachedCouponCut(valuation.bond, today, allProjectedFlows(valuation));
  if (!info || info.phase !== "soon") return null;
  return (
    <span
      title={couponCutTooltip(info)}
      className={`${BADGE_BASE} border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]`}
    >
      <Scissors className="h-2.5 w-2.5" aria-hidden />
      {info.bdaysToRecord === 1 ? "Corta mañana" : `Corta en ${info.bdaysToRecord}d`}
    </span>
  );
}

function StatusPill({ status, amort }: { status: "cum" | "ex"; amort: boolean }) {
  return (
    <span
      className={`inline-flex rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
        status === "cum"
          ? "border-[var(--signal-pos)] bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]"
          : "border-[var(--signal-neg)] bg-[var(--signal-neg-soft)] text-[var(--signal-neg)]"
      }`}
    >
      {legStatusLabel(status, amort)}
    </span>
  );
}

/** Tarjeta de detalle: estado del próximo pago por plazo de liquidación. */
export function CouponCutCard({
  valuation,
  className = "",
}: {
  valuation: BondValuation;
  className?: string;
}) {
  const today = useTodayISO();
  if (today === null) return null;
  const info = getCachedCouponCut(valuation.bond, today, allProjectedFlows(valuation));
  if (!info) return null;
  const amort = info.includesAmortization;
  const what = amort ? "el pago" : "el cupón";
  const highlight = info.phase === "split" || info.phase === "ex_pending" || info.phase === "soon";
  const isToday = info.tradeDate === today;
  const dayRef = isToday ? "hoy" : `la próxima rueda (${formatDateAR(info.tradeDate)})`;

  let headline: string;
  if (info.phase === "split") {
    headline = `Ojo: ${dayRef} CI todavía cobra ${what}, 24 hs ya opera ex. La diferencia de precio entre plazos incluye ${amountText(info)}.`;
  } else if (info.phase === "ex_pending") {
    headline = `CI y 24 hs ya operan ex: quien compra ${dayRef} no cobra ${what} del ${formatDateAR(info.paymentDate)}.`;
  } else if (info.phase === "soon") {
    headline = `Corte en ${info.bdaysToRecord} ${info.bdaysToRecord === 1 ? "día hábil" : "días hábiles"}: para cobrar, comprá en 24 hs hasta el ${formatDateAR(info.h24.lastCumTradeDate)} o en CI hasta el ${formatDateAR(info.ci.lastCumTradeDate)}.`;
  } else {
    headline = `Ambos plazos operan con ${amort ? "pago" : "cupón"}. Faltan ${info.bdaysToRecord} días hábiles para el registro.`;
  }

  return (
    <section
      id="coupon-cut-card"
      className={`rounded-xl border p-3 ${
        info.phase === "split"
          ? "border-[var(--signal-neg)] bg-[var(--signal-neg-soft)]"
          : highlight
            ? "border-[var(--signal-warn)] bg-[var(--signal-warn-soft)]"
            : "border-[var(--border-hairline)] bg-[var(--surface-panel)]"
      } ${className}`}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
          <Scissors className="h-3.5 w-3.5" aria-hidden />
          Corte de {amort ? "pago" : "cupón"}
        </h3>
        <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
          Pago {formatDateAR(info.paymentDate)}
          {info.paymentDate !== info.contractualDate && ` (contractual ${formatDateAR(info.contractualDate)})`}
          {" · "}
          {amountText(info)}
        </span>
      </div>
      <p className="mb-2 text-[11px] text-[var(--ink-primary)]">{headline}</p>
      <table className="w-full text-[11px]">
        <thead>
          <tr className="text-left text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">
            <th className="py-1 pr-2 font-semibold">Plazo</th>
            <th className="py-1 pr-2 font-semibold">Liquida</th>
            <th className="py-1 pr-2 font-semibold">{isToday ? "Hoy" : formatDateAR(info.tradeDate)}</th>
            <th className="py-1 font-semibold">Último día para comprar con {amort ? "pago" : "cupón"}</th>
          </tr>
        </thead>
        <tbody className="font-mono">
          <tr className="border-t border-[var(--border-hairline)]">
            <td className="py-1.5 pr-2 font-semibold text-[var(--ink-primary)]">CI (T+0)</td>
            <td className="py-1.5 pr-2 text-[var(--ink-secondary)]">{formatDateAR(info.ci.settlementDate)}</td>
            <td className="py-1.5 pr-2"><StatusPill status={info.ci.status} amort={amort} /></td>
            <td className="py-1.5 text-[var(--ink-secondary)]">{formatDateAR(info.ci.lastCumTradeDate)}</td>
          </tr>
          <tr className="border-t border-[var(--border-hairline)]">
            <td className="py-1.5 pr-2 font-semibold text-[var(--ink-primary)]">24 hs (T+1)</td>
            <td className="py-1.5 pr-2 text-[var(--ink-secondary)]">{formatDateAR(info.h24.settlementDate)}</td>
            <td className="py-1.5 pr-2"><StatusPill status={info.h24.status} amort={amort} /></td>
            <td className="py-1.5 text-[var(--ink-secondary)]">{formatDateAR(info.h24.lastCumTradeDate)}</td>
          </tr>
        </tbody>
      </table>
      <p className="mt-2 text-[10px] text-[var(--ink-muted)]">
        Cobra quien tiene los títulos acreditados al cierre de la fecha de registro ({formatDateAR(info.recordDate)},{" "}
        {lagText(info)}). CI liquida en el día y 24 hs al día hábil siguiente, por eso el día de registro CI
        todavía cobra y 24 hs no.
      </p>
    </section>
  );
}

/** Lista de cortes dentro de los próximos hábiles, con estado CI / 24 hs. */
export function UpcomingCouponCutsPanel({
  items,
  onSelectBond,
  windowBdays,
}: {
  items: Array<{ info: CouponCutInfo; quoteTicker: string }>;
  onSelectBond?: (ticker: string) => void;
  windowBdays: number;
}) {
  return (
    <div
      id="upcoming-coupon-cuts"
      className="surface-card rounded-xl border p-4 sm:p-5"
    >
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-bold tracking-tight text-[var(--ink-primary)]">
          <Scissors className="h-4 w-4" aria-hidden />
          Próximos cortes de cupón
        </h2>
        <p className="text-[11px] text-[var(--ink-muted)]">
          Registro dentro de {windowBdays} días hábiles · el día de registro CI todavía cobra y 24 hs ya opera ex
        </p>
      </div>
      {items.length === 0 ? (
        <p className="py-3 text-xs text-[var(--ink-muted)]">Ningún bono del catálogo corta cupón en los próximos {windowBdays} días hábiles.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-[11px]">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">
                <th className="py-1.5 pr-2 font-semibold">Bono</th>
                <th className="py-1.5 pr-2 font-semibold">Registro</th>
                <th className="py-1.5 pr-2 font-semibold">Pago</th>
                <th className="py-1.5 pr-2 text-right font-semibold">Monto c/100 VN</th>
                <th className="py-1.5 pr-2 font-semibold">CI hoy</th>
                <th className="py-1.5 pr-2 font-semibold">24 hs hoy</th>
                <th className="py-1.5 font-semibold">Último día con cupón (24 hs / CI)</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {items.map(({ info, quoteTicker }) => (
                <tr
                  key={info.ticker}
                  onClick={() => onSelectBond?.(info.ticker)}
                  className={`border-t border-[var(--border-hairline)] ${onSelectBond ? "cursor-pointer hover:bg-[var(--surface-subtle)]" : ""} ${
                    info.phase === "split" ? "bg-[var(--signal-neg-soft)]" : ""
                  }`}
                >
                  <td className="py-1.5 pr-2 font-bold text-[var(--ink-primary)]">{quoteTicker}</td>
                  <td className="py-1.5 pr-2 text-[var(--ink-secondary)]">
                    {formatDateAR(info.recordDate)}
                    <span className="ml-1 text-[var(--ink-muted)]">
                      {info.bdaysToRecord > 0 ? `(${info.bdaysToRecord}d)` : info.bdaysToRecord === 0 ? "(hoy)" : ""}
                    </span>
                  </td>
                  <td className="py-1.5 pr-2 text-[var(--ink-secondary)]">{formatDateAR(info.paymentDate)}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums text-[var(--ink-secondary)]">
                    {info.amountPer100 !== null && info.amountCurrency
                      ? `${info.amountIsProjected ? "≈ " : ""}${info.amountCurrency === "USD" ? "USD" : "$"} ${formatNumberAR(info.amountPer100, 2)}`
                      : "variable"}
                  </td>
                  <td className="py-1.5 pr-2"><StatusPill status={info.ci.status} amort={info.includesAmortization} /></td>
                  <td className="py-1.5 pr-2"><StatusPill status={info.h24.status} amort={info.includesAmortization} /></td>
                  <td className="py-1.5 text-[var(--ink-secondary)]">
                    {info.phase === "split" || info.phase === "ex_pending"
                      ? info.ci.status === "cum"
                        ? `24 hs: ya pasó · CI: hoy`
                        : "Ambos ya pasaron"
                      : `${formatDateAR(info.h24.lastCumTradeDate)} / ${formatDateAR(info.ci.lastCumTradeDate)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
