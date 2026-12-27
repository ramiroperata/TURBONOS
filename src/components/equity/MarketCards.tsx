"use client";

import type { LeftOutDividend, LeftOutReason } from "@/engine/equity/totalReturn";
import { EQUITY_CURRENCIES, EQUITY_PERIODS, type EquityCurrency } from "@/engine/equity/periodReturns";
import { yearRange, type PricePoint } from "@/engine/equity/priceSeries";
import { corporateActionsOf } from "@/lib/equity/catalog";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import type { EquityHistoryResponse, EquityList, EquityQuote, EquityReturns, EquityRow } from "@/types/equity";
import type { FeedKey, PriceAdjustment } from "@/types/portfolio";
import { DataTable, EmptyChart, Figures, MacroCard, type DataColumn, type Figure } from "../macro/parts";
import { HowItWorks } from "../macro/TrendBlock";
import { amountText, priceText } from "./EquityChart";
import { Pending, ReturnValue, volumeRatioText, type EquitySession, type HistoryStatus } from "./equityParts";
import type { PriceBasis } from "./useTotalReturn";

const NO_DATA = "sin dato";

// ---------------------------------------------------------------------------
// Retornos
// ---------------------------------------------------------------------------

type PeriodRow = (typeof EQUITY_PERIODS)[number];

const LEFT_OUT: Record<LeftOutReason, string> = {
  undated: "sin fecha ex confirmada",
  unread: "sin monto confirmado",
  noFx: "en dólares, sin MEP de ese día",
  noNotice: "sin aviso leído en la CNV",
};
const MAX_LISTED = 3;

/** Los pagos que faltan en el retorno, con su motivo: sin esto, el número pasaría por completo. */
function leftOutText(leftOut: readonly LeftOutDividend[]): string | null {
  if (leftOut.length === 0) return null;
  const listed = leftOut.slice(0, MAX_LISTED).map((d) => `${formatDateAR(d.date)} (${LEFT_OUT[d.reason]})`);
  const more = leftOut.length - listed.length;
  return `Hay pagos que no están sumados: ${listed.join(", ")}${more > 0 ? ` y ${more} más` : ""}.`;
}

export function ReturnsCard({
  returns,
  currency,
  status,
  basis,
  isCedear,
  leftOut,
  issue,
}: {
  returns: Record<EquityCurrency, EquityReturns> | null;
  currency: EquityCurrency;
  status: HistoryStatus;
  /** Lo que se está mostrando, que puede no ser lo elegido si faltan los dividendos. */
  basis: PriceBasis;
  isCedear: boolean;
  leftOut: readonly LeftOutDividend[];
  issue: string | null;
}) {
  const baseOf = (period: PeriodRow) => EQUITY_CURRENCIES.map((c) => returns?.[c.value][period.id].baseDate).find(Boolean) ?? null;
  const columns: DataColumn<PeriodRow>[] = [
    {
      key: "periodo",
      header: "Período",
      align: "left",
      cell: (p) => {
        const base = baseOf(p);
        return (
          <>
            {p.label}
            {base && <span className="block font-mono text-[0.6875rem] tabular-nums text-[var(--ink-secondary)]">{formatDateAR(base)}</span>}
          </>
        );
      },
    },
    ...EQUITY_CURRENCIES.map(({ value, label }) => {
      const isChosen = value === currency;
      return {
        key: value,
        header: (
          <span className={isChosen ? "font-semibold text-[var(--ink-primary)]" : undefined}>
            {label}
            {isChosen && <span className="sr-only"> (moneda elegida)</span>}
          </span>
        ),
        className: `!px-1.5 @md:!px-3 ${isChosen ? "bg-[var(--surface-subtle)] font-semibold" : ""}`,
        cell: (p: PeriodRow) => (returns ? <ReturnValue period={p.id} value={returns[value][p.id]} history={status} /> : status === "loading" ? <Pending /> : NO_DATA),
      };
    }),
  ];
  return (
    <MacroCard
      id="ficha-retornos"
      title={basis === "total" ? "Retorno total" : "Retorno del precio"}
      note="Debajo de cada período, el cierre contra el que se mide."
      issue={issue ?? leftOutText(leftOut)}
    >
      <DataTable caption="Retorno del papel por período, en pesos, dólar MEP, dólar CCL y descontada la inflación" columns={columns} rows={EQUITY_PERIODS} rowKey={(p) => p.id} />
      <HowItWorks>
        {basis === "price"
          ? "Solo el precio: no suma dividendos."
          : isCedear
            ? "Con los dividendos reinvertidos, antes de impuestos y comisiones: el precio de Nueva York en dólares, al CCL de los bonos de cada rueda. La columna CCL es el retorno en dólares de la acción de afuera. El del día es el del precio."
            : "Con los dividendos reinvertidos en su fecha ex, antes de impuestos."}{" "}
        Real descuenta la inflación con el CER.
      </HowItWorks>
    </MacroCard>
  );
}

