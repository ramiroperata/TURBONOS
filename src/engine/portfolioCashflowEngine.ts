/**
 * Calendario personal de cobros de la Cartera (puro, sin React ni fetch).
 *
 * No proyecta nada por su cuenta: toma los flujos por 100 VN que ya proyectó
 * dcfEngine (CER 16→15, TAMAR, A3500, fecha de registro de couponCutEngine) y los
 * escala por los nominales que tenían derecho al cobro en la fecha de registro.
 *
 * Incluye los flujos ex-cupón y los pendientes de pago en fin de semana o feriado
 * (pendingPaymentFlows), que quedan fuera del VP pero la tenencia registrada cobra.
 *
 * Elegibilidad: cobra el flujo el lote liquidado a más tardar en la fecha de
 * registro. Sin liquidación explícita, CI liquida el día de la operación y 24 hs
 * el hábil siguiente. Las ventas liquidadas hasta el registro restan, con piso 0
 * por lote (ticker + especie), igual que el libro de cartera.
 *
 * Moneda: la del contrato (hard dollar y BOPREAL pagan USD; tasa fija, CER, TAMAR,
 * duales y dólar linked pagan ARS), nunca la especie con la que se compró el lote.
 */

import { addDays, format, parseISO } from "date-fns";
import { familyInfo } from "@/engine/portfolioEngine";
import { addArgBusinessDays } from "@/lib/calendarAR";
import type {
  BondCatalogItem,
  BondValuation,
  CurrencySplitTotals,
  PortfolioCashflowCalendar,
  PortfolioCashflowEvent,
  PortfolioCashflowMonthBucket,
  PortfolioCashflowStatus,
  PortfolioPosition,
  PortfolioTrade,
  ProjectedCashFlow,
} from "@/types/turbonos";

/** Moneda contractual de pago del bono. */
export function contractualPaymentCurrency(
  bond: Pick<BondCatalogItem, "type" | "currency">
): "ARS" | "USD" {
  switch (bond.type) {
    case "HARD_DOLLAR":
    case "BOPREAL":
      return "USD";
    case "FIXED":
    case "CER":
    case "TAMAR":
    case "DUAL_CER_TAMAR":
    case "DUAL_TAMAR_DL":
    case "DOLLAR_LINKED":
      return "ARS";
    default:
      // Provinciales y ONs: moneda de pago del catálogo (USD_LINKED_ARS paga en pesos).
      return bond.currency === "USD" ? "USD" : "ARS";
  }
}

/** true si el monto del flujo depende del escenario (índice proyectado). */
export function isScenarioProjectedFlow(bond: BondCatalogItem, flow: ProjectedCashFlow): boolean {
  switch (bond.type) {
    case "FIXED":
    case "HARD_DOLLAR":
    case "BOPREAL":
      return false;
    case "CER":
      return flow.cerSource !== "BCRA_PUBLISHED";
    default:
      return true;
  }
}

/** Fecha de liquidación de una operación: explícita, o CI = día de la operación y 24 hs = T+1 hábil. */
export function tradeSettlementDate(
  trade: Pick<PortfolioTrade, "date" | "settlementTerm" | "settlementDate">
): string {
  if (trade.settlementDate && /^\d{4}-\d{2}-\d{2}$/.test(trade.settlementDate)) {
    return trade.settlementDate;
  }
  return trade.settlementTerm === "24H" ? addArgBusinessDays(trade.date, 1) : trade.date;
}

interface LotMove {
  settlementDate: string;
  order: number;
  side: "BUY" | "SELL";
  nominalVN: number;
}

/**
 * Nominales de un ticker con derecho al cobro de un flujo con registro `recordDate`:
 * suma por lote (ticker + especie) de compras menos ventas liquidadas hasta el registro,
 * con piso 0 en cada venta. Las posiciones sin operaciones cuentan completas.
 */
