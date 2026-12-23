"use client";

import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { ActivityCard } from "@/components/macro/ActivityCard";
import { AgendaCard } from "@/components/macro/AgendaCard";
import { BandCard, FuturesVsBandCard, type FuturesOrigin } from "@/components/macro/BandCard";
import { BankDollarsCard } from "@/components/macro/BankDollarsCard";
import { BondImpactTopic, type MacroPortfolio } from "@/components/macro/BondImpactTopic";
import { CountryRiskCard } from "@/components/macro/CountryRiskCard";
import { DivisionsCard, InflationCard } from "@/components/macro/InflationCard";
import { MacroSkeleton } from "@/components/macro/MacroSkeleton";
import { OverviewPanel } from "@/components/macro/OverviewPanel";
import { DivisionMomentumCard, MomentumCard } from "@/components/macro/MomentumCard";
import { MoneyMixCard } from "@/components/macro/MoneyMixCard";
import { NetReservesBreakdownCard, NetReservesCard } from "@/components/macro/NetReservesCard";
import { SourceIssue } from "@/components/macro/parts";
import { PesosCard, PesosFactsCard } from "@/components/macro/PesosCard";
import { PurchasesCard } from "@/components/macro/PurchasesCard";
import { ReactionCards } from "@/components/macro/ReactionCards";
import { RealRateCard } from "@/components/macro/RealRateCard";
import { ReservesBridgeCard } from "@/components/macro/ReservesBridgeCard";
import { seriesRowId, type MacroTopicId } from "@/components/macro/sections";
import { SeriesCard } from "@/components/macro/SeriesCard";
import { SurprisesCard } from "@/components/macro/SurprisesCard";
import { TopicPage } from "@/components/macro/TopicPage";
import { TradeCard, TradeMonthCard } from "@/components/macro/TradeCard";
import type { ShockContext } from "@/engine/bondShocks";
import { createGlobalFromRem, valuateCatalog, type DiscountCurveResolver } from "@/engine/dcfEngine";
import { buildAgenda } from "@/engine/macro/agenda";
import { buildInflationPath, compareFuturesWithBand, createBandProjector, type BandInflation } from "@/engine/macro/bandProjection";
import { boardPoints, describeSourceIssue, listSeriesStatus } from "@/engine/macro/boardStatus";
import { buildBondImpact, defaultInputs, toShock, typicalMoves } from "@/engine/macro/bondImpact";
import { buildBandRows } from "@/engine/macro/chartRows";
import { buildExpectations } from "@/engine/macro/expectations";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import { readNetReserves } from "@/engine/macro/netReserves";
import { buildMarketRows, OVERVIEW_SERIES, type CaucionQuote, type LiveFx } from "@/engine/macro/overview";
import { buildPanels } from "@/engine/macro/panels";
import { lastOnOrBefore, oneYearBefore, withNewer } from "@/engine/macro/points";
import { latestSurprises } from "@/engine/macro/surprise";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDateTimeAR, formatDayMonth, formatMonthName } from "@/lib/macro/formatMacro";
import { useMacroBoard } from "@/lib/macro/useMacroBoard";
import type { MacroBoardResponse, MacroPoint } from "@/types/macro";
import type {
  BondCatalogItem,
  CaucionRates,
  MarketHistoryPoint,
  MarketQuote,
  QuoteQuality,
  RemDefaults,
  RofexFutureQuote,
  UsdPriceBasis,
} from "@/types/turbonos";

type InflationPath = ReadonlyArray<{ month: string; inflationMonthlyPct: number }>;

/** Lo que hace falta para valuar cada bono con lo que descuenta el mercado. */
export interface BondMarket {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  quality: Record<string, QuoteQuality>;
  /** Sendero de inflación, TAMAR y dólar que está en los precios. */
  rem: RemDefaults;
  curve: DiscountCurveResolver;
  usdPriceBasis: UsdPriceBasis;
}