// ---------------------------------------------------------------------------
// Splits y cambios de ratio
// ---------------------------------------------------------------------------

const times = (value: number) => formatNumberAR(value, Math.abs(value - Math.round(value)) < 0.005 ? 0 : 2);

/** "10 a 1" si se dividió, "1 a 10" si se agrupó. */
export const markOf = ({ factor }: PriceAdjustment) => (factor < 1 ? `${times(1 / factor)} a 1` : `1 a ${times(factor)}`);

/** El evento cargado que explica un ajuste. null: se dedujo del precio. */
function actionOf({ key, date, factor }: PriceAdjustment) {
  const action = corporateActionsOf(key).findLast((a) => a.date <= date);
  return action?.factor != null && Math.abs(action.factor / factor - 1) < 0.001 ? action : null;
}

function describeAdjustment(symbol: string, list: EquityList, adjustment: PriceAdjustment): string {
  const { date, factor } = adjustment;
  const action = actionOf(adjustment);
  const day = formatDateAR(date);
  const inferred = action ? "" : " Lo dedujimos del salto del precio.";
  const equals = `cada ${list === "cedears" ? "CEDEAR" : "acción"} de antes equivale a ${times(1 / factor)} de ahora`;
  const adjusted = `Los precios anteriores están ajustados.${inferred}`;
  if (action?.kind === "ratio" && action.ratio) {
    const { before, after } = action.ratio;
    const text = (r: typeof before) => `${times(r.cedears)}:${times(r.shares)}`;
    return `El CEDEAR de ${symbol} pasó de un ratio ${text(before)} a ${text(after)} el ${day}: ${equals}. ${adjusted}`;
  }
  if (action?.kind === "stock_dividend") return `${symbol} pagó un dividendo en acciones el ${day}: ${equals}. ${adjusted}`;
  if (list === "cedears") return `El CEDEAR de ${symbol} cambió de ratio o se dividió el ${day}: ${equals}. ${adjusted}`;
  if (factor > 1) return `${symbol} agrupó ${times(factor)} acciones en 1 el ${day}. ${adjusted}`;
  return `${symbol} dividió ${markOf(adjustment)} el ${day}. ${adjusted}`;
}

