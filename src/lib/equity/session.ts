/** Provisorio: se reemplaza por las funciones del mismo nombre de `calendarAR.ts` cuando estén en esta rama. */
import { getSessionElapsedAR, marketCloseMinutesAR, MARKET_CLOSE_MINUTES_AR, MARKET_OPEN_MINUTES_AR, type MarketSessionAR } from "@/lib/calendarAR";

export function equityCloseMinutesAR(isoDate: string): number | null {
  const close = marketCloseMinutesAR(isoDate);
  return close === MARKET_CLOSE_MINUTES_AR && isoDate >= "2026-11-02" ? 18 * 60 : close;
}

const localParts = (now: Date) => {
  const ba = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  return { iso: ba.toISOString().slice(0, 10), minutes: ba.getUTCHours() * 60 + ba.getUTCMinutes() };
};

export function getEquitySessionAR(now: Date): MarketSessionAR {
  const { iso, minutes } = localParts(now);
  const close = equityCloseMinutesAR(iso);
  return close !== null && minutes >= MARKET_OPEN_MINUTES_AR && minutes < close ? "OPEN" : "CLOSED";
}

export function getEquitySessionElapsedAR(now: Date): number {
  const { iso, minutes } = localParts(now);
  const close = equityCloseMinutesAR(iso);
  if (close === null || getEquitySessionAR(now) === "CLOSED") return getSessionElapsedAR(now);
  return (minutes - MARKET_OPEN_MINUTES_AR) / (close - MARKET_OPEN_MINUTES_AR);
}
