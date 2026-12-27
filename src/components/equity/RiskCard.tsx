"use client";

import { useMemo, useState } from "react";
import { format, parseISO, subMonths } from "date-fns";
import { measuredLevels, referencePoints } from "@/engine/equity/chartSeries";
import type { EquityCurrency } from "@/engine/equity/periodReturns";
import type { PricePoint } from "@/engine/equity/priceSeries";
import { embiSensitivity, MIN_WEEKS, pathRisk, riskWarning, weeklyBeta, type LevelPoint } from "@/engine/equity/riskProfile";
import type { ReturnPanel } from "@/engine/portfolio/returnPanel";
import { marketBasket, SPY_SYMBOL } from "@/lib/equity/references";
import { useCountryRisk, useEquityReference, useUsHistory } from "@/lib/equity/useCompany";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import type { EquityList } from "@/types/equity";
import type { ResearchSeries } from "@/types/research";
import { EmptyChart, Figures, MacroCard, Segmented, SourceIssue, type Figure } from "../macro/parts";
import { HowItWorks } from "../macro/TrendBlock";
import type { HistoryStatus } from "./equityParts";
import type { PriceBasis } from "./useTotalReturn";

type Window = "1A" | "3A" | "MAX";
const WINDOWS: ReadonlyArray<{ value: Window; label: string; months: number | null }> = [
  { value: "1A", label: "12 meses", months: 12 },
  { value: "3A", label: "3 años", months: 36 },
  { value: "MAX", label: "Todo", months: null },
];

const CURRENCY_TEXT: Record<EquityCurrency, string> = { ARS: "en pesos", MEP: "en dólares MEP", CCL: "en dólares CCL", REAL: "sin la inflación" };
const NO_DATA = "sin dato";

const NO_LEVELS: LevelPoint[] = [];
const levelsOf = (series: ResearchSeries): LevelPoint[] => series.dates.map((date, i) => ({ date, value: series.values[i] }));
const pct = (fraction: number, decimals = 1) => formatPct(fraction * 100, decimals);
const fit = (rSquared: number | null, weeks: number) => `${rSquared === null ? "" : `R² ${formatNumberAR(rSquared, 2)}, `}${weeks} semanas`;
const tooShort = (weeks: number) => `muestra insuficiente: ${weeks} ${weeks === 1 ? "semana" : "semanas"}, y hacen falta ${MIN_WEEKS}`;