export function PriceNotes({ symbol, list, feedKey, adjustments, points, sessionISO }: { symbol: string; list: EquityList; feedKey: FeedKey; adjustments: readonly PriceAdjustment[]; points: readonly PricePoint[]; sessionISO: string }) {
  const start = points.find((p) => p.price !== null)?.date ?? null;
  const cut = start ? corporateActionsOf(feedKey).findLast((a) => a.factor === null && a.date <= sessionISO && a.date <= start) : undefined;
  return (
    <>
      {adjustments.map((a) => {
        const source = actionOf(a)?.source;
        return (
          <HowItWorks key={a.date}>
            {describeAdjustment(symbol, list, a)}
            {source && (
              <>
                {" "}
                Fuente:{" "}
                {source.url ? (
                  <a href={source.url} target="_blank" rel="noopener noreferrer" className="underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]">
                    {source.name}
                  </a>
                ) : (
                  source.name
                )}
                .
              </>
            )}
          </HowItWorks>
        );
      })}
      {cut && start && (
        <HowItWorks>
          La historia empieza el {formatDateAR(start)}: ese día el precio saltó por un evento que no pudimos identificar, y lo de antes no se puede comparar.
        </HowItWorks>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Rango de 12 meses
// ---------------------------------------------------------------------------

export function YearRangeCard({ points, currency, status }: { points: readonly PricePoint[]; currency: EquityCurrency; status: HistoryStatus }) {
  const range = yearRange(points);
  const last = points.findLast((p) => p.price !== null);
  const label = EQUITY_CURRENCIES.find((c) => c.value === currency)!;
  const start = points.find((p) => p.price !== null)?.date ?? null;
  const isShort = range !== null && start !== null && last !== undefined && Date.parse(last.date) - Date.parse(start) < 360 * 86_400_000;
  const note = `${currency === "REAL" ? "En pesos de hoy" : currency === "ARS" ? "En pesos" : `En dólares ${label.label}`}, con los cierres${isShort ? ` desde el ${formatDateAR(start)}, donde empieza la historia` : ""}.`;
  if (!range || !last || last.price === null || range.low.price === null || range.high.price === null) {
    return (
      <MacroCard id="ficha-rango" title="Rango de 12 meses" note={note}>
        <EmptyChart text={status === "loading" ? "Cargando la historia…" : status === "error" ? "No llegó la historia de precios." : "Sin historia de precios para medir el rango."} />
      </MacroCard>
    );
  }
  const [low, high, price] = [range.low.price, range.high.price, last.price];
  const share = high > low ? Math.min(1, Math.max(0, (price - low) / (high - low))) : 1;
  const fromLowPct = (price / low - 1) * 100;
  const isHigh = !/[1-9]/.test(formatPct(range.fromHighPct, 1));
  const isLow = !/[1-9]/.test(formatPct(fromLowPct, 1));
  const end = (name: string, point: PricePoint, align: string) => (
    <div className={`min-w-0 ${align}`}>
      <dt className="text-[0.8125rem] text-[var(--ink-secondary)]">{name}</dt>
      <dd>
        <span className="text-lg font-semibold tabular-nums text-[var(--ink-primary)]">{priceText(point.price, currency)}</span>
        <span className="block font-mono text-xs tabular-nums text-[var(--ink-secondary)]">{formatDateAR(point.date)}</span>
      </dd>
    </div>
  );
  return (
    <MacroCard id="ficha-rango" title="Rango de 12 meses" note={note}>
      <dl className="flex justify-between gap-4">
        {end("Mínimo", range.low, "")}
        {end("Máximo", range.high, "text-right")}
      </dl>
      <div aria-hidden className="relative mx-1.5 mt-4 h-1.5 rounded-full bg-[var(--surface-muted)]">
        <span
          className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--surface-panel)] bg-[var(--data-series-1)]"
          style={{ left: `${share * 100}%` }}
        />
      </div>
      <p className="mt-4 text-pretty text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
        Último: <span className="font-semibold tabular-nums text-[var(--ink-primary)]">{priceText(price, currency)}</span>
        {isHigh ? ", el máximo del período" : `, ${formatPct(Math.abs(range.fromHighPct), 1)} por debajo del máximo`}
        {isLow ? (isHigh ? "" : ", que es el mínimo del período") : ` y ${formatPct(fromLowPct, 1)} por encima del mínimo`}.
      </p>
    </MacroCard>
  );
}

// ---------------------------------------------------------------------------
// Liquidez
// ---------------------------------------------------------------------------

const ratioText = (ratio: number) => `${volumeRatioText(ratio)} veces`;

export function LiquidityCard({ row, quote, history, session, className }: { row: EquityRow | null; quote: EquityQuote | null; history: EquityHistoryResponse | null; session: EquitySession; className?: string }) {
  const normal = row ? (history?.normal[row.key] ?? null) : null;
  const side = (label: string, price: number | null, size: number | null): Figure => ({
    label,
    value: price === null ? NO_DATA : priceText(price, "ARS"),
    hint: price === null || size === null ? undefined : `${formatNumberAR(size, 0)} papeles`,
  });
  const book: Figure[] = session.isOpen
    ? [
        side("Punta de compra", row?.bid ?? null, quote?.bidSize ?? null),
        side("Punta de venta", row?.ask ?? null, quote?.askSize ?? null),
        { label: "Diferencia entre puntas", value: row?.spreadPct == null ? NO_DATA : formatPct(row.spreadPct, 2), hint: "sobre el punto medio" },
      ]
    : [{ label: "Puntas", value: NO_DATA, hint: "con la rueda cerrada no hay" }];
  const items: Figure[] = [
    {
      label: "Operado en la rueda",
      value: row?.turnoverArs === 0 ? "No operó" : amountText(row?.turnoverUsd ?? null),
      hint: row?.turnoverArs ? `${amountText(row.turnoverArs, "$")} en pesos` : undefined,
    },
    {
      label: "Rueda normal",
      value: amountText(row?.normalUsd ?? null),
      hint: normal ? `mediana de las últimas ${normal.sessions} ruedas` : "sin historia de lo operado",
    },
    {
      label: "Contra lo normal",
      value: row?.volumeRatio == null ? NO_DATA : ratioText(row.volumeRatio),
      hint: session.isOpen ? "para esta altura de la rueda" : "con la rueda completa",
    },
    { label: "Ruedas en que operó", value: normal ? `${normal.traded} de ${normal.sessions}` : NO_DATA },
    { label: "Operaciones", value: row?.operations == null ? NO_DATA : formatNumberAR(row.operations, 0), hint: row?.priceDate ? `rueda del ${formatDateAR(row.priceDate)}` : undefined },
    ...book,
  ];
  return (
    <MacroCard id="ficha-liquidez" title="Liquidez" note="Cuánto se opera y a qué precio se puede entrar y salir. Los dólares, al CCL." className={className}>
      <Figures items={items} />
      {row?.isThin && <HowItWorks>Opera poco: el precio puede ser viejo, y comprar o vender puede correrlo.</HowItWorks>}
    </MacroCard>
  );
}

/** El dólar que sale del papel y cuánto se opera, en pocos números. El detalle va en la solapa de ejecución. */
export function MarketGlanceCard({ row, ccl, ratio, hasImplied, why, session, className }: { row: EquityRow | null; ccl: number | null; ratio: string | null; hasImplied: boolean; why?: string; session: EquitySession; className?: string }) {
  const items: Figure[] = [
    ...(ratio ? [{ label: "Ratio", value: ratio, hint: "CEDEARs por acción" }] : []),
    ...(hasImplied
      ? [
          {
            label: "Dólar implícito",
            value: row?.implied ? priceText(row.implied.implied, "ARS") : NO_DATA,
            hint: row?.implied?.gapPct != null ? `${formatPct(row.implied.gapPct, 2, true)} contra el CCL de los bonos` : ccl === null ? "falta el CCL" : why,
          },
        ]
      : []),
    { label: "Operado en la rueda", value: row?.turnoverArs === 0 ? "No operó" : amountText(row?.turnoverUsd ?? null), hint: row?.volumeRatio == null ? undefined : `${ratioText(row.volumeRatio)} lo normal` },
    { label: "Rueda normal", value: amountText(row?.normalUsd ?? null), hint: row?.normalUsd == null ? "sin historia de lo operado" : "mediana de los últimos meses" },
    { label: "Diferencia entre puntas", value: row?.spreadPct == null || !session.isOpen ? NO_DATA : formatPct(row.spreadPct, 2), hint: session.isOpen ? undefined : "con la rueda cerrada no hay" },
  ];
  return (
    <MacroCard id="ficha-mercado" title={hasImplied ? "Dólar implícito y liquidez" : "Liquidez"} note="Los montos, en dólares al CCL." className={className}>
      <Figures items={items} />
      {row?.isThin && <HowItWorks>Opera poco: el precio puede ser viejo, y comprar o vender puede correrlo.</HowItWorks>}
    </MacroCard>
  );
}