export function eligibleNominalsAtRecord(
  moves: ReadonlyMap<string, LotMove[]>,
  legacyNominals: number,
  recordDate: string
): number {
  let total = legacyNominals;
  for (const lotMoves of moves.values()) {
    let open = 0;
    for (const m of lotMoves) {
      if (m.settlementDate > recordDate) break;
      open = m.side === "BUY" ? open + m.nominalVN : Math.max(0, open - m.nominalVN);
    }
    total += open;
  }
  return total;
}

function emptyTotals(): CurrencySplitTotals {
  return {
    arsInterest: 0,
    arsAmortization: 0,
    arsTotal: 0,
    usdInterest: 0,
    usdAmortization: 0,
    usdTotal: 0,
  };
}

function addEvent(t: CurrencySplitTotals, e: PortfolioCashflowEvent): void {
  if (e.currency === "USD") {
    t.usdInterest += e.interestAmount;
    t.usdAmortization += e.amortizationAmount;
    t.usdTotal += e.totalAmount;
  } else {
    t.arsInterest += e.interestAmount;
    t.arsAmortization += e.amortizationAmount;
    t.arsTotal += e.totalAmount;
  }
}

function withUsdEquivalent<T extends CurrencySplitTotals>(t: T, mep: number | null): T {
  if (mep !== null && mep > 0) {
    return { ...t, totalUsdEquivalent: t.usdTotal + t.arsTotal / mep };
  }
  return t;
}

function plusDaysISO(iso: string, days: number): string {
  return format(addDays(parseISO(`${iso}T12:00:00`), days), "yyyy-MM-dd");
}

export interface PortfolioCashflowParams {
  trades: PortfolioTrade[];
  /** Posiciones cargadas sin operaciones (se fusionan como en el libro de cartera). */
  legacyPositions?: PortfolioPosition[];
  /** Valuaciones del catálogo con sus flujos proyectados (dcfEngine). */
  valuations: BondValuation[];
  /** Fecha de referencia YYYY-MM-DD. */
  todayDate: string;
  /** MEP para el total opcional equivalente en USD. */
  mepRate?: number | null;
}

/**
 * Proyecta todos los cobros futuros (pago ajustado > hoy) de la cartera,
 * con totales siempre separados por moneda.
 */