/** Cuánto se mueve el papel, cuánto llegó a caer y cuánto acompaña al mercado y al riesgo país. */
export function RiskCard({
  list,
  symbol,
  panel,
  points,
  pointsCcl,
  currency,
  basis,
  isThin,
  us,
  usStatus,
  status,
  className,
}: {
  list: EquityList;
  symbol: string;
  /** Las ruedas, el dólar y el CER con que se miden los precios. */
  panel: ReturnPanel | null;
  /** En la moneda elegida, con o sin dividendos según `basis`. */
  points: readonly PricePoint[];
  pointsCcl: readonly PricePoint[];
  currency: EquityCurrency;
  basis: PriceBasis;
  isThin: boolean;
  /** De un CEDEAR, el papel de Nueva York en dólares. */
  us: ResearchSeries | null;
  usStatus: "loading" | "ready" | "missing";
  status: HistoryStatus;
  className?: string;
}) {
  const [period, setPeriod] = useState<Window>("MAX");
  const isLocal = list === "stocks";
  const basket = marketBasket(symbol);
  const reference = useEquityReference(isLocal ? basket.keys : null);
  const spy = useUsHistory(isLocal || symbol === SPY_SYMBOL ? null : SPY_SYMBOL);
  const embi = useCountryRisk();

  const last = points.findLast((p) => p.price !== null)?.date ?? null;
  const months = WINDOWS.find((w) => w.value === period)!.months;
  const from = months === null || last === null ? undefined : format(subMonths(parseISO(last), months), "yyyy-MM-dd");

  const own = useMemo(() => (panel ? measuredLevels(panel, points, currency) : NO_LEVELS), [panel, points, currency]);
  const path = useMemo(() => pathRisk(own, from), [own, from]);
  // Todo se mide en el mismo período, el que dice la tarjeta: la referencia puede tener más historia que el papel.
  const start = path.startISO ?? from;
  const market = useMemo(() => {
    if (!isLocal) {
      const series = spy.data?.series[0];
      return us && series ? weeklyBeta(levelsOf(us), levelsOf(series), start) : null;
    }
    const values = basis === "total" ? reference.data?.total : reference.data?.price;
    return panel && reference.data && values ? weeklyBeta(own, measuredLevels(panel, referencePoints(panel, { dates: reference.data.dates, values }, currency), currency), start) : null;
  }, [isLocal, spy.data, us, basis, reference.data, panel, own, currency, start]);
  const country = useMemo(
    () => (embi.data && panel ? embiSensitivity(measuredLevels(panel, pointsCcl, "CCL"), embi.data.points.map(([date, value]) => ({ date, value })), start) : null),
    [embi.data, panel, pointsCcl, start]
  );

  const title = "Riesgo";
  const controls = <Segmented label="Período del riesgo" options={WINDOWS} value={period} onChange={setPeriod} />;
  if (path.sessions === 0) {
    return (
      <MacroCard id="ficha-riesgo" title={title} note="Cuánto se mueve y con qué." className={className}>
        <EmptyChart text={status === "loading" ? "Cargando la historia…" : status === "error" ? "No llegó la historia de precios." : "Sin historia de precios para medir el riesgo."} />
      </MacroCard>
    );
  }

  // Las ruedas con precio y sin el dólar de ese día: no entran en ninguna cuenta.
  const withoutFx = path.startISO === null ? 0 : own.filter((p, i) => p.date >= path.startISO! && p.value === null && points[i].price !== null).length;
  const lastLevel = embi.data?.points.at(-1);
  const missingDividends = isLocal && basis === "total" && (reference.data?.leftOut ?? []).filter((d) => !start || d >= start).length;

  const isWaitingMarket = isLocal ? reference.status === "loading" : usStatus === "loading" || spy.status === "loading";
  const marketName = isLocal ? "la canasta local" : "SPY, en dólares";
  const betaFigure: Figure = {
    label: isLocal ? "Beta contra el mercado local" : "Beta contra el S&P 500",
    value: symbol === SPY_SYMBOL ? formatNumberAR(1, 2) : market?.beta != null ? formatNumberAR(market.beta, 2) : isWaitingMarket && !market ? "…" : NO_DATA,
    hint:
      symbol === SPY_SYMBOL
        ? "es la referencia"
        : market === null
          ? isWaitingMarket
            ? undefined
            : `no llegó ${isLocal ? "la canasta" : "el precio en dólares"}`
          : market.beta === null
            ? tooShort(market.weeksCount)
            : `${marketName}; ${fit(market.rSquared, market.weeksCount)}`,
    help: (
      <>
        Cuánto se movió el papel por cada 1% de la referencia, semana a semana.{" "}
        {isLocal
          ? `La referencia es una canasta de ${basket.detail}, no el Merval: el S&P Merval dejó de calcularse el 16/10/2026, el MSCI Merval empezó el 19/10/2026 con otra base y ninguna fuente gratuita trae su historia.`
          : "Se miden la acción y SPY en Nueva York, en dólares y con dividendos, sin importar la moneda elegida."}
        {missingDividends ? ` A la canasta le ${missingDividends === 1 ? "falta 1 pago sin confirmar" : `faltan ${missingDividends} pagos sin confirmar`}.` : ""}
      </>
    ),
  };
  const embiFigure: Figure = {
    label: "Si el riesgo país sube 10%",
    value:
      country?.elasticity != null && country.stdError !== null
        ? `${formatPct(country.elasticity, 1, true)} ± ${formatNumberAR(country.stdError, 1)}`
        : embi.status === "loading"
          ? "…"
          : NO_DATA,
    hint: country === null ? (embi.status === "loading" ? undefined : "no llegó el riesgo país") : country.elasticity === null ? tooShort(country.weeksCount) : `en dólares CCL; ${fit(country.rSquared, country.weeksCount)}`,
    help: (
      <>
        Cuánto cambió el papel en promedio las semanas en que el EMBI subió 10%
        {lastLevel ? ` (hoy, de ${formatNumberAR(lastLevel[1], 0)} a ${formatNumberAR(lastLevel[1] * 1.1, 0)} puntos)` : ""}, más o menos su error estándar.
      </>
    ),
  };
  const fall = path.maxDrawdown;
  const items: Figure[] = [
    {
      label: "Volatilidad anual",
      value: path.volatility === null ? NO_DATA : pct(path.volatility),
      hint: path.volatility === null ? `muestra insuficiente: ${path.volatilitySessions} ruedas, y hacen falta 20` : `${CURRENCY_TEXT[currency]}, ${formatNumberAR(path.volatilitySessions, 0)} ruedas`,
      help: (
        <>
          Cuánto varía el papel de una rueda a otra, llevado a un año. Más alta, más se mueve, para arriba o para abajo.
          {withoutFx > 0 && ` En ${withoutFx} ${withoutFx === 1 ? "rueda falta" : "ruedas falta"} ${currency === "REAL" ? "el CER" : "el dólar"} de ese día: no se completan ni se miden.`}
        </>
      ),
    },
    {
      label: "Peor caída",
      value: fall ? pct(fall.depth) : "Sin caídas",
      hint: fall
        ? `del ${formatDateAR(fall.peakDate)} al ${formatDateAR(fall.troughDate)}; ${fall.recoveryDate ? `recuperó el ${formatDateAR(fall.recoveryDate)}` : "todavía no recuperó"}`
        : undefined,
      help: "La baja más grande desde un máximo hasta el mínimo que le siguió, y si después volvió a ese máximo.",
    },
    betaFigure,
    embiFigure,
  ];
  const warning = riskWarning(isThin);

  return (
    <MacroCard
      id="ficha-riesgo"
      title={title}
      note={`Del ${formatDateAR(path.startISO!)} al ${formatDateAR(path.endISO!)}, ${basis === "total" ? "con dividendos" : "solo con el precio"}.`}
      controls={controls}
      className={className}
    >
      <Figures items={items} />
      {warning && <SourceIssue text={warning} />}
      <HowItWorks>
        Es lo que pasó: no anticipa lo que viene. R² dice qué parte de los movimientos explica la referencia: cerca de 0, casi nada; cerca de 1, casi todo.
      </HowItWorks>
    </MacroCard>
  );
}