/** Qué tema está abierto. Sin tema se ve el monitoreo general. */
export interface MacroPlace {
  topic: MacroTopicId;
  /** Tarjeta o serie que se buscaba, para dejarla a la vista. */
  cardId: string | null;
  /** Cambia con cada pedido: elegir dos veces lo mismo vuelve a llevar ahí. */
  nonce: number;
}

export interface MacroViewProps {
  todayISO: string;
  futures: readonly RofexFutureQuote[];
  futuresDate: string;
  futuresOrigin: FuturesOrigin;
  /** Inflación por mes que descuentan los bonos. null si los precios todavía no alcanzan para medirla. */
  marketInflation: InflationPath | null;
  remInflation: InflationPath;
  /** Tasas de caución. null mientras cargan. */
  caucion: CaucionRates | null;
  /** Riesgo país estimado con los Globales en vivo. */
  liveCountryRiskBps: number | null;
  /** El último riesgo país publicado: la barra de arriba lo consulta más seguido que las series. */
  publishedRisk: MacroPoint | null;
  fx: LiveFx;
  /** Cierres guardados del MEP, el CCL y la caución. */
  marketHistory: readonly MarketHistoryPoint[];
  /** Rueda de los precios de bonos, y si sigue abierta. */
  session: { date: string; open: boolean };
  /** Curva de Lecaps y desde qué liquidación se cuentan sus días. null si faltan precios. */
  fixedCurve: { discountAt: (days: number, dateISO: string) => number; untilDays: number } | null;
  settlementISO: string;
  bondMarket: BondMarket;
  portfolio: MacroPortfolio;
  onOpenPortfolio: () => void;
  place: MacroPlace | null;
  onOpen: (topic: MacroTopicId, cardId?: string) => void;
  onBack: () => void;
}

export function MacroView(props: MacroViewProps) {
  const { board, error, isLoading, refresh } = useMacroBoard();
  if (!board) {
    return error ? (
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-6">
        <h2 className="text-lg font-medium text-[var(--ink-primary)]">No hay datos macro para mostrar</h2>
        <SourceIssue text={error} />
        <button
          type="button"
          onClick={refresh}
          disabled={isLoading}
          className="accent-solid mt-4 min-h-9 cursor-pointer rounded-lg px-4 text-sm font-semibold disabled:opacity-60"
        >
          {isLoading ? "Probando…" : "Probar de nuevo"}
        </button>
      </div>
    ) : (
      <MacroSkeleton />
    );
  }
  return <MacroBoard {...props} board={board} error={error} isLoading={isLoading} onRefresh={refresh} />;
}

/** Meses de la tabla de expectativas: los que cubre el REM. */
const EXPECTATION_MONTHS = 6;

/** La caución más corta con cotización, con su fecha y su fuente. */
function readCaucion(rates: CaucionRates | null): CaucionQuote | null {
  if (!rates?.shortest) return null;
  const { days, tna, date } = rates.shortest;
  const source = rates.source === "iol" ? "IOL" : "ArgentinaDatos";
  return { days, tna, when: date ? `${formatDayMonth(date)}, ${source}` : source, date };
}

/** "la inflación que descuentan los bonos: 1,6% en diciembre y 2,1% en enero" */
function describeAssumptions(assumptions: readonly BandInflation[]): string | null {
  const expected = assumptions.filter((a) => a.source !== "IPC");
  if (expected.length === 0) return null;
  const fromMarket = expected.every((a) => a.source === "mercado");
  const average = expected.reduce((sum, a) => sum + a.pct, 0) / expected.length;
  const who = fromMarket ? "la inflación que descuentan los bonos" : expected.some((a) => a.source === "mercado") ? "la inflación de los bonos y, donde falta, la del REM" : "la inflación que espera el REM";
  const range =
    expected.length === 1
      ? `en ${formatMonthName(expected[0].month)}`
      : `por mes en promedio, de ${formatMonthName(expected[0].month)} a ${formatMonthName(expected[expected.length - 1].month)}`;
  return `${who}: ${formatNumberAR(average, 1)}% ${range}`;
}

