"use client";

import { Info } from "lucide-react";
import { ratioNotices, type RatioNotice } from "@/engine/equity/ratioNotices";
import { CORPORATE_ACTIONS } from "@/lib/equity/catalog";
import { CEDEAR_RATIOS } from "@/lib/equity/cedears";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import type { CedearRatio } from "@/types/equityData";

/** "20:1": veinte CEDEARs hacen una acción. */
export const ratioText = ({ cedears, shares }: CedearRatio) => `${formatNumberAR(cedears, 0)}:${formatNumberAR(shares, 0)}`;

/** Qué cambia, desde cuándo y qué le pasa a quien lo tiene. */
export function noticeText({ symbol, kind, date, from, to, factor, isUpcoming }: RatioNotice): string {
  const day = formatDateAR(date);
  const what =
    from && to
      ? `${symbol} ${isUpcoming ? "pasa" : "pasó"} de ratio ${ratioText(from)} a ${ratioText(to)} el ${day}.`
      : kind === "split"
        ? `${symbol} ${isUpcoming ? "tiene" : "tuvo"} un split el ${day}.`
        : `${symbol} ${isUpcoming ? "cambia" : "cambió"} el ${day}.`;
  if (factor === null) return what;
  if (factor === 1) return `${what} Compensa un split de la acción: el precio en pesos no salta.`;
  const times = Math.max(factor, 1 / factor);
  const n = formatNumberAR(times, Math.abs(times - Math.round(times)) < 1e-6 ? 0 : 2);
  const [price, units] = factor < 1 ? ["dividió", `por cada CEDEAR quedan ${n}`] : ["multiplicó", `cada ${n} CEDEARs queda uno`];
  return `${what} El precio ${isUpcoming ? `se va a ${factor < 1 ? "dividir" : "multiplicar"}` : `se ${price}`} por ${n} y ${units}: el valor de la tenencia no cambia.`;
}

/** Los cambios de ratio que vienen y los del último mes, contra la rueda de los precios. Sin ninguno no ocupa lugar. */
export function RatioNotices({ sessionISO, symbol }: { sessionISO: string; symbol?: string }) {
  const notices = ratioNotices(CORPORATE_ACTIONS, CEDEAR_RATIOS, sessionISO).filter((n) => symbol === undefined || n.symbol === symbol);
  if (notices.length === 0) return null;
  return (
    <ul className="space-y-1 rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5 text-[0.8125rem] leading-snug text-[var(--ink-primary)]">
      {notices.map((notice) => (
        <li key={`${notice.symbol} ${notice.date}`} className="flex items-start gap-2">
          <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" />
          <span>{noticeText(notice)}</span>
        </li>
      ))}
    </ul>
  );
}