export function computePortfolioCashflowCalendar(
  params: PortfolioCashflowParams
): PortfolioCashflowCalendar {
  const { trades, valuations, todayDate } = params;
  const mepRate =
    params.mepRate !== undefined && params.mepRate !== null && Number.isFinite(params.mepRate) && params.mepRate > 0
      ? params.mepRate
      : null;
  const valByTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));

  // Movimientos por lote (ticker → especie → operaciones ordenadas por liquidación).
  const movesByTicker = new Map<string, Map<string, LotMove[]>>();
  const sorted = [...trades].sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)
  );
  sorted.forEach((t, order) => {
    if (!(t.nominalVN > 0)) return;
    const byLot = movesByTicker.get(t.ticker) ?? new Map<string, LotMove[]>();
    const list = byLot.get(t.species) ?? [];
    list.push({ settlementDate: tradeSettlementDate(t), order, side: t.side, nominalVN: t.nominalVN });
    byLot.set(t.species, list);
    movesByTicker.set(t.ticker, byLot);
  });
  for (const byLot of movesByTicker.values()) {
    for (const list of byLot.values()) {
      list.sort((a, b) => a.settlementDate.localeCompare(b.settlementDate) || a.order - b.order);
    }
  }

  // Posiciones sin operaciones: solo las especies que no tienen operaciones cargadas.
  const legacyByTicker = new Map<string, number>();
  for (const p of params.legacyPositions ?? []) {
    if (!(p.nominalVN > 0)) continue;
    if (movesByTicker.get(p.ticker)?.has(p.species)) continue;
    legacyByTicker.set(p.ticker, (legacyByTicker.get(p.ticker) ?? 0) + p.nominalVN);
  }

  const tickers = new Set<string>([...movesByTicker.keys(), ...legacyByTicker.keys()]);
  const eventsByKey = new Map<string, PortfolioCashflowEvent>();
  const emptyMoves: ReadonlyMap<string, LotMove[]> = new Map();

  for (const ticker of tickers) {
    const val = valByTicker.get(ticker);
    if (!val) continue;
    const bond = val.bond;
    const currency = contractualPaymentCurrency(bond);
    const family = familyInfo(bond.type).label;
    const moves = movesByTicker.get(ticker) ?? emptyMoves;
    const legacy = legacyByTicker.get(ticker) ?? 0;

    // Flujos vivos del VP, ex-cupón y pendientes de pago en fin de semana/feriado: el
    // calendario necesita todos los pagos > hoy aunque la liquidación T+1 no los cobre.
    const candidates = [
      ...val.projectedFlows,
      ...(val.exCouponFlows ?? []),
      ...(val.pendingPaymentFlows ?? []),
    ];
    const seenContractual = new Set<string>();
    for (const flow of candidates) {
      if (seenContractual.has(flow.date)) continue;
      seenContractual.add(flow.date);
      const paymentDate = flow.paymentDate ?? flow.date;
      if (paymentDate <= todayDate) continue;
      const recordDate = flow.recordDate ?? paymentDate;
      const eligible = eligibleNominalsAtRecord(moves, legacy, recordDate);
      if (!(eligible > 0)) continue;

      const scale = eligible / 100;
      const interestAmount = flow.nominalCoupon * scale;
      const amortizationAmount = flow.nominalPrincipal * scale;
      const totalAmount = flow.nominalAmount * scale;
      if (!(totalAmount > 0)) continue;

      const isProjected = isScenarioProjectedFlow(bond, flow);
      const status: PortfolioCashflowStatus =
        recordDate < todayDate ? "CONFIRMED_EX_COUPON" : isProjected ? "PROJECTED" : "CONTRACTUAL";

      const key = `${ticker}|${paymentDate}`;
      const prev = eventsByKey.get(key);
      if (prev) {
        // Dos fechas contractuales que caen en el mismo pago ajustado: un solo evento.
        prev.interestAmount += interestAmount;
        prev.amortizationAmount += amortizationAmount;
        prev.totalAmount += totalAmount;
        prev.eligibleNominals = Math.max(prev.eligibleNominals, eligible);
        prev.isProjected = prev.isProjected || isProjected;
        continue;
      }
      eventsByKey.set(key, {
        ticker,
        bondName: bond.name,
        family,
        paymentDate,
        contractualDate: flow.date,
        recordDate,
        currency,
        eligibleNominals: eligible,
        interestAmount,
        amortizationAmount,
        totalAmount,
        status,
        isProjected,
        projectionDetail: flow.projectionDetail || undefined,
      });
    }
  }

  const events = Array.from(eventsByKey.values()).sort(
    (a, b) => a.paymentDate.localeCompare(b.paymentDate) || a.ticker.localeCompare(b.ticker)
  );

  const buckets = new Map<string, PortfolioCashflowMonthBucket>();
  const cut30 = plusDaysISO(todayDate, 30);
  const cut90 = plusDaysISO(todayDate, 90);
  const cut12m = plusDaysISO(todayDate, 365);
  const w30 = emptyTotals();
  const w90 = emptyTotals();
  const w12 = emptyTotals();
  const wAll = emptyTotals();

  for (const e of events) {
    const month = e.paymentDate.slice(0, 7);
    const b = buckets.get(month) ?? { month, eventCount: 0, ...emptyTotals() };
    addEvent(b, e);
    b.eventCount += 1;
    buckets.set(month, b);
    addEvent(wAll, e);
    if (e.paymentDate <= cut12m) addEvent(w12, e);
    if (e.paymentDate <= cut90) addEvent(w90, e);
    if (e.paymentDate <= cut30) addEvent(w30, e);
  }

  const monthlyBuckets = Array.from(buckets.values())
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((b) => withUsdEquivalent(b, mepRate));

  return {
    todayDate,
    events,
    monthlyBuckets,
    windows: {
      next30Days: withUsdEquivalent(w30, mepRate),
      next90Days: withUsdEquivalent(w90, mepRate),
      next12Months: withUsdEquivalent(w12, mepRate),
      allFuture: withUsdEquivalent(wAll, mepRate),
    },
    mepRate,
  };
}
