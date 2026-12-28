"use client";

import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { ActivityCard } from "@/components/macro/ActivityCard";
import { AgendaCard } from "@/components/macro/AgendaCard";
import { agendaIssue, EXCHANGE } from "@/components/macro/AgendaTable";
import { BandCard, FuturesVsBandCard, type FuturesOrigin } from "@/components/macro/BandCard";
import { BandTouchCard } from "@/components/macro/BandTouchCard";
import { BaseFactorsCard } from "@/components/macro/BaseFactorsCard";
import { BankDollarsCard } from "@/components/macro/BankDollarsCard";
import { BondImpactTopic, type MacroPortfolio } from "@/components/macro/BondImpactTopic";
import { CountryRiskCard } from "@/components/macro/CountryRiskCard";
import { DebtCoverageCard } from "@/components/macro/DebtCoverageCard";
import { DollarDebtYearsCard } from "@/components/macro/DollarDebtYearsCard";
import { DeskBar, DeskView } from "@/components/macro/DeskView";
import { DollarizationCard } from "@/components/macro/DollarizationCard";
import { ElectionTopic } from "@/components/macro/ElectionTopic";
import { FiscalGrowthCard, FiscalLedgerCard, FiscalMonthsCard, FiscalTargetCard } from "@/components/macro/FiscalCards";
import { FxGapCard } from "@/components/macro/FxGapCard";
import { DivisionsCard, InflationCard } from "@/components/macro/InflationCard";
import { RealCard, TreasuryCard } from "@/components/macro/GlobalCards";
import { MacroSkeleton } from "@/components/macro/MacroSkeleton";
import { describeFutures, OverviewPanel, STORED_FUTURES, type OverviewPanelProps } from "@/components/macro/OverviewPanel";
import { DivisionMomentumCard, MomentumCard } from "@/components/macro/MomentumCard";
import { MoneyMixCard } from "@/components/macro/MoneyMixCard";
import { NetReservesBreakdownCard, NetReservesCard } from "@/components/macro/NetReservesCard";
import { NominalSurpriseCard } from "@/components/macro/NominalSurpriseCard";
import { SourceIssue } from "@/components/macro/parts";
import { NextAuctionCard } from "@/components/macro/NextAuctionCard";
import { AuctionCutoffsCard, AuctionsCard, missingResultText, PesoBondsCard, PesoMaturitiesCard } from "@/components/macro/PesoDebtCards";
import { PesosCard, PesosFactsCard } from "@/components/macro/PesosCard";
import { PurchasesCard } from "@/components/macro/PurchasesCard";
import { ReactionCards } from "@/components/macro/ReactionCards";
import { RealFxCard } from "@/components/macro/RealFxCard";
import { RealRateCard } from "@/components/macro/RealRateCard";
import { ReservesBridgeCard } from "@/components/macro/ReservesBridgeCard";
import { ReservesMarksCard, ReservesTargetCard } from "@/components/macro/ReservesTargetCards";
import { RetentionCard } from "@/components/macro/RetentionCard";
import { RiskCarryCard } from "@/components/macro/RiskCarryCard";
import { RiskSplitCard } from "@/components/macro/RiskSplitCard";
import { SameTermTopic } from "@/components/macro/SameTermTopic";
import { SectorDiffusionCard, SectorsCard } from "@/components/macro/SectorsCard";
import { seriesRowId, type MacroTopicId } from "@/components/macro/sections";
import { SeriesCard } from "@/components/macro/SeriesCard";
import { SurprisesCard } from "@/components/macro/SurprisesCard";
import { CommoditiesCard, TermsOfTradeCard } from "@/components/macro/TermsOfTradeCard";
import { TopicPage } from "@/components/macro/TopicPage";
import { TradeCard, TradeMonthCard } from "@/components/macro/TradeCard";
import { DiffusionCard, TrimmedInflationCard } from "@/components/macro/TrimmedInflationCard";
import { WideLiquidityCard } from "@/components/macro/WideLiquidityCard";
import type { ShockContext } from "@/engine/bondShocks";
import type { LiveCountryRisk } from "@/engine/curveAnalyticsEngine";
import { createGlobalFromRem, valuateCatalog, type DiscountCurveResolver } from "@/engine/dcfEngine";
import { computeFloatingMargins } from "@/engine/floatingMarginEngine";
import { buildAgenda } from "@/engine/macro/agenda";
import { buildAgendaRows } from "@/engine/macro/agendaRows";
import { groupPayments, listPayments } from "@/engine/macro/payments";
import { awaitingExchange, buildPesoMaturities, missingResults, readAuctions } from "@/engine/macro/pesoDebt";
import { buildInflationPath, compareFuturesWithBand, createBandProjector, type BandInflation } from "@/engine/macro/bandProjection";
import { readBandTouch } from "@/engine/macro/bandTouch";
import { boardPoints, describeSourceIssue, listSeriesStatus } from "@/engine/macro/boardStatus";
import { buildBondImpact, defaultInputs, toShock, typicalMoves } from "@/engine/macro/bondImpact";
import type { CaucionQuote } from "@/engine/macro/caucionQuote";
import { buildDebtCoverage } from "@/engine/macro/debtCoverage";
import { buildDeskMarket, buildEconomyRows } from "@/engine/macro/desk";
import { buildFuturesCurve } from "@/engine/futures/curve";
import { readElection } from "@/engine/macro/election";
import { buildExpectations } from "@/engine/macro/expectations";
import { FISCAL_SERIES, readFiscalTarget } from "@/engine/macro/fiscal";
import { convertToUsd } from "@/engine/macro/liquidity";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import { readNetReserves } from "@/engine/macro/netReserves";
import { readReservesTarget } from "@/engine/macro/reservesTarget";
import { buildGlobalRows, GLOBAL_SERIES } from "@/engine/macro/globalContext";
import { buildBondRows } from "@/engine/macro/marketBonds";
import { buildMarketRows, OVERVIEW_SERIES, type LiveFx } from "@/engine/macro/overview";
import { buildOverviewTable } from "@/engine/macro/overviewTable";
import { withNewer } from "@/engine/macro/points";
import { buildRiskCarry } from "@/engine/macro/riskCarry";
import { buildSameTerm } from "@/engine/macro/sameTerm";
import { SECTORS } from "@/engine/macro/sectorDiffusion";
import { computeMaturitiesAnalytics } from "@/engine/maturityEngine";
import type { PrimaryAuctionContext } from "@/engine/primaryAuctionEngine";
import { OUTSTANDING_VNO_M } from "@/data/outstanding";
import outstandingArs from "@/data/outstanding_ars.json";
import { ELECTION } from "@/data/macro/election";
import { FISCAL_TARGET } from "@/data/macro/fiscalTarget";
import { FUND_FLOWS, RESERVES_TARGET } from "@/data/macro/reservesTarget";
import cronograma from "@/data/macro/treasury_calendar.json";
import treasuryAuctions from "@/data/treasury_auctions.json";
import { getSessionElapsedAR } from "@/lib/calendarAR";
import { formatNumberAR } from "@/lib/format";
import { formatDateTimeAR, formatMonthName } from "@/lib/macro/formatMacro";
import { useMacroBoard } from "@/lib/macro/useMacroBoard";
import { listMarketClosures } from "@/lib/marketClosures";
import type { MacroBoardResponse, MacroPoint } from "@/types/macro";
import type {
  BondCatalogItem,
  BondValuation,
  HistoricalPoint,
  MarketHistoryPoint,
  MarketQuote,
  QuoteQuality,
  RemDefaults,
  RofexFutureQuote,
  TreasuryAuction,
  UsdPriceBasis,
  UstCurve,
} from "@/types/turbonos";