function MacroBoard({
  board,
  error,
  isLoading,
  onRefresh,
  todayISO,
  futures,
  futuresDate,
  futuresOrigin,
  marketInflation,
  remInflation,
  caucion,
  liveCountryRiskBps,
  publishedRisk,
  fx,
  marketHistory,
  session: priceSession,
  fixedCurve,
  settlementISO,
  bondMarket,
  portfolio,
  onOpenPortfolio,
  place,
  onOpen,
  onBack,
}: MacroViewProps & { board: MacroBoardResponse; error: string | null; isLoading: boolean; onRefresh: () => void }) {
  const series = useMemo(() => {
    const points = boardPoints(board);
    return { ...points, "riesgo-pais": withNewer(points["riesgo-pais"], publishedRisk) };
  }, [board, publishedRisk]);
  const statuses = useMemo(() => listSeriesStatus(board, todayISO), [board, todayISO]);
  // La estimación en vivo vale hasta que se publica el riesgo país de esa misma rueda.
  const session = priceSession.date;
  const liveRiskBps = session > (series["riesgo-pais"].at(-1)?.[0] ?? "") ? liveCountryRiskBps : null;
  const shortTerm = useMemo(() => readCaucion(caucion), [caucion]);
  const market = useMemo(
    () =>
      buildMarketRows({
        series,
        todayISO,
        calendar: board.calendar.events,
        session: { date: priceSession.date, open: priceSession.open },
        fx,
        history: marketHistory,
        caucion: shortTerm,
        liveCountryRiskBps: liveRiskBps,
      }),
    [series, todayISO, board.calendar, priceSession.date, priceSession.open, fx, marketHistory, shortTerm, liveRiskBps]
  );
  // Este mes y el que viene: más adelante casi no hay pronósticos y la lista se hace larga.
  const agendaUntil = endOfMonthISO(shiftMonth(todayISO.slice(0, 7), 1));
  const agenda = useMemo(
    () => buildAgenda({ events: board.calendar.events, series, marketInflation, fromISO: todayISO, untilISO: agendaUntil }),
    [board.calendar, series, marketInflation, todayISO, agendaUntil]
  );

  const { band, futureRows, assumptionText, alternative } = useMemo(() => {
    const bandInput = { floor: series["banda-piso"], ceiling: series["banda-techo"] };
    const published = series["inflacion-mensual"];
    const band = createBandProjector({
      ...bandInput,
      inflationFor: buildInflationPath({ published, market: marketInflation, rem: remInflation }),
    });
    const lastClose = series["dolar-oficial"].at(-1)?.[0] ?? todayISO;
    const upcoming = futures.filter((f) => f.maturityDate > lastClose);
    if (!band) return { band, futureRows: [], assumptionText: null, alternative: null };

    const futureRows = compareFuturesWithBand(upcoming, band);
    const last = futureRows.at(-1);
    const assumptions = last ? band.assumptions(last.maturityDate) : [];
    // La misma cuenta con el REM, para ver cuánto pesa el supuesto.
    const remBand = createBandProjector({ ...bandInput, inflationFor: buildInflationPath({ published, market: null, rem: remInflation }) });
    const withRem = last && assumptions.some((a) => a.source === "mercado") ? remBand?.at(last.maturityDate) : null;
    return {
      band,
      futureRows,
      assumptionText: describeAssumptions(assumptions),
      alternative: last && withRem ? { ceiling: withRem.ceiling, roomPct: (withRem.ceiling / last.price - 1) * 100 } : null,
    };
  }, [series, futures, marketInflation, remInflation, todayISO]);

  const netReserves = useMemo(() => readNetReserves(series), [series]);
  const nextTemplate = board.calendar.events.find(
    (e) => e.release === "planilla-reservas" && e.period > (netReserves?.official.date.slice(0, 7) ?? "") && e.date >= todayISO
  );
  const expectations = useMemo(
    () =>
      buildExpectations({
        fromMonth: todayISO.slice(0, 7),
        months: EXPECTATION_MONTHS,
        series,
        marketInflation,
        futures,
        settlementISO,
        curve: fixedCurve,
        inflationFor: buildInflationPath({ published: series["inflacion-mensual"], market: marketInflation, rem: remInflation }),
      }),
    [todayISO, series, marketInflation, futures, settlementISO, fixedCurve, remInflation]
  );
  const panels = useMemo(
    () => buildPanels({ series, todayISO, calendar: board.calendar.events, band, futures: futureRows, liveCountryRiskBps: liveRiskBps }),
    [series, todayISO, board.calendar, band, futureRows, liveRiskBps]
  );
  const latest = useMemo(() => latestSurprises(series), [series]);

  // Del dato a los bonos: se valúan con lo que descuenta el mercado, no con el escenario que haya editado cada uno.
  const lastIpcMonth = series["inflacion-mensual"].at(-1)?.[0].slice(0, 7);
  const nextIpcMonth = shiftMonth(lastIpcMonth ?? todayISO.slice(0, 7), lastIpcMonth ? 1 : -1);
  const impactContext = useMemo<ShockContext>(
    () => ({
      rem: bondMarket.rem,
      globalScenario: { ...createGlobalFromRem(bondMarket.rem), discountCurveMode: "market_curve" },
      valuationDateISO: session,
    }),
    [bondMarket.rem, session]
  );
  const bondValuations = useMemo(
    () =>
      valuateCatalog({
        catalog: bondMarket.catalog,
        rem: bondMarket.rem,
        globalScenario: impactContext.globalScenario,
        overridesByTicker: {},
        quotes: bondMarket.quotes,
        priceMode: "mid",
        valuationDateISO: session,
        usdPriceBasis: bondMarket.usdPriceBasis,
        discountCurve: bondMarket.curve,
        quoteQualityByTicker: bondMarket.quality,
      }).filter((v) => v.projectedFlows.length > 0),
    [bondMarket, impactContext, session]
  );
  const typical = useMemo(() => typicalMoves(series), [series]);
  const typicalInputs = useMemo(() => defaultInputs(typical), [typical]);
  const typicalImpact = useMemo(
    () => buildBondImpact({ valuations: bondValuations, shock: toShock(typicalInputs, nextIpcMonth), ctx: impactContext, currency: "ARS" }),
    [bondValuations, typicalInputs, nextIpcMonth, impactContext]
  );
  const bandRows = useMemo(() => {
    const lastClose = lastOnOrBefore(series["dolar-oficial"], todayISO)?.[0];
    if (!band || !lastClose) return [];
    return buildBandRows({
      official: series["dolar-oficial"],
      ceiling: series["banda-techo"],
      band,
      futures: futures.filter((f) => f.maturityDate > lastClose),
      fromISO: oneYearBefore(todayISO),
    });
  }, [series, band, futures, todayISO]);

  // Un tema se abre desde arriba, y al volver el monitoreo general queda donde estaba.
  const overviewScroll = useRef<number | null>(null);
  const cardId = place?.cardId ?? null;
  const nonce = place?.nonce ?? 0;
  const isOpen = place !== null;
  useLayoutEffect(() => {
    if (!isOpen) {
      if (overviewScroll.current === null) return;
      document.getElementById("macro-general-titulo")?.focus({ preventScroll: true });
      window.scrollTo(0, overviewScroll.current);
      return;
    }
    document.getElementById("macro-tema-titulo")?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    const card = cardId ? document.getElementById(cardId) : null;
    if (card && card.getBoundingClientRect().top > window.innerHeight * 0.6) card.scrollIntoView({ block: "start" });
  }, [isOpen, cardId, nonce]);
  const open = (topic: MacroTopicId, card?: string) => {
    if (!isOpen) overviewScroll.current = window.scrollY;
    onOpen(topic, card);
  };

  const openSeriesId = statuses.find((s) => seriesRowId(s.def.id) === cardId)?.def.id ?? null;
  const staleNotice = error ? `${error} Seguimos mostrando lo consultado el ${formatDateTimeAR(board.updatedAt)}.` : null;
  const wide = "@4xl:col-span-7";
  const narrow = "@4xl:col-span-5";
  const full = "@4xl:col-span-12";

  const renderTopic: Record<MacroTopicId, () => ReactNode> = {
    proximos: () => (
      <>
        <AgendaCard items={agenda} calendar={board.calendar} todayISO={todayISO} untilISO={agendaUntil} className={wide} />
        <SurprisesCard
          series={series}
          issue={describeSourceIssue(board, ["inflacion-mensual", "ipc-nucleo", "exportaciones", "importaciones", "rem-inflacion"])}
          className={narrow}
        />
      </>
    ),
    bonos: () => (
      <>
        <BondImpactTopic
          valuations={bondValuations}
          ctx={impactContext}
          session={priceSession}
          nextIpcMonth={nextIpcMonth}
          expected={{
            rem: series["rem-inflacion"].find(([date]) => date === endOfMonthISO(nextIpcMonth))?.[1] ?? null,
            market: marketInflation?.find((m) => m.month === nextIpcMonth)?.inflationMonthlyPct ?? null,
          }}
          typical={typical}
          defaults={typicalInputs}
          portfolio={portfolio}
          onOpenPortfolio={onOpenPortfolio}
        />
        <ReactionCards series={series} issue={describeSourceIssue(board, ["inflacion-mensual", "rem-inflacion"])} />
      </>
    ),
    dolar: () => (
      <>
        <BandCard
          series={series}
          band={band}
          futures={futures}
          todayISO={todayISO}
          issue={describeSourceIssue(board, ["dolar-oficial", "banda-techo", "banda-piso", "inflacion-mensual"])}
          className={wide}
        />
        <FuturesVsBandCard
          rows={futureRows}
          lastPublished={band?.lastPublished ?? null}
          futuresDate={futuresDate}
          futuresOrigin={futuresOrigin}
          assumptionText={assumptionText}
          alternative={alternative}
          issue={describeSourceIssue(board, ["banda-techo", "banda-piso", "inflacion-mensual"])}
          className={narrow}
        />
      </>
    ),
    reservas: () => (
      <>
        <NetReservesCard
          reading={netReserves}
          nextTemplate={nextTemplate ?? null}
          issue={describeSourceIssue(board, ["reservas-netas", "reservas", "encajes-dolares", "tesoro-dolares", "dolar-oficial", "yuan"])}
          className={wide}
        />
        <NetReservesBreakdownCard reading={netReserves} issue={describeSourceIssue(board, ["reservas-netas"])} className={narrow} />
        <ReservesBridgeCard
          series={series}
          issue={describeSourceIssue(board, [
            "reservas",
            "compras-bcra",
            "reservas-organismos",
            "reservas-sector-publico",
            "reservas-encajes",
            "reservas-otras",
          ])}
          className={wide}
        />
        <PurchasesCard points={series["compras-bcra"]} issue={describeSourceIssue(board, ["compras-bcra"])} className={narrow} />
      </>
    ),
    liquidez: () => (
      <>
        <PesosCard
          series={series}
          caucion={shortTerm}
          issue={describeSourceIssue(board, ["repo-saldo", "baibar", "tamar", "base-monetaria"])}
          className={wide}
        />
        <div className={`flex min-w-0 flex-col gap-3.5 ${narrow}`}>
          <PesosFactsCard series={series} issue={describeSourceIssue(board, ["base-monetaria", "tesoro-pesos", "repo-terceros"])} />
          <BankDollarsCard
            series={series}
            issue={describeSourceIssue(board, ["depositos-dolares", "prestamos-dolares", "encajes-dolares", "tesoro-dolares", "dolar-oficial"])}
            className="flex-1"
          />
        </div>
        <RealRateCard
          series={series}
          caucion={shortTerm}
          marketInflation={marketInflation}
          todayISO={todayISO}
          issue={describeSourceIssue(board, ["tamar", "plazo-fijo-tasa", "rem-inflacion", "inflacion-mensual", "dolar-oficial"])}
          className={wide}
        />
        <MoneyMixCard
          series={series}
          issue={describeSourceIssue(board, ["m2-transaccional", "billetes-publico", "depositos-privados-pesos", "plazo-fijo-privado", "plazo-fijo-uva", "ipc-indice"])}
          className={narrow}
        />
      </>
    ),
    inflacion: () => (
      <>
        <InflationCard
          series={series}
          issue={describeSourceIssue(board, ["inflacion-mensual", "ipc-nucleo", "ipc-regulados", "ipc-estacionales", "rem-inflacion"])}
          className={wide}
        />
        <DivisionsCard series={series} issue={describeSourceIssue(board, ["ipc-alimentos", "ipc-bienes", "ipc-servicios"])} className={narrow} />
        <MomentumCard series={series} issue={describeSourceIssue(board, ["ipc-nucleo-indice", "ipc-indice"])} className={wide} />
        <DivisionMomentumCard series={series} issue={describeSourceIssue(board, ["ipc-alimentos"])} className={narrow} />
      </>
    ),
    comercio: () => (
      <>
        <TradeCard series={series} issue={describeSourceIssue(board, ["exportaciones", "importaciones", "saldo-comercial"])} className={wide} />
        <TradeMonthCard
          series={series}
          issue={describeSourceIssue(board, ["exportaciones", "importaciones", "saldo-comercial", "rem-exportaciones"])}
          className={narrow}
        />
      </>
    ),
    actividad: () => (
      <>
        <ActivityCard series={series} issue={describeSourceIssue(board, ["emae-indice", "emae-mensual", "emae-interanual"])} className={full} />
      </>
    ),
    riesgo: () => (
      <>
        <CountryRiskCard
          points={series["riesgo-pais"]}
          liveBps={liveRiskBps}
          liveDate={session}
          issue={describeSourceIssue(board, ["riesgo-pais"])}
          className={full}
        />
      </>
    ),
    series: () => (
      <>
        <div className={`min-w-0 ${full}`}>
          {/* La clave cambia con cada búsqueda: la serie elegida se abre aunque la hayan cerrado a mano. */}
          <SeriesCard key={nonce} board={board} statuses={statuses} initialOpenId={openSeriesId} />
        </div>
      </>
    ),
  };

  return (
    <div className="@container">
      {place ? (
        <TopicPage topic={place.topic} notice={staleNotice} onBack={onBack} onOpen={open}>
          {renderTopic[place.topic]()}
        </TopicPage>
      ) : (
        <OverviewPanel
          series={series}
          market={market}
          agenda={agenda}
          latest={latest}
          expectations={expectations}
          panels={panels}
          impact={{ families: typicalImpact, inputs: typicalInputs, nextIpcMonth }}
          bandRows={bandRows}
          futuresDate={futuresDate}
          futuresOrigin={futuresOrigin}
          calendarIssue={board.calendar.live ? null : `Calendario guardado el ${formatDateAR(board.calendar.savedOn)}.`}
          liveRisk={{ bps: liveRiskBps, date: session }}
          todayISO={todayISO}
          statuses={statuses}
          updatedAt={board.updatedAt}
          isLoading={isLoading}
          notice={staleNotice ?? describeSourceIssue(board, OVERVIEW_SERIES)}
          onRefresh={onRefresh}
          onOpen={open}
        />
      )}
    </div>
  );
}
