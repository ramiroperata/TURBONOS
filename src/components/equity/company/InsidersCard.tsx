"use client";

import Link from "next/link";
import { filterInsiderTrades, isInsidersFeedStale, totalBySide, type InsiderSideTotal } from "@/engine/insidersEngine";
import type { Loaded } from "@/lib/equity/useCompany";
import { formatDateAR, formatMoney, formatNumberAR } from "@/lib/format";
import type { InsidersApiResponse, InsiderTrade } from "@/types/insiders";
import { EmptyChart, Figures, MacroCard } from "../../macro/parts";
import { amountText } from "../EquityChart";
import { plural, RetryNotice } from "../equityParts";
import { SourceLink, TEXT_BUTTON } from "./companyParts";

const SHOWN = 5;

const sideText = ({ count, usd, withoutUsd }: InsiderSideTotal) => (count === 0 ? "ninguna" : count > withoutUsd ? amountText(usd) : "sin monto en dólares");
const sideHint = ({ count, withoutUsd }: InsiderSideTotal) =>
  count === 0 ? undefined : `${plural(count, "operación", "operaciones")}${withoutUsd > 0 && withoutUsd < count ? `, ${withoutUsd} sin sumar` : ""}`;

function valueOf({ isSuspect, valueUsd, shares, price }: InsiderTrade): string {
  if (isSuspect) return "sin verificar";
  return valueUsd === null ? formatMoney(shares * price, "ARS", false, 0) : amountText(valueUsd);
}

/** Compras y ventas de directores, ejecutivos y grandes accionistas informadas a la SEC. */
export function InsidersCard({
  code,
  insiders,
  sessionISO,
  onOpenAll,
  className,
}: {
  /** Código en Nueva York. */
  code: string;
  insiders: Loaded<InsidersApiResponse>;
  sessionISO: string;
  /** Dentro de la app cambia de sección; afuera, es un enlace. */
  onOpenAll?: () => void;
  className?: string;
}) {
  const { data, status, refresh } = insiders;
  const trades = data ? filterInsiderTrades(data.trades, { ticker: code, side: null, query: "", sinceISO: null }) : [];
  const all = "Ver todas en Insiders";
  return (
    <MacroCard
      id="ficha-insiders"
      title="Insiders"
      note={data ? `Compras y ventas de quienes la dirigen o tienen más del 10%, informadas a la SEC desde el ${formatDateAR(data.windowStart)}.` : "Compras y ventas de quienes la dirigen, informadas a la SEC."}
      issue={data && isInsidersFeedStale(data.generatedAt, sessionISO) ? `La lectura es del ${formatDateAR(data.generatedAt.slice(0, 10))}: puede faltar lo último.` : null}
      className={className}
    >
      {!data && status === "error" && <RetryNotice text="No responde la lectura de insiders." onRetry={refresh} />}
      {!data && status === "loading" && (
        <p role="status" className="text-[0.8125rem] text-[var(--ink-secondary)]">
          Leyendo los formularios…
        </p>
      )}
      {data && trades.length === 0 && <EmptyChart text="Sin compras ni ventas en el período." />}
      {trades.length > 0 && (
        <>
          <Figures
            items={(["COMPRA", "VENTA"] as const).map((side) => {
              const total = totalBySide(trades, side);
              return { label: side === "COMPRA" ? "Compras" : "Ventas", value: sideText(total), hint: sideHint(total) };
            })}
          />
          <ul className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
            {trades.slice(0, SHOWN).map((t) => (
              <li key={t.id} className="flex items-baseline justify-between gap-3 py-2 text-[0.8125rem]">
                <span className="min-w-0">
                  <span className="block text-[var(--ink-primary)]">
                    <SourceLink href={t.secUrl}>{t.person}</SourceLink>
                  </span>
                  <span className="block text-xs leading-snug text-[var(--ink-secondary)]">
                    {[t.roles.join(", ") || "cargo sin dato", t.isPlanned ? "plan automático" : null].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className={`block font-mono tabular-nums ${t.side === "COMPRA" ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}`}>
                    {t.side === "COMPRA" ? "Compra" : "Venta"} {valueOf(t)}
                  </span>
                  <span className="block font-mono text-xs tabular-nums text-[var(--ink-secondary)]">
                    {formatDateAR(t.tradeDate)} · {formatNumberAR(t.shares, 0)} {t.securityKind === "ADR" ? "ADR" : "acciones"}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {data &&
        (onOpenAll ? (
          <button type="button" onClick={onOpenAll} className={`${TEXT_BUTTON} mt-1 self-start`}>
            {all}
          </button>
        ) : (
          <Link href="/?view=equity&sec=insiders" className={`${TEXT_BUTTON} mt-1 self-start`}>
            {all}
          </Link>
        ))}
    </MacroCard>
  );
}