type InflationPath = ReadonlyArray<{ month: string; inflationMonthlyPct: number }>;
/** El REM cargado para valuar bonos: 12 meses. */
type RemPath = ReadonlyArray<{ month: string; inflationMonthlyPct: number; devalMonthlyPct: number }>;

/** Lo que hace falta para valuar cada bono con lo que descuenta el mercado. */
export interface BondMarket {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  quality: Record<string, QuoteQuality>;
  /** Sendero de inflación, TAMAR y dólar que está en los precios. */
  rem: RemDefaults;
  curve: DiscountCurveResolver;
  usdPriceBasis: UsdPriceBasis;
  /** Cuándo se consultaron los precios. null si todavía no llegaron. */
  updatedAt: string | null;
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
  /** A3500 de la rueda de los futuros. */
  futuresSpot: { value: number; date: string };
  futuresOrigin: FuturesOrigin;
  /** Inflación por mes que descuentan los bonos. null si los precios todavía no alcanzan para medirla. */
  marketInflation: InflationPath | null;
  remPath: RemPath;
  /** La misma que muestra la barra de arriba. null si no hay dato de mercado. */
  caucion: CaucionQuote | null;
  /** Riesgo país de la rueda en curso, estimado con los Globales. */
  liveRisk: LiveCountryRisk | null;
  /** El último riesgo país publicado: la barra de arriba lo consulta más seguido que las series. */
  publishedRisk: MacroPoint | null;
  fx: LiveFx;
  /** Cierres guardados del MEP, el CCL y la caución. */
  marketHistory: readonly MarketHistoryPoint[];
  /** Cierres guardados de cada bono. */
  bondHistory: Readonly<Record<string, readonly HistoricalPoint[]>>;
  /** Rueda de los precios de bonos, y si sigue abierta. */
  session: { date: string; open: boolean };
  /** Curva de Lecaps y desde qué liquidación se cuentan sus días. null si faltan precios. */
  fixedCurve: { discountAt: (days: number, dateISO: string) => number; untilDays: number } | null;
  settlementISO: string;
  bondMarket: BondMarket;
  portfolio: MacroPortfolio;
  onOpenPortfolio: () => void;
  /** Bonos con sus precios, para el carry. */
  bonds: { catalog: readonly BondCatalogItem[]; valuations: readonly BondValuation[]; quotes: Record<string, MarketQuote> };
  /** Con qué se valúa la próxima licitación: el escenario y los precios de Renta fija. */
  primaryAuction: PrimaryAuctionContext;
  onSelectBond: (ticker: string) => void;
  ust: UstCurve;
  place: MacroPlace | null;
  onOpen: (topic: MacroTopicId, cardId?: string) => void;
  onBack: () => void;
  /** Con la pantalla de mesa abierta, lo que lleva del encabezado de la app. null con el monitoreo general. */
  desk: { status: ReactNode; onLeave: () => void } | null;
  onOpenDesk: () => void;
}

