/**
 * Retornos de un papel por período, en la moneda que se elija. La cuenta es la de Cartera: los retornos de
 * cada rueda salen de `returnPanel.ts` y los períodos, de `performance.ts`. Acá se suma la rueda en curso,
 * que la historia todavía no tiene, y se dice por qué falta un número.
 *
 * Son retornos de precio si el panel trae precios, y totales si los trae ajustados por dividendos (`totalReturn.ts`).
 */
import { chain, isContinuous, periodBase } from "@/engine/portfolio/performance";
import { assetReturns, buildReturnPanel, convertReturns, pesosPer, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import { subArgSessions } from "@/lib/calendarAR";
import type { EquityPeriod, EquityReturns, PeriodReturn } from "@/types/equity";
import type { FeedKey, PortfolioHistoryResponse, ReturnCurrency } from "@/types/portfolio";

export type EquityCurrency = Exclude<ReturnCurrency, "OFFICIAL">;

export const EQUITY_PERIODS: ReadonlyArray<{ id: EquityPeriod; label: string; short: string }> = [
  { id: "DAY", label: "Día", short: "Día" },
  { id: "W1", label: "5 ruedas", short: "5 r." },
  { id: "M1", label: "1 mes", short: "1 m" },
  { id: "YTD", label: "En el año", short: "Año" },
  { id: "Y1", label: "12 meses", short: "12 m" },
];

export const EQUITY_CURRENCIES: ReadonlyArray<{ value: EquityCurrency; label: string; note: string }> = [
  { value: "ARS", label: "Pesos", note: "En pesos corrientes" },
  { value: "MEP", label: "MEP", note: "En dólares, al MEP de cada rueda" },
  { value: "CCL", label: "CCL", note: "En dólares, al contado con liquidación de cada rueda" },
  { value: "REAL", label: "Real", note: "En pesos de hoy, descontada la inflación (CER)" },
];

/** Precios y dólar de la rueda en curso, o de la última. */
export interface LiveSession {
  sessionISO: string;
  /** En pesos. null: el papel no operó en esa rueda. */
  prices: Partial<Record<FeedKey, number | null>>;
  mep: number | null;
  ccl: number | null;
  cer: number | null;
}

/** Un precio o un dólar en cero es un dato que falta. */
const known = (v: number | null | undefined): number | null =>
  v !== null && v !== undefined && Number.isFinite(v) && v > 0 ? v : null;

/**
 * La historia con la rueda en curso: agrega una fila o, si ya termina en esa rueda, la pisa con lo que se
 * sabe en vivo. No cambia la historia recibida.
 */
export function withLiveSession(history: PortfolioHistoryResponse, live: LiveSession): ReturnPanel {
  const { dates } = history;
  const last = dates.at(-1);
  if (last !== undefined && live.sessionISO < last) return buildReturnPanel(history);
  const isNew = live.sessionISO !== last;
  const put = (values: Array<number | null>, value: number | null | undefined): Array<number | null> => {
    const v = known(value);
    if (isNew) return [...values, v];
    return v === null ? values : [...values.slice(0, -1), v];
  };

  const prices: PortfolioHistoryResponse["prices"] = {};
  for (const [key, closes] of Object.entries(history.prices)) prices[key] = put(closes, live.prices[key as FeedKey]);
  const currency = { ...history.currency };
  const payments = { ...history.payments };
  for (const [key, price] of Object.entries(live.prices)) {
    if (key in prices || known(price) === null) continue;
    prices[key] = put(dates.map(() => null), price);
    currency[key] = "ARS";
    payments[key] = [];
  }

  return buildReturnPanel({
    ...history,
    dates: isNew ? [...dates, live.sessionISO] : dates,
    prices,
    currency,
    payments,
    fx: { mep: put(history.fx.mep, live.mep), ccl: put(history.fx.ccl, live.ccl), official: put(history.fx.official, null) },
    cer: put(history.cer, live.cer),
    rates: { plazoFijo: put(history.rates.plazoFijo, null), tamar: put(history.rates.tamar, null) },
  });
}

const none = (missing: NonNullable<PeriodReturn["missing"]>): PeriodReturn => ({ pct: null, baseDate: null, missing });

/** Pesos por unidad de la moneda tal como vienen, con huecos. null: en pesos no hace falta. */
export function rawScale({ history }: ReturnPanel, currency: EquityCurrency): ReadonlyArray<number | null> | null {
  return { ARS: null, MEP: history.fx.mep, CCL: history.fx.ccl, REAL: history.cer }[currency];
}

/** La variación de la fuente, contra el cierre oficial, llevada a la moneda por lo que esta se movió en la rueda. */
function dayReturn(panel: ReturnPanel, currency: EquityCurrency, dayPct: number | null): PeriodReturn {
  if (dayPct === null || !Number.isFinite(dayPct)) return none("notTraded");
  const { dates } = panel;
  const n = dates.length;
  const baseDate = n > 0 ? subArgSessions(dates[n - 1], 1) : null;
  const scale = rawScale(panel, currency);
  if (scale === null) return { pct: dayPct, baseDate, missing: null };
  // Con una rueda sin historia en el medio, el dólar juntaría dos días y la variación del papel, uno.
  if (n < 2 || dates[n - 2] !== baseDate) return none("noFx");
  const change = convertReturns([null, dayPct / 100], [1, 1], [scale[n - 2], scale[n - 1]], [true, true])[1];
  return change === null ? none("noFx") : { pct: change * 100, baseDate, missing: null };
}

const WEEK_SESSIONS = 5;

function baseIndex(dates: readonly string[], period: Exclude<EquityPeriod, "DAY">): number | null {
  if (period === "W1") return dates.length > WEEK_SESSIONS ? dates.length - 1 - WEEK_SESSIONS : null;
  const { index, isClipped } = periodBase(dates, period === "Y1" ? "1Y" : period === "M1" ? "1M" : "YTD");
  return isClipped ? null : index;
}

/** `dayPct`: variación de la rueda en pesos, en %, como la da la fuente. null: no operó. */
export function periodReturns(panel: ReturnPanel, key: FeedKey, currency: EquityCurrency, dayPct: number | null): EquityReturns {
  const { dates, history } = panel;
  const n = dates.length;
  const closes = history.prices[key] ?? [];
  const first = closes.findIndex((p) => p !== null);
  const latest = closes.findLastIndex((p) => p !== null);
  // Con un solo precio, el de hoy, no hay contra qué medir.
  const hasHistory = first >= 0 && first < n - 1;
  const returns = hasHistory ? assetReturns(panel, key, currency) : [];
  const raw = rawScale(panel, currency);
  const scale = raw && hasHistory ? pesosPer(panel, currency) : null;

  const since = (period: Exclude<EquityPeriod, "DAY">): PeriodReturn => {
    if (!hasHistory) return none("noHistory");
    const base = baseIndex(dates, period);
    if (base === null || first > base) return none("late");
    if (!isContinuous(closes, base)) return none("gaps");
    if (latest <= base) return none("notTraded");
    // Si no operó el día de la base, se mide desde su cierre anterior y con el dólar de ese día, como en Cartera.
    const from = closes.findLastIndex((p, i) => p !== null && i <= base);
    if (raw && scale && (scale[from] === null || raw[n - 1] === null)) return none("noFx");
    return { pct: chain(returns, base).at(-1)! * 100, baseDate: dates[from], missing: null };
  };
  return { DAY: dayReturn(panel, currency, dayPct), W1: since("W1"), M1: since("M1"), YTD: since("YTD"), Y1: since("Y1") };
}
