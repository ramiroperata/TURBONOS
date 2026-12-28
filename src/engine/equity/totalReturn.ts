/**
 * Retorno total de una acción o un CEDEAR: el precio más lo que pagó, reinvertido.
 *
 * Todo sale de una serie de precios ajustada por dividendos: con ella, los retornos por período (`periodReturns.ts`),
 * el gráfico (`priceSeries.ts`) y las cuatro monedas usan la misma cuenta que el precio solo. En una acción se arma
 * con los avisos de la CNV, y en un CEDEAR, con el precio ajustado en dólares de Nueva York y el CCL de cada rueda.
 */
import { carryForward, nativeReturns, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import type { DividendGap, DividendNotice } from "@/types/equityData";
import type { FeedKey, HistoryPayment } from "@/types/portfolio";

/** Un pago que entra en el retorno total. */
export interface CountedDividend extends HistoryPayment {
  amount: number;
  notice: DividendNotice;
}

/** Por qué un pago no entra. `undated`: sin fecha ex. `unread`: sin monto confirmado. `noFx`: en dólares, sin MEP ese día. `noNotice`: lo informa Yahoo y no encontramos el aviso. */
export type LeftOutReason = "undated" | "unread" | "noFx" | "noNotice";

export interface LeftOutDividend {
  /** La fecha que se sepa: ex, de registro, de pago o del aviso. */
  date: string;
  reason: LeftOutReason;
}

export interface StockDividends {
  counted: CountedDividend[];
  leftOut: LeftOutDividend[];
}

const bestDate = (n: DividendNotice) => n.exDate ?? n.recordDate ?? n.paymentDate ?? n.filedDate;

/**
 * Los pagos de una acción en pesos por acción de hoy. Solo entran los verificados y con fecha ex: sin ella, el precio
 * baja un día y el pago aparecería en otro. Uno en dólares se pasa al MEP de su fecha ex. `perShare`: por cuánto se
 * multiplica un importe de una fecha para llevarlo a acciones de hoy.
 */
export function stockDividends(
  panel: ReturnPanel,
  dividends: { notices: readonly DividendNotice[]; gaps: readonly DividendGap[] },
  perShare: (dateISO: string) => number
): StockDividends {
  const { dates, history } = panel;
  const [first, last] = [dates[0] ?? "", dates.at(-1) ?? ""];
  const isInside = (date: string) => date > first && date <= last;
  const counted: CountedDividend[] = [];
  const leftOut: LeftOutDividend[] = [];
  for (const notice of dividends.notices) {
    const date = bestDate(notice);
    if (!isInside(date)) continue;
    if (notice.status !== "verified" || notice.amountPerShare === null) {
      leftOut.push({ date, reason: "unread" });
    } else if (notice.exDate === null || !notice.exDateVerified) {
      leftOut.push({ date, reason: "undated" });
    } else {
      const rate = notice.currency === "ARS" ? 1 : (history.fx.mep[dates.indexOf(notice.exDate)] ?? null);
      if (rate === null) leftOut.push({ date, reason: "noFx" });
      else counted.push({ date: notice.exDate, amount: notice.amountPerShare * rate * perShare(notice.exDate), notice });
    }
  }
  for (const { exDate } of dividends.gaps) if (isInside(exDate)) leftOut.push({ date: exDate, reason: "noNotice" });
  return { counted, leftOut: leftOut.sort((a, b) => b.date.localeCompare(a.date)) };
}

export interface YearDividends {
  count: number;
  /** En pesos de cada fecha, por acción de hoy. */
  paid: number;
  /** Pagos sin contar: falta confirmar el monto o la fecha. */
  leftOut: number;
}

/** Lo que pagó una acción en los 12 meses hasta `sessionISO`. */
export function yearDividends(panel: ReturnPanel, dividends: Parameters<typeof stockDividends>[1], perShare: (dateISO: string) => number, sessionISO: string): YearDividends {
  const since = `${Number(sessionISO.slice(0, 4)) - 1}${sessionISO.slice(4)}`;
  const { counted, leftOut } = stockDividends(panel, dividends, perShare);
  const inYear = counted.filter((d) => d.date > since);
  return { count: inYear.length, paid: inYear.reduce((sum, d) => sum + d.amount, 0), leftOut: leftOut.filter((d) => d.date > since).length };
}

const withCloses = (panel: ReturnPanel, key: FeedKey, closes: Array<number | null>): ReturnPanel => ({
  ...panel,
  history: { ...panel.history, prices: { ...panel.history.prices, [key]: closes }, payments: { ...panel.history.payments, [key]: [] } },
});

/**
 * El panel con los precios de una acción ajustados por lo que pagó: el último es el de mercado y cada uno anterior baja
 * en la proporción de los pagos siguientes. Los retornos son los de `returnPanel.ts`, con los pagos adentro.
 */
export function stockTotalReturnPanel(panel: ReturnPanel, key: FeedKey, payments: readonly HistoryPayment[]): ReturnPanel {
  const closes = panel.history.prices[key];
  if (!closes || payments.length === 0) return panel;
  const returns = nativeReturns({ ...panel, history: { ...panel.history, payments: { ...panel.history.payments, [key]: [...payments] } } }, key);
  const adjusted: Array<number | null> = closes.map(() => null);
  let next: number | null = null;
  for (let i = closes.length - 1; i >= 0; i--) {
    const close = closes[i];
    if (close === null) continue;
    adjusted[i] = next ?? close;
    const r = returns[i];
    next = r === null ? null : adjusted[i]! / (1 + r);
  }
  return withCloses(panel, key, adjusted);
}

/** Precio de una acción en Nueva York ajustado por dividendos y splits, en dólares. Solo importa el cociente entre fechas. */
export interface UsAdjustedSeries {
  dates: readonly string[];
  values: readonly number[];
}

/**
 * El panel con el CEDEAR valuado como la acción de Nueva York con dividendos, al CCL de cada rueda, y llevado al
 * precio de hoy del CEDEAR. No usa el ajuste en pesos de Yahoo: pasa todos los dividendos a un solo dólar.
 *
 * Una rueda sin precio en Nueva York o sin CCL queda vacía. `liveUsd`: último precio de afuera, para la rueda que la
 * serie todavía no tiene. null: no hay ninguna rueda en común.
 */
export function cedearTotalReturnPanel(panel: ReturnPanel, key: FeedKey, series: UsAdjustedSeries, liveUsd: number | null): ReturnPanel | null {
  const { dates, history } = panel;
  const usd = new Map(series.dates.map((d, i) => [d, series.values[i]]));
  const [lastPanel, lastSeries] = [dates.at(-1), series.dates.at(-1)];
  if (lastPanel !== undefined && lastSeries !== undefined && lastSeries < lastPanel && liveUsd !== null && liveUsd > 0) usd.set(lastPanel, liveUsd);
  const inPesos = dates.map((date, i) => {
    const [price, ccl] = [usd.get(date) ?? null, history.fx.ccl[i]];
    return price === null || ccl === null || !(ccl > 0) ? null : price * ccl;
  });
  const local = carryForward(history.prices[key] ?? []).at(-1) ?? null;
  const end = inPesos.findLast((p) => p !== null) ?? null;
  if (end === null) return null;
  const scale = local === null ? 1 : local / end;
  return withCloses(panel, key, inPesos.map((p) => (p === null ? null : p * scale)));
}

/**
 * La variación del día con el dividendo adentro. `dayPct` es la del precio, en %, y `last`, el precio de la rueda:
 * de ahí sale el cierre anterior. Fuera de una fecha ex devuelve lo mismo.
 */
export function dayTotalPct(dayPct: number, last: number, paid: number): number {
  const previous = last / (1 + dayPct / 100);
  return previous > 0 ? dayPct + (paid / previous) * 100 : dayPct;
}

/**
 * El precio sin los dividendos adentro, a partir de la serie que los reinvierte: deshace hacia atrás el ajuste de cada
 * fecha ex, (cierre anterior − dividendo) / cierre anterior. `dividends` va en dólares por acción de hoy.
 */
export function priceWithoutDividends(series: UsAdjustedSeries, dividends: ReadonlyArray<{ date: string; amount: number }>): number[] {
  const paid = new Map<string, number>();
  for (const { date, amount } of dividends) {
    const session = series.dates.find((d) => d >= date);
    if (session) paid.set(session, (paid.get(session) ?? 0) + amount);
  }
  const prices = [...series.values];
  let factor = 1;
  for (let i = prices.length - 2; i >= 0; i--) {
    const dividend = paid.get(series.dates[i + 1]) ?? 0;
    prices[i] = series.values[i] / factor + dividend;
    factor = series.values[i] / prices[i];
  }
  return prices;
}