export function MacroView(props: MacroViewProps) {
  const { board, error, isLoading, refresh } = useMacroBoard();
  if (!board) {
    return (
      <>
        {props.desk && (
          <div className="flex justify-end">
            <DeskBar {...props.desk} />
          </div>
        )}
        {error ? (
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
        )}
      </>
    );
  }
  return <MacroBoard {...props} board={board} error={error} isLoading={isLoading} onRefresh={refresh} />;
}

/** Hasta dónde se ven los vencimientos en pesos: dos años, para que entre lo que quedó después de la elección. */
const PESO_DEBT_MONTHS = 24;

/** Meses de la tabla de expectativas: hasta donde llegan los futuros. */
const EXPECTATION_MONTHS = 12;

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
  futuresSpot,
  futuresOrigin,
  marketInflation,
  remPath,
  caucion,
  liveRisk: projectedRisk,
  publishedRisk,
  fx,
  marketHistory,
  bondHistory,
  session: priceSession,
  fixedCurve,
  settlementISO,
  bondMarket,
  portfolio,
  onOpenPortfolio,
  bonds,
  primaryAuction,
  onSelectBond,
  ust,
  place,
  onOpen,
  onBack,
  desk,
  onOpenDesk,
}: MacroViewProps & { board: MacroBoardResponse; error: string | null; isLoading: boolean; onRefresh: () => void }) {
  const series = useMemo(() => {
    const points = boardPoints(board);
    return { ...points, "riesgo-pais": withNewer(points["riesgo-pais"], publishedRisk) };
  }, [board, publishedRisk]);
  const statuses = useMemo(() => listSeriesStatus(board, todayISO), [board, todayISO]);
  const session = priceSession.date;
  // Las series pueden traer un dato más nuevo que la barra: ahí la estimación ya no corre.
  const liveRisk = projectedRisk && projectedRisk.from.date === series["riesgo-pais"].at(-1)?.[0] ? projectedRisk : null;
  const market = useMemo(
    () =>
      buildMarketRows({
        series,
        todayISO,
        calendar: board.calendar.events,
        session: { date: priceSession.date, open: priceSession.open },
        fx,
        history: marketHistory,
        caucion,
        liveRisk,
      }),
    [series, todayISO, board.calendar, priceSession.date, priceSession.open, fx, marketHistory, caucion, liveRisk]
  );
  const globalRows = useMemo(() => buildGlobalRows({ series, todayISO, calendar: board.calendar.events }), [series, todayISO, board.calendar]);
  // Este mes y el que viene: más adelante casi no hay pronósticos y la lista se hace larga.
  const agendaUntil = endOfMonthISO(shiftMonth(todayISO.slice(0, 7), 1));
  const debtUntil = shiftMonth(todayISO.slice(0, 7), PESO_DEBT_MONTHS);
  const payments = useMemo(
    () => listPayments({ valuations: bonds.valuations, vnoM: OUTSTANDING_VNO_M, fromISO: todayISO, untilISO: endOfMonthISO(debtUntil) }),
    [bonds.valuations, todayISO, debtUntil]
  );
  const pesoDebt = useMemo(
    () => buildPesoMaturities({ payments, catalog: bonds.catalog, vnoM: OUTSTANDING_VNO_M, todayISO, untilMonth: debtUntil, electionISO: ELECTION.firstRound }),
    [payments, bonds.catalog, todayISO, debtUntil]
  );
  const agenda = useMemo(
    () =>
      buildAgendaRows({
        releases: buildAgenda({ events: board.calendar.events, series, marketInflation, fromISO: todayISO, untilISO: agendaUntil }),
        auctions: board.calendar.auctions.events,
        payments: groupPayments(payments.filter((p) => p.date <= agendaUntil)),
        closures: listMarketClosures(todayISO, agendaUntil),
        untilISO: agendaUntil,
      }),
    [board.calendar, series, marketInflation, payments, todayISO, agendaUntil]
  );

  const { band, futureRows, assumptionText, alternative } = useMemo(() => {
    const bandInput = { floor: series["banda-piso"], ceiling: series["banda-techo"] };
    const published = series["inflacion-mensual"];
    const band = createBandProjector({
      ...bandInput,
      inflationFor: buildInflationPath({ published, market: marketInflation, rem: remPath }),
    });
    const lastClose = series["dolar-oficial"].at(-1)?.[0] ?? todayISO;
    const upcoming = futures.filter((f) => f.maturityDate > lastClose);
    if (!band) return { band, futureRows: [], assumptionText: null, alternative: null };

    const futureRows = compareFuturesWithBand(upcoming, band);
    const last = futureRows.at(-1);
    const assumptions = last ? band.assumptions(last.maturityDate) : [];
    // La misma cuenta con el REM, para ver cuánto pesa el supuesto.
    const remBand = createBandProjector({ ...bandInput, inflationFor: buildInflationPath({ published, market: null, rem: remPath }) });
    const withRem = last && assumptions.some((a) => a.source === "mercado") ? remBand?.at(last.maturityDate) : null;
    return {
      band,
      futureRows,
      assumptionText: describeAssumptions(assumptions),
      alternative: last && withRem ? { ceiling: withRem.ceiling, roomPct: (withRem.ceiling / last.price - 1) * 100 } : null,
    };
  }, [series, futures, marketInflation, remPath, todayISO]);

  const netReserves = useMemo(() => readNetReserves(series), [series]);
  const reservesTarget = useMemo(() => readReservesTarget(series, RESERVES_TARGET, FUND_FLOWS), [series]);
  const nextTemplate = board.calendar.events.find(
    (e) => e.release === "planilla-reservas" && e.period > (netReserves?.official.date.slice(0, 7) ?? "") && e.date >= todayISO
  );
  const contracts = useMemo(
    () => buildFuturesCurve({ futures, spot: futuresSpot.value, priceDateISO: futuresDate }),
    [futures, futuresSpot.value, futuresDate]
  );
  const expectations = useMemo(
    () =>
      buildExpectations({
        fromMonth: todayISO.slice(0, 7),
        months: EXPECTATION_MONTHS,
        series,
        marketInflation,
        remPath,
        futures: contracts,
        settlementISO,
        curve: fixedCurve,
        inflationFor: buildInflationPath({ published: series["inflacion-mensual"], market: marketInflation, rem: remPath }),
      }),
    [todayISO, series, marketInflation, contracts, settlementISO, fixedCurve, remPath]
  );
  const deskRows = useMemo(
    () => buildDeskMarket({ market, series, todayISO, calendar: board.calendar.events, netReserves, liveRisk, sessionISO: session }),
    [market, series, todayISO, board.calendar, netReserves, liveRisk, session]
  );
  const fiscalTarget = useMemo(() => readFiscalTarget(series, FISCAL_TARGET.marks), [series]);
  const economy = useMemo(() => buildEconomyRows(series, todayISO, board.calendar.events), [series, todayISO, board.calendar]);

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
  const bondRows = useMemo(
    () =>
      buildBondRows({
        todayISO,
        session: { date: session, open: priceSession.open },
        valuations: bondValuations,
        quotes: bondMarket.quotes,
        quality: bondMarket.quality,
        rem: bondMarket.rem,
        scenario: impactContext.globalScenario,
        mepPctChange: fx.mepPctChange,
        history: bondHistory,
      }),
    [todayISO, session, priceSession.open, bondValuations, bondMarket, impactContext, fx.mepPctChange, bondHistory]
  );
  const caucionDays = caucion?.days ?? 1;
  const marketTable = useMemo(
    () => buildOverviewTable({ desk: deskRows, bonds: bondRows, global: globalRows, caucionDays }),
    [deskRows, bondRows, globalRows, caucionDays]
  );
  // A la mañana todavía se operó poco de todo.
  const sessionElapsed = bondMarket.updatedAt ? getSessionElapsedAR(new Date(bondMarket.updatedAt)) : 1;
  const election = useMemo(
    () =>
      readElection({
        todayISO,
        valuations: bondValuations,
        quotes: bondMarket.quotes,
        futures: contracts,
        spot: series["dolar-oficial"].at(-1)?.[1] ?? null,
        settlementISO,
        sessionElapsed,
      }),
    [todayISO, bondValuations, bondMarket.quotes, sessionElapsed, contracts, series, settlementISO]
  );
  const sameTerm = useMemo(
    () =>
      buildSameTerm({
        valuations: bondValuations,
        rem: bondMarket.rem,
        scenario: impactContext.globalScenario,
        valuationDateISO: session,
        fixedReference: fixedCurve && { resolver: bondMarket.curve, untilDays: fixedCurve.untilDays },
        published: series["inflacion-mensual"],
        surveyed: { inflation: series["rem-inflacion"], dollar: series["rem-dolar"] },
        remPath,
        contracts,
        sessionElapsed,
      }),
    [bondValuations, bondMarket.rem, bondMarket.curve, impactContext, session, fixedCurve, series, remPath, contracts, sessionElapsed]
  );
  const auctions = useMemo(
    () =>
      readAuctions({
        auctions: treasuryAuctions.auctions as TreasuryAuction[],
        valuations: bondValuations,
        margins: computeFloatingMargins(bondValuations.filter((v) => v.bond.type === "DUAL_CER_TAMAR"), bondMarket.rem, session),
        electionISO: ELECTION.firstRound,
      }),
    [bondValuations, bondMarket.rem, session]
  );
  const auctionIssue = missingResultText(
    missingResults({ auctions: auctions.map((a) => a.auction), planned: cronograma.auctions.map(([, date]) => date), todayISO })
  );
  const awaiting = awaitingExchange({ exchange: EXCHANGE, stocks: outstandingArs.stocks, payments });
  const awaitingSoon = awaiting.filter((ticker) => payments.some((p) => p.ticker === ticker && p.date <= agendaUntil));
  const typical = useMemo(() => typicalMoves(series), [series]);
  const typicalInputs = useMemo(() => defaultInputs(typical), [typical]);
  const typicalImpact = useMemo(
    () => buildBondImpact({ valuations: bondValuations, shock: toShock(typicalInputs, nextIpcMonth), ctx: impactContext, currency: "ARS" }),
    [bondValuations, typicalInputs, nextIpcMonth, impactContext]
  );
  const topic = place?.topic ?? null;
  // Sólo con el tema abierto: el carry recorre todos los bonos con cada precio nuevo.
  const riskCarry = useMemo(
    () => (topic === "empates" ? buildRiskCarry({ ...bonds, contracts, dollar: series["dolar-oficial"], band, ust, settlementISO }) : null),
    [topic, bonds, contracts, series, band, ust, settlementISO]
  );
  const bandTouch = useMemo(
    () => (topic === "dolar" ? readBandTouch({ dollar: series["dolar-oficial"], band, futures, remPath }) : null),
    [topic, series, band, futures, remPath]
  );
  const treasuryUsd = useMemo(() => convertToUsd(series["tesoro-dolares"], series["dolar-oficial"]).at(-1) ?? null, [series]);
  const debtCoverage = useMemo(() => {
    const { scheduleRows } = computeMaturitiesAnalytics({ catalog: bonds.catalog, outstandingVnoUsdM: OUTSTANDING_VNO_M, valuationDateISO: session, lawFilter: "ALL" });
    return buildDebtCoverage({ schedule: scheduleRows, cash: treasuryUsd, settlementISO });
  }, [bonds.catalog, session, treasuryUsd, settlementISO]);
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
        <AgendaCard
          rows={agenda}
          calendar={board.calendar}
          todayISO={todayISO}
          untilISO={agendaUntil}
          awaiting={awaitingSoon}
          treasuryUsd={treasuryUsd}
          onOpenImpact={() => open("bonos")}
          className={wide}
        />
        <SurprisesCard
          series={series}
          issue={describeSourceIssue(board, ["inflacion-mensual", "ipc-nucleo", "exportaciones", "importaciones", "rem-inflacion"])}
          className={narrow}
        />
        <NominalSurpriseCard
          series={series}
          issue={describeSourceIssue(board, ["inflacion-mensual", "ipc-nucleo", "rem-inflacion", "rem-nucleo"])}
          className={full}
        />
      </>
    ),
    empates: () => (
      <>
        <SameTermTopic
          reading={sameTerm}
          priceDate={session}
          officialDate={bondMarket.rem.fxA3500AsOfDate ?? bondMarket.rem.asOfDate}
          futuresNote={describeFutures(futuresOrigin, futuresDate)}
          futuresIssue={futuresOrigin === "respaldo" ? STORED_FUTURES : null}
          inflationIssue={describeSourceIssue(board, ["inflacion-mensual", "rem-inflacion"])}
        />
        <RiskCarryCard
          reading={riskCarry}
          priceDate={priceSession.date}
          issue={describeSourceIssue(board, ["dolar-oficial", "banda-techo"])}
          className={full}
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
    eleccion: () => (
      <ElectionTopic
        reading={election}
        priceDate={session}
        futuresNote={describeFutures(futuresOrigin, futuresDate)}
        issue={futuresOrigin === "respaldo" ? STORED_FUTURES : null}
        todayISO={todayISO}
      />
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
        <BandTouchCard
          reading={bandTouch}
          futuresNote={describeFutures(futuresOrigin, futuresDate)}
          assumptionText={assumptionText}
          issue={
            describeSourceIssue(board, ["dolar-oficial", "banda-techo", "banda-piso", "inflacion-mensual"]) ??
            (futuresOrigin === "respaldo" ? STORED_FUTURES : null)
          }
          className={full}
        />
        <FxGapCard market={market} issue={describeSourceIssue(board, ["dolar-oficial"])} className={full} />
        <RealFxCard series={series} issue={describeSourceIssue(board, ["tcr", "tcr-mensual", "tcr-percentil"])} className={wide} />
        <DollarizationCard
          series={series}
          issue={describeSourceIssue(board, ["cambios-dolarizacion", "dolar-oficial", "m2-transaccional"])}
          className={narrow}
        />
      </>
    ),
    tesoro: () => (
      <>
        <PesoMaturitiesCard
          debt={pesoDebt}
          cash={series["tesoro-pesos"].at(-1) ?? null}
          stockDate={outstandingArs._metadata.through}
          awaiting={awaiting}
          issue={describeSourceIssue(board, ["tesoro-pesos"])}
          className={wide}
        />
        <AuctionsCard auctions={auctions} calendar={board.calendar} untilISO={agendaUntil} issue={auctionIssue} className={narrow} />
        <PesoBondsCard debt={pesoDebt} className={wide} />
        <AuctionCutoffsCard auctions={auctions} priceDate={session} className={narrow} />
        <NextAuctionCard
          context={primaryAuction}
          valuations={bonds.valuations}
          next={board.calendar.auctions.events[0] ?? null}
          onSelectBond={onSelectBond}
          className={full}
        />
        <FiscalTargetCard reading={fiscalTarget} issue={describeSourceIssue(board, ["fiscal-primario", "rem-primario"])} className={wide} />
        <FiscalLedgerCard reading={fiscalTarget} className={narrow} />
        <FiscalMonthsCard series={series} issue={describeSourceIssue(board, ["fiscal-primario"])} className={wide} />
        <FiscalGrowthCard series={series} issue={describeSourceIssue(board, ["fiscal-ingresos", "ipc-indice"])} className={narrow} />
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
        <ReservesTargetCard reading={reservesTarget} issue={describeSourceIssue(board, ["reservas", "encajes-dolares"])} className={wide} />
        <ReservesMarksCard className={narrow} />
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
        <DebtCoverageCard coverage={debtCoverage} issue={describeSourceIssue(board, ["tesoro-dolares", "dolar-oficial"])} className={wide} />
        <RetentionCard
          series={series}
          issue={describeSourceIssue(board, [
            "reservas",
            "compras-bcra",
            "reservas-organismos",
            "reservas-sector-publico",
            "reservas-encajes",
            "reservas-otras",
          ])}
          className={narrow}
        />
        <DollarDebtYearsCard catalog={bonds.catalog} priceDate={session} className={full} />
      </>
    ),
    liquidez: () => (
      <>
        <PesosCard
          series={series}
          caucion={caucion}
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
          caucion={caucion}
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
        <BaseFactorsCard
          series={series}
          issue={describeSourceIssue(board, ["base-factores", "base-compras", "base-divisas-tesoro", "base-adelantos", "base-utilidades", "base-tesoro"])}
          className={wide}
        />
        <WideLiquidityCard
          series={series}
          issue={describeSourceIssue(board, ["cuentas-corrientes-bancos", "repo-saldo", "depositos-privados-pesos"])}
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
        <TrimmedInflationCard
          series={series}
          issue={describeSourceIssue(board, ["ipc-recortada", "inflacion-mensual", "ipc-nucleo"])}
          className={wide}
        />
        <DiffusionCard series={series} issue={describeSourceIssue(board, ["ipc-difusion"])} className={narrow} />
      </>
    ),
    actividad: () => (
      <>
        <div className={`flex min-w-0 flex-col gap-3.5 ${wide}`}>
          <ActivityCard series={series} issue={describeSourceIssue(board, ["emae-indice", "emae-mensual", "emae-interanual"])} className="flex-1" />
          <SectorDiffusionCard series={series} issue={describeSourceIssue(board, SECTORS.map((s) => s.id))} />
        </div>
        <SectorsCard series={series} issue={describeSourceIssue(board, SECTORS.map((s) => s.id))} className={narrow} />
        <TradeCard series={series} issue={describeSourceIssue(board, ["exportaciones", "importaciones", "saldo-comercial"])} className={wide} />
        <TradeMonthCard
          series={series}
          issue={describeSourceIssue(board, ["exportaciones", "importaciones", "saldo-comercial", "rem-exportaciones"])}
          className={narrow}
        />
        <TermsOfTradeCard series={series} issue={describeSourceIssue(board, ["precio-exportaciones", "precio-importaciones"])} className={full} />
      </>
    ),
    riesgo: () => (
      <>
        <CountryRiskCard
          points={series["riesgo-pais"]}
          live={liveRisk}
          liveDate={session}
          issue={describeSourceIssue(board, ["riesgo-pais"])}
          className={wide}
        />
        <RiskSplitCard className={narrow} />
        <TreasuryCard series={series} issue={describeSourceIssue(board, ["treasury-10", "treasury-2"])} className={wide} />
        <RealCard series={series} issue={describeSourceIssue(board, ["real", "dolar-oficial"])} className={narrow} />
        <CommoditiesCard series={series} issue={describeSourceIssue(board, ["materias-primas"])} className={full} />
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

  if (place) {
    return (
      <div className="@container">
        <TopicPage topic={place.topic} notice={staleNotice} onBack={onBack} onOpen={open}>
          {renderTopic[place.topic]()}
        </TopicPage>
      </div>
    );
  }
  const overview: OverviewPanelProps = {
    marketTable,
    deskRows,
    economy,
    agenda,
    calendar: board.calendar,
    agendaUntil,
    treasuryUsd,
    expectations,
    sameTerm: sameTerm.rows,
    election,
    priceDate: session,
    pesoDebt,
    lastAuction: auctions[0] ?? null,
    auctionIssue,
    impact: { families: typicalImpact, inputs: typicalInputs, nextIpcMonth },
    futuresDate,
    futuresOrigin,
    calendarIssue: agendaIssue(board.calendar),
    todayISO,
    statuses,
    updatedAt: board.updatedAt,
    isLoading,
    notice: staleNotice ?? describeSourceIssue(board, desk ? OVERVIEW_SERIES : [...OVERVIEW_SERIES, ...GLOBAL_SERIES, ...FISCAL_SERIES]),
    isStale: error !== null,
    onRefresh,
    onOpen: open,
    onOpenDesk,
  };
  return desk ? (
    <DeskView {...overview} {...desk} board={board} />
  ) : (
    <div className="@container">
      <OverviewPanel {...overview} />
    </div>
  );
}
