import { addDays, format, parseISO } from "date-fns";
import { corporatePrice, corporateSpeciesTicker } from "@/engine/corporatePrice";
import { CORPORATE_SUBTYPE } from "@/lib/corporateBonds";
import { PROVINCIAL_SUBTYPE } from "@/lib/provincialBonds";
import { computeFlowRecordDates } from "@/engine/couponCutEngine";
import {
  contractualAmortUnits,
  resolveRealizedCashflow,
  type IndexHistory,
} from "@/engine/realizedFlowEngine";
import { atPutHorizon } from "@/engine/putHorizon";
import { atUsdPrice } from "@/engine/speciesYield";
import { buildLotMoves, lotNominalsAtRecord, positionsAsTrades } from "@/engine/tradeSettlement";
import { bondFlowsSince, type DatedFlow } from "@/lib/pastBondFlows";
import type {
  BondType,
  BondValuation,
  CollectedCashflowItem,
  PendingIndexCashflow,
  LiveFxSnapshot,
  MarketQuote,
  PortfolioCashflowItem,
  PortfolioLedgerAnalytics,
  PortfolioLedgerHolding,
  PortfolioLotResult,
  PortfolioPosition,
  PortfolioTrade,
} from "@/types/turbonos";
import { ASSET_COLOR } from "./assetColors";

const FAMILY_META: Record<string, { label: string; color: string }> = {
  HARD_DOLLAR: { label: "Soberanos", color: ASSET_COLOR.leyArg },
  BOPREAL: { label: "BOPREAL", color: ASSET_COLOR.bopreal },
  FIXED: { label: "Tasa fija", color: ASSET_COLOR.fija },
  CER: { label: "CER", color: ASSET_COLOR.cer },
  TAMAR: { label: "TAMAR", color: ASSET_COLOR.tamar },
  DUAL_CER_TAMAR: { label: "Duales", color: ASSET_COLOR.dual },
  DUAL_TAMAR_DL: { label: "Duales", color: ASSET_COLOR.dual },
  DOLLAR_LINKED: { label: "Dólar linked", color: ASSET_COLOR.linked },
};

function nativeYieldFor(v: BondValuation): { value: number | null; label: string } {
  switch (v.bond.type) {
    case "FIXED":
      return { value: v.impliedTEM, label: "TEM" };
    case "CER":
      return { value: v.realTIR, label: "Real" };
    case "DOLLAR_LINKED":
      return { value: v.usdOfficialTIR, label: "USD" };
    default:
      return { value: v.impliedTEA, label: "TEA" };
  }
}

interface SpeciesPrice {
  pricePer100: number | null;
  currency: "ARS" | "USD";
  /** La especie de la que salió, si la que se tiene no cotiza: el precio es una estimación. */
  estimatedFrom?: PortfolioPosition["species"];
}

/**
 * Precio de un bono en dólares en la especie que se tiene. Si esa especie no cotiza se pasa el precio de
 * otra con el MEP y el CCL, y queda dicho de cuál: en dólares cable no es el mismo número que en MEP.
 */
function resolveUsdBondQuote(
  val: BondValuation,
  species: PortfolioPosition["species"],
  quotes: Record<string, MarketQuote>,
  fxMep: number | null,
  fxCcl: number | null
): SpeciesPrice {
  const { bond } = val;
  const isCorporate = bond.subType === CORPORATE_SUBTYPE;
  const priceOf = (ticker: string | null | undefined): number | null => {
    const q = ticker ? quotes[ticker] : undefined;
    // Un cable calculado desde el MEP no es una cotización: la cuenta se hace acá, y se dice.
    if (q?.isDerived) return null;
    return isCorporate ? corporatePrice(q ?? null).price : (q?.last ?? q?.mid ?? q?.bid ?? q?.ask ?? null);
  };
  const legs = {
    mep: { ticker: isCorporate ? corporateSpeciesTicker(bond, "mep") : bond.tickerMEP, toArs: fxMep },
    ccl: { ticker: isCorporate ? corporateSpeciesTicker(bond, "ccl") : bond.tickerCCL, toArs: fxCcl },
    ars: { ticker: bond.ticker, toArs: 1 as number | null },
  };
  const currency = species === "ars" ? "ARS" : "USD";
  // Sin ninguna cotización queda el precio de la valuación, que es de la especie que dice `quoteTicker`.
  const valued = val.quoteTicker === bond.tickerCCL ? "ccl" : "mep";
  const hasQuote = [legs.mep, legs.ccl, legs.ars].some((leg) => priceOf(leg.ticker) !== null);
  for (const key of [species, "mep", "ccl", "ars"] as const) {
    const price = hasQuote || isCorporate || key !== valued ? priceOf(legs[key].ticker) : val.marketPrice;
    if (price === null) continue;
    if (key === species) return { pricePer100: price, currency };
    const [from, to] = [legs[key].toArs, legs[species].toArs];
    if (from !== null && to !== null && to > 0) return { pricePer100: (price * from) / to, currency, estimatedFrom: key };
  }
  return { pricePer100: null, currency };
}

function resolveSpeciesQuote(
  val: BondValuation,
  species: PortfolioPosition["species"],
  quotes: Record<string, MarketQuote>,
  fxMep: number | null,
  fxCcl: number | null
): SpeciesPrice {
  if (val.bond.subType === CORPORATE_SUBTYPE || val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL") {
    return resolveUsdBondQuote(val, species, quotes, fxMep, fxCcl);
  }
  const q = quotes[val.bond.ticker];
  return { pricePer100: q?.last ?? q?.mid ?? q?.bid ?? q?.ask ?? val.marketPrice, currency: "ARS" };
}

/** Las ONs y los provinciales se valúan como HARD_DOLLAR: el subtipo los separa de los soberanos. */
export function familyInfo(type: BondType, subType?: string): { label: string; color: string } {
  if (type === "HARD_DOLLAR" && subType === CORPORATE_SUBTYPE) return { label: "ONs", color: "var(--data-series-6)" };
  if (type === "HARD_DOLLAR" && subType === PROVINCIAL_SUBTYPE) return { label: "Provinciales", color: ASSET_COLOR.leyNy };
  return FAMILY_META[type] ?? { label: type, color: "var(--ink-muted)" };
}

/** Las clases de bono con que la app agrupa, sin repetir. */
export const BOND_CLASS_LABELS: readonly string[] = [...new Set([...Object.values(FAMILY_META).map((f) => f.label), "ONs"])];

const positiveOrNull = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

/**
 * Libro liviano de operaciones con PPP (precio promedio ponderado),
 * FX histórico por operación (separa P&L en ARS vs USD MEP),
 * P&L realizado en ventas, comisiones y cupones/amortizaciones cobrados.
 * También fusiona posiciones legacy que no tengan operaciones cargadas.
 */
export function computePortfolioLedgerAnalytics(params: {
  trades: PortfolioTrade[];
  legacyPositions: PortfolioPosition[];
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  valuationDateISO: string;
  /** Series BCRA publicadas (CER, TAMAR, A3500) para liquidar flujos vencidos indexados */
  indexHistory?: IndexHistory;
  /** MEP de cierre de una fecha, para pasar un cobro a la otra moneda. null: no hay dato. */
  mepAt?: (dateISO: string) => number | null;
  /** CCL de cierre de una fecha, para operaciones o cobros en especie cable. null: no hay dato. */
  cclAt?: (dateISO: string) => number | null;
}): PortfolioLedgerAnalytics {
  const { trades, legacyPositions, valuations, quotes, liveFx, valuationDateISO } = params;
  const indexHistory: IndexHistory = params.indexHistory ?? {};
  const valByTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const fxMepNow = positiveOrNull(liveFx.mep);
  const fxCclNow = positiveOrNull(liveFx.ccl);
  const cutoff12m = format(addDays(parseISO(`${valuationDateISO}T12:00:00`), 365), "yyyy-MM-dd");

  interface LotState {
    ticker: string;
    species: PortfolioTrade["species"];
    currency: "ARS" | "USD";
    openVN: number;
    openCostNative: number;
    openCostArs: number;
    openCostUsd: number;
    hasNativeCost: boolean;
    hasArsCost: boolean;
    hasUsdCost: boolean;
    firstBuyDate: string | null;
    isFromTrades: boolean;
    id: string;
    investedArs: number;
    investedUsd: number;
    realizedArs: number;
    realizedUsd: number;
    couponsArs: number;
    couponsUsd: number;
  }
  const NO_RESULT = { investedArs: 0, investedUsd: 0, realizedArs: 0, realizedUsd: 0, couponsArs: 0, couponsUsd: 0 };

  const lots = new Map<string, LotState>();
  const lotKey = (tk: string, sp: PortfolioTrade["species"]) => `${tk}|${sp}`;

  // Dentro del día vale el orden en que vienen, que es el de carga en el libro de eventos.
  const sortedTrades = [...trades].sort((a, b) => a.date.localeCompare(b.date));

  let realizedPnlArs = 0;
  let realizedPnlUsd = 0;
  // Capital aportado en compras (con comisiones), base del retorno total acumulado.
  let investedArs = 0;
  let investedUsd = 0;
  const oversoldTrades: Array<{ date: string; ticker: string; excessVN: number }> = [];
  const missingFxTrades: PortfolioLedgerAnalytics["missingFxTrades"] = [];
  let totalFeesArs = 0;
  let totalFeesUsd = 0;

  // Cupones y amortizaciones cobrados (se procesan en orden cronológico junto a las operaciones)
  const collectedCashflows: CollectedCashflowItem[] = [];
  const pendingIndexCashflows: PendingIndexCashflow[] = [];
  let collectedCouponsArs = 0;
  let collectedCouponsUsd = 0;
  let collectedAmortArs = 0;
  let collectedAmortUsd = 0;

  // Sin el FX de la fecha de pago se aproxima con el de la operación más cercana en el
  // tiempo (fallback: FX en vivo, o null si no hay ninguno).
  const fxSamples = sortedTrades
    .flatMap((t) => {
      const fx = positiveOrNull(t.fxMepAtTrade);
      return fx !== null ? [{ ms: parseISO(`${t.date}T12:00:00`).getTime(), fx }] : [];
    });
  const cclSamples = sortedTrades
    .flatMap((t) => {
      const fx = positiveOrNull(t.fxCclAtTrade);
      return fx !== null ? [{ ms: parseISO(`${t.date}T12:00:00`).getTime(), fx }] : [];
    });
  const lookupFx = (
    dateISO: string,
    direct: ((d: string) => number | null) | undefined,
    samples: Array<{ ms: number; fx: number }>,
    fallbackNow: number | null
  ): number | null => {
    const known = positiveOrNull(direct?.(dateISO));
    if (known !== null) return known;
    if (samples.length === 0) return fallbackNow;
    const ms = parseISO(`${dateISO}T12:00:00`).getTime();
    let best = samples[0];
    for (const s of samples) {
      if (Math.abs(s.ms - ms) < Math.abs(best.ms - ms)) best = s;
    }
    return best.fx;
  };
  const fxMepAt = (dateISO: string): number | null => lookupFx(dateISO, params.mepAt, fxSamples, fxMepNow);
  const fxCclAt = (dateISO: string): number | null => lookupFx(dateISO, params.cclAt, cclSamples, fxCclNow);

  // Una tenencia sin fecha cuenta mientras ese bono y especie no tengan operaciones.
  const tradedKeys = new Set(trades.map((t) => lotKey(t.ticker, t.species)));
  const undated = legacyPositions.filter((p) => !tradedKeys.has(lotKey(p.ticker, p.species)));
  const entries = positionsAsTrades(undated);
  const movesByTicker = buildLotMoves([...trades, ...entries]);

  // Índice de próximo flujo a procesar por lote
  const nextCfIdx = new Map<string, number>();

  // El catálogo solo trae lo que falta cobrar: los pagos desde la primera compra se reconstruyen.
  const flowsByLot = new Map<string, DatedFlow[]>();
  const firstTradeDate = new Map<string, string>();
  for (const t of [...sortedTrades, ...entries.sort((a, b) => a.date.localeCompare(b.date))]) {
    const key = lotKey(t.ticker, t.species);
    if (!firstTradeDate.has(key)) firstTradeDate.set(key, t.date);
  }
  const flowsOf = (key: string, bond: BondValuation["bond"]): DatedFlow[] => {
    let flows = flowsByLot.get(key);
    if (!flows) {
      const since = firstTradeDate.get(key);
      flows = (since === undefined ? bond.cashflows : bondFlowsSince(bond, since))
        .filter((cf) => !!cf.date && (since === undefined || cf.date >= since))
        .sort((a, b) => a.date.localeCompare(b.date));
      flowsByLot.set(key, flows);
    }
    return flows;
  };

  /**
   * Acredita los flujos del lote cuya fecha de registro ya quedó fijada, liquidados con
   * el índice efectivamente publicado (CER/TAMAR/A3500); si falta el índice queda como
   * pendiente. El derecho al cobro es de los nominales liquidados a más tardar en la
   * fecha de registro (misma regla que el calendario de cobros: 24 hs liquida T+1 hábil;
   * CI y las operaciones sin plazo, en el día).
   */
  const accrueCashflows = (
    key: string,
    lot: LotState,
    untilISO: string,
    includeUntil: boolean
  ) => {
    const val = valByTicker.get(lot.ticker);
    if (!val) return;
    const bond = val.bond;
    const lotMoves = movesByTicker.get(lot.ticker)?.get(lot.species) ?? [];
    const cfs = flowsOf(key, bond);

    const listedResidual = cfs.reduce((a, cf) => a + contractualAmortUnits(bond, cf), 0);
    const rawRes = bond.residualPct;
    const fallbackResidual =
      rawRes !== undefined && rawRes > 0 ? (rawRes <= 1 ? rawRes * 100 : rawRes) : 100;

    let i = nextCfIdx.get(key) ?? 0;
    let residualUnits = listedResidual > 0 ? listedResidual : fallbackResidual;
    for (let j = 0; j < i; j++) residualUnits -= contractualAmortUnits(bond, cfs[j]);

    for (; i < cfs.length; i++) {
      const cf = cfs[i];
      const { adjustedPaymentDate, recordDate } = computeFlowRecordDates(cf.date, bond);
      const pastCutoff = includeUntil ? recordDate > untilISO : recordDate >= untilISO;
      if (pastCutoff || recordDate > valuationDateISO) break;
      const pendingPayment = adjustedPaymentDate > valuationDateISO;
      const amortUnits = contractualAmortUnits(bond, cf);
      const residualBefore = residualUnits;
      residualUnits -= amortUnits;
      const heldVN = lotNominalsAtRecord(lotMoves, recordDate);
      if (!(heldVN > 0)) continue;

      const res = cf.isUnknown
        ? ({ ok: false, reason: "Pago anterior al catálogo, sin el monto" } as const)
        : resolveRealizedCashflow(bond, cf, indexHistory);
      if (!res.ok) {
        pendingIndexCashflows.push({
          date: cf.date,
          ticker: lot.ticker,
          nominalHeld: heldVN,
          reason: res.reason,
        });
        continue;
      }
      const flow = res.flow;
      if (!(flow.totalPer100 > 0)) continue;

      const scale = heldVN / 100;
      const couponAmt = flow.couponPer100 * scale;
      const amortAmt = flow.amortPer100 * scale;
      const totalAmt = flow.totalPer100 * scale;

      const fxMepPay = fxMepAt(cf.date);
      const fxCclPay = lot.species === "ccl" ? fxCclAt(cf.date) : null;
      const isUsdFlow = flow.currency === "USD";
      const hasArsFx = isUsdFlow
        ? lot.species === "ccl"
          ? fxCclPay !== null
          : fxMepPay !== null
        : true;
      const hasUsdFx = isUsdFlow
        ? lot.species === "ccl"
          ? fxCclPay !== null && fxMepPay !== null
          : true
        : fxMepPay !== null;
      const toArs = (x: number) =>
        isUsdFlow
          ? lot.species === "ccl"
            ? fxCclPay !== null
              ? x * fxCclPay
              : 0
            : fxMepPay !== null
              ? x * fxMepPay
              : 0
          : x;
      const toUsd = (x: number) =>
        isUsdFlow
          ? lot.species === "ccl"
            ? fxCclPay !== null && fxMepPay !== null
              ? (x * fxCclPay) / fxMepPay
              : 0
            : x
          : fxMepPay !== null
            ? x / fxMepPay
            : 0;

      collectedCouponsArs += toArs(couponAmt);
      collectedCouponsUsd += toUsd(couponAmt);
      lot.couponsArs += toArs(couponAmt);
      lot.couponsUsd += toUsd(couponAmt);
      collectedAmortArs += toArs(amortAmt);
      collectedAmortUsd += toUsd(amortAmt);

      if (amortAmt > 0 && amortUnits > 0 && residualBefore > 0) {
        const entitledShare =
          residualUnits <= 1e-9 || lot.openVN <= 0 ? 1 : Math.min(1, heldVN / lot.openVN);
        const frac = Math.min(1, amortUnits / residualBefore) * entitledShare;
        const costRemovedNative = lot.openCostNative * frac;
        lot.openCostNative = Math.max(0, lot.openCostNative - costRemovedNative);

        if (lot.hasArsCost && hasArsFx) {
          const costRemovedArs = lot.openCostArs * frac;
          realizedPnlArs += toArs(amortAmt) - costRemovedArs;
          lot.realizedArs += toArs(amortAmt) - costRemovedArs;
          lot.openCostArs = Math.max(0, lot.openCostArs - costRemovedArs);
        } else if (!hasArsFx) {
          lot.hasArsCost = false;
        }
        if (lot.hasUsdCost && hasUsdFx) {
          const costRemovedUsd = lot.openCostUsd * frac;
          realizedPnlUsd += toUsd(amortAmt) - costRemovedUsd;
          lot.realizedUsd += toUsd(amortAmt) - costRemovedUsd;
          lot.openCostUsd = Math.max(0, lot.openCostUsd - costRemovedUsd);
        } else if (!hasUsdFx) {
          lot.hasUsdCost = false;
        }
      }

      collectedCashflows.push({
        date: cf.date,
        ticker: lot.ticker,
        species: lot.species,
        currency: flow.currency,
        nominalHeld: heldVN,
        couponAmount: couponAmt,
        principalAmount: amortAmt,
        totalAmount: totalAmt,
        amountArs: toArs(totalAmt),
        amountUsd: toUsd(totalAmt),
        detail: flow.detail,
        recordDate,
        paymentDate: adjustedPaymentDate,
        pendingPayment,
        amortUnitsPer100: amortUnits,
        residualBeforePer100: residualBefore,
      });

      if (amortUnits > 0 && residualUnits <= 1e-9) {
        lot.openVN = 0;
        lot.openCostNative = 0;
        lot.openCostArs = 0;
        lot.openCostUsd = 0;
      }
    }
    nextCfIdx.set(key, i);
  };

  for (const tr of sortedTrades) {
    const val = valByTicker.get(tr.ticker);
    if (!val) continue;
    const isUsdBond = val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL";
    const isCclSpecies = tr.species === "ccl" && isUsdBond;
    const isMepSpecies = tr.species === "mep" && isUsdBond;
    const currency: "ARS" | "USD" = isCclSpecies || isMepSpecies ? "USD" : "ARS";
    const fxMepTrade = positiveOrNull(tr.fxMepAtTrade);
    const fxCclTrade = positiveOrNull(tr.fxCclAtTrade);

    // Un ajuste de cantidad o una entrada sin costo no tienen un tipo de cambio que completar.
    const countsFx = tr.inKind === undefined || (tr.inKind === "transfer" && tr.side === "BUY");

    const grossNative = (tr.nominalVN / 100) * tr.pricePer100;
    const feeNative = grossNative * (tr.feePct / 100);
    let grossArs: number | null;
    let feeArs: number | null;
    let grossUsd: number | null;
    let feeUsd: number | null;

    if (isCclSpecies) {
      grossArs = fxCclTrade !== null ? grossNative * fxCclTrade : null;
      feeArs = fxCclTrade !== null ? feeNative * fxCclTrade : null;
      grossUsd = grossArs !== null && fxMepTrade !== null ? grossArs / fxMepTrade : null;
      feeUsd = feeArs !== null && fxMepTrade !== null ? feeArs / fxMepTrade : null;
      if (countsFx && (fxCclTrade === null || fxMepTrade === null)) {
        missingFxTrades.push({
          id: tr.id,
          date: tr.date,
          ticker: tr.ticker,
          species: tr.species,
          missing: fxCclTrade === null && fxMepTrade === null ? "both" : fxCclTrade === null ? "ccl" : "mep",
        });
      }
    } else if (isMepSpecies) {
      grossUsd = grossNative;
      feeUsd = feeNative;
      grossArs = fxMepTrade !== null ? grossNative * fxMepTrade : null;
      feeArs = fxMepTrade !== null ? feeNative * fxMepTrade : null;
      if (countsFx && fxMepTrade === null) {
        missingFxTrades.push({ id: tr.id, date: tr.date, ticker: tr.ticker, species: tr.species, missing: "mep" });
      }
    } else {
      grossArs = grossNative;
      feeArs = feeNative;
      grossUsd = fxMepTrade !== null ? grossNative / fxMepTrade : null;
      feeUsd = fxMepTrade !== null ? feeNative / fxMepTrade : null;
      if (countsFx && fxMepTrade === null) {
        missingFxTrades.push({ id: tr.id, date: tr.date, ticker: tr.ticker, species: tr.species, missing: "mep" });
      }
    }

    if (feeArs !== null) totalFeesArs += feeArs;
    if (feeUsd !== null) totalFeesUsd += feeUsd;

    const key = lotKey(tr.ticker, tr.species);
    let lot = lots.get(key);
    if (!lot) {
      lot = {
        ticker: tr.ticker,
        species: tr.species,
        currency,
        openVN: 0,
        openCostNative: 0,
        openCostArs: 0,
        openCostUsd: 0,
        hasNativeCost: true,
        hasArsCost: true,
        hasUsdCost: true,
        firstBuyDate: null,
        isFromTrades: true,
        id: tr.id,
        ...NO_RESULT,
      };
      lots.set(key, lot);
    }

    // Registros anteriores a la liquidación de la operación corresponden a la tenencia previa
    accrueCashflows(key, lot, tr.date, false);

    if (tr.inKind !== undefined && (tr.side === "SELL" || tr.inKind !== "transfer")) {
      // Sin plata de por medio: los títulos entran o salen con su costo por unidad, y el resultado no cambia.
      if (tr.side === "BUY") {
        if (tr.inKind === "unknownCost" || !(lot.openVN > 1e-9)) {
          lot.hasArsCost = false;
          lot.hasUsdCost = false;
        } else {
          // Un ajuste hacia arriba suma unidades al costo promedio: conciliar no crea una ganancia.
          const share = tr.nominalVN / lot.openVN;
          investedArs += lot.openCostArs * share;
          lot.investedArs += lot.openCostArs * share;
          investedUsd += lot.openCostUsd * share;
          lot.investedUsd += lot.openCostUsd * share;
          lot.openCostNative *= 1 + share;
          lot.openCostArs *= 1 + share;
          lot.openCostUsd *= 1 + share;
        }
        lot.openVN += tr.nominalVN;
        continue;
      }
      if (tr.nominalVN > lot.openVN + 1e-9) {
        oversoldTrades.push({ date: tr.date, ticker: tr.ticker, excessVN: tr.nominalVN - lot.openVN });
      }
      const outVN = Math.min(lot.openVN, tr.nominalVN);
      if (!(outVN > 0)) continue;
      const share = outVN / lot.openVN;
      lot.openCostNative -= lot.openCostNative * share;
      investedArs -= lot.openCostArs * share;
      lot.investedArs -= lot.openCostArs * share;
      lot.openCostArs -= lot.openCostArs * share;
      investedUsd -= lot.openCostUsd * share;
      lot.investedUsd -= lot.openCostUsd * share;
      lot.openCostUsd -= lot.openCostUsd * share;
      lot.openVN -= outVN;
      continue;
    }

    if (tr.side === "BUY") {
      lot.openVN += tr.nominalVN;
      lot.openCostNative += grossNative + feeNative;
      if (grossArs !== null && feeArs !== null) {
        lot.openCostArs += grossArs + feeArs;
        investedArs += grossArs + feeArs;
        lot.investedArs += grossArs + feeArs;
      } else {
        lot.hasArsCost = false;
      }
      if (grossUsd !== null && feeUsd !== null) {
        lot.openCostUsd += grossUsd + feeUsd;
        investedUsd += grossUsd + feeUsd;
        lot.investedUsd += grossUsd + feeUsd;
      } else {
        lot.hasUsdCost = false;
      }
      if (!lot.firstBuyDate || tr.date < lot.firstBuyDate) {
        lot.firstBuyDate = tr.date;
      }
    } else {
      if (tr.nominalVN > lot.openVN + 1e-9) {
        oversoldTrades.push({
          date: tr.date,
          ticker: tr.ticker,
          excessVN: tr.nominalVN - lot.openVN,
        });
      }
      if (lot.openVN <= 0) continue;
      const sellVN = Math.min(lot.openVN, tr.nominalVN);
      const frac = sellVN / lot.openVN;
      const proceedsFrac = tr.nominalVN > 0 ? sellVN / tr.nominalVN : 0;

      lot.openCostNative = Math.max(0, lot.openCostNative - lot.openCostNative * frac);

      if (lot.hasArsCost && grossArs !== null && feeArs !== null) {
        const costRemovedArs = lot.openCostArs * frac;
        const netProceedsArs = (grossArs - feeArs) * proceedsFrac;
        realizedPnlArs += netProceedsArs - costRemovedArs;
        lot.realizedArs += netProceedsArs - costRemovedArs;
        lot.openCostArs = Math.max(0, lot.openCostArs - costRemovedArs);
      } else {
        lot.hasArsCost = false;
      }
      if (lot.hasUsdCost && grossUsd !== null && feeUsd !== null) {
        const costRemovedUsd = lot.openCostUsd * frac;
        const netProceedsUsd = (grossUsd - feeUsd) * proceedsFrac;
        realizedPnlUsd += netProceedsUsd - costRemovedUsd;
        lot.realizedUsd += netProceedsUsd - costRemovedUsd;
        lot.openCostUsd = Math.max(0, lot.openCostUsd - costRemovedUsd);
      } else {
        lot.hasUsdCost = false;
      }
      lot.openVN = Math.max(0, lot.openVN - sellVN);
    }
  }

  // Acreditar flujos pendientes hasta la fecha de valuación
  for (const [key, lot] of lots) {
    if (lot.isFromTrades) accrueCashflows(key, lot, valuationDateISO, true);
  }

  // Fusionar posiciones legacy que no tengan trades registrados
  for (const pos of undated) {
    const key = lotKey(pos.ticker, pos.species);
    const known = lots.get(key);
    const val = valByTicker.get(pos.ticker);
    if (!val) continue;
    const isUsdBond = val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL";
    const isCclSpecies = pos.species === "ccl" && isUsdBond;
    const isMepSpecies = pos.species === "mep" && isUsdBond;
    const currency: "ARS" | "USD" = isCclSpecies || isMepSpecies ? "USD" : "ARS";
    const hasCost = pos.avgCostPrice !== undefined && pos.avgCostPrice > 0;
    const costNative = hasCost ? (pos.nominalVN / 100) * pos.avgCostPrice! : 0;

    let costArs = 0;
    let costUsd = 0;
    let hasArsCost = false;
    let hasUsdCost = false;
    if (hasCost) {
      if (isCclSpecies) {
        if (fxCclNow !== null) {
          costArs = costNative * fxCclNow;
          hasArsCost = true;
          if (fxMepNow !== null) {
            costUsd = costArs / fxMepNow;
            hasUsdCost = true;
          }
        }
      } else if (isMepSpecies) {
        costUsd = costNative;
        hasUsdCost = true;
        if (fxMepNow !== null) {
          costArs = costNative * fxMepNow;
          hasArsCost = true;
        }
      } else {
        costArs = costNative;
        hasArsCost = true;
        if (fxMepNow !== null) {
          costUsd = costNative / fxMepNow;
          hasUsdCost = true;
        }
      }
    }
    if (hasArsCost) investedArs += costArs;
    if (hasUsdCost) investedUsd += costUsd;
    if (known) {
      // El mismo bono en otra cuenta: se suma. Si a uno le falta el costo, el del conjunto no se sabe.
      known.openVN += pos.nominalVN;
      known.openCostNative += costNative;
      known.openCostArs += costArs;
      known.openCostUsd += costUsd;
      known.hasNativeCost &&= hasCost;
      known.hasArsCost &&= hasArsCost;
      known.hasUsdCost &&= hasUsdCost;
      known.investedArs += costArs;
      known.investedUsd += costUsd;
      continue;
    }
    lots.set(key, {
      ticker: pos.ticker,
      species: pos.species,
      currency,
      openVN: pos.nominalVN,
      openCostNative: costNative,
      openCostArs: costArs,
      openCostUsd: costUsd,
      hasNativeCost: hasCost,
      hasArsCost,
      hasUsdCost,
      firstBuyDate: null,
      isFromTrades: false,
      id: pos.id,
      ...NO_RESULT,
      investedArs: hasArsCost ? costArs : 0,
      investedUsd: hasUsdCost ? costUsd : 0,
    });
  }

  for (const { ticker, species } of undated) {
    const lot = lots.get(lotKey(ticker, species));
    if (lot && movesByTicker.get(ticker)?.has(species)) accrueCashflows(lotKey(ticker, species), lot, valuationDateISO, true);
  }

  collectedCashflows.sort((a, b) => b.date.localeCompare(a.date));

  // Valuar tenencias abiertas actuales (sin mezclar valor teórico DCF en el patrimonio)
  const prelimHoldings: PortfolioLedgerHolding[] = [];
  const familyTotals = new Map<string, { label: string; color: string; valueArs: number }>();
  const cashflowMap = new Map<string, PortfolioCashflowItem>();
  let arsTotal = 0;
  let usdInArsTotal = 0;
  let openCostArs = 0;
  let openCostUsd = 0;
  let unrealizedPnlArs = 0;
  let unrealizedPnlUsd = 0;
  let totalDv01Ars = 0;
  let totalDv01Usd = 0;
  let weightedMdNum = 0;
  let weightedMdDen = 0;
  let weightedArsYieldNum = 0;
  let weightedArsYieldDen = 0;
  let weightedUsdYieldNum = 0;
  let weightedUsdYieldDen = 0;
  let next12mArs = 0;
  let next12mUsd = 0;

  const addUpcoming = (val: BondValuation, flow: BondValuation["projectedFlows"][number], nominalVN: number) => {
    const date = flow.paymentDate ?? flow.date;
    const currency = val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL" ? "USD" : "ARS";
    const scale = nominalVN / 100;
    const totalAmount = flow.nominalAmount * scale;
    const key = `${date}|${val.bond.ticker}|${currency}`;
    const item = cashflowMap.get(key) ?? { date, ticker: val.bond.ticker, currency, couponAmount: 0, principalAmount: 0, totalAmount: 0 };
    item.couponAmount += flow.nominalCoupon * scale;
    item.principalAmount += flow.nominalPrincipal * scale;
    item.totalAmount += totalAmount;
    cashflowMap.set(key, item);
    if (date > cutoff12m) return;
    if (currency === "USD") next12mUsd += totalAmount;
    else next12mArs += totalAmount;
  };
  // Entre el registro y el pago el cobro ya está asegurado: es de quien tenía el bono en el registro, aunque
  // después lo haya vendido o el bono haya terminado.
  for (const lot of lots.values()) {
    const val = valByTicker.get(lot.ticker);
    if (!val) continue;
    const moves = movesByTicker.get(lot.ticker)?.get(lot.species);
    for (const flow of [...(val.exCouponFlows ?? []), ...(val.pendingPaymentFlows ?? [])]) {
      const paymentDate = flow.paymentDate ?? flow.date;
      if (paymentDate <= valuationDateISO) continue;
      const held = moves ? lotNominalsAtRecord(moves, flow.recordDate ?? paymentDate) : lot.openVN;
      if (held > 0) addUpcoming(val, flow, held);
    }
  }

  for (const lot of lots.values()) {
    if (lot.openVN <= 0) continue;
    const val = valByTicker.get(lot.ticker);
    if (!val) continue;

    const isUsdBond = val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL";
    const { pricePer100, currency, estimatedFrom } = resolveSpeciesQuote(
      val,
      lot.species,
      quotes,
      fxMepNow,
      fxCclNow
    );
    const fxToArs: number | null =
      currency === "USD" ? (lot.species === "ccl" ? fxCclNow : fxMepNow) : 1;
    const pvNative =
      Number.isFinite(val.presentValue)
        ? isUsdBond && currency === "ARS"
          ? fxMepNow !== null
            ? val.presentValue * fxMepNow
            : null
          : val.presentValue
        : null;
    const theoreticalValueArs =
      pvNative !== null && fxToArs !== null ? (lot.openVN / 100) * pvNative * fxToArs : null;
    const theoreticalValueUsd =
      theoreticalValueArs !== null && fxMepNow !== null
        ? theoreticalValueArs / fxMepNow
        : isUsdBond && lot.species === "mep" && pvNative !== null
          ? (lot.openVN / 100) * pvNative
          : null;

    const hasMarketPrice = pricePer100 !== null;
    let marketValueArs = 0;
    let marketValueUsd: number | null = 0;
    let missingLiveFx = false;
    let costValueArs: number | null = lot.hasArsCost && lot.openCostArs > 0 ? lot.openCostArs : null;
    let costValueUsd: number | null = lot.hasUsdCost && lot.openCostUsd > 0 ? lot.openCostUsd : null;
    let hUnrealArs: number | null = null;
    let hUnrealUsd: number | null = null;
    let hUnrealArsPct: number | null = null;
    let hUnrealUsdPct: number | null = null;

    if (hasMarketPrice) {
      const marketValueNative = (lot.openVN / 100) * pricePer100;
      if (currency === "ARS") {
        marketValueArs = marketValueNative;
        marketValueUsd = fxMepNow !== null ? marketValueArs / fxMepNow : null;
        missingLiveFx = fxMepNow === null;
      } else if (lot.species === "mep") {
        marketValueUsd = marketValueNative;
        marketValueArs = fxMepNow !== null ? marketValueNative * fxMepNow : 0;
        missingLiveFx = fxMepNow === null;
      } else {
        marketValueArs = fxCclNow !== null ? marketValueNative * fxCclNow : 0;
        marketValueUsd = fxCclNow !== null && fxMepNow !== null ? marketValueArs / fxMepNow : null;
        missingLiveFx = fxCclNow === null || fxMepNow === null;
      }
      const canArs = !(currency === "USD" && fxToArs === null);
      hUnrealArs = canArs && costValueArs !== null ? marketValueArs - costValueArs : null;
      hUnrealUsd = marketValueUsd !== null && costValueUsd !== null ? marketValueUsd - costValueUsd : null;
      hUnrealArsPct =
        costValueArs !== null && costValueArs > 0 && hUnrealArs !== null
          ? (hUnrealArs / costValueArs) * 100
          : null;
      hUnrealUsdPct =
        costValueUsd !== null && costValueUsd > 0 && hUnrealUsd !== null
          ? (hUnrealUsd / costValueUsd) * 100
          : null;

      if (hUnrealArs !== null && costValueArs !== null) {
        openCostArs += costValueArs;
        unrealizedPnlArs += hUnrealArs;
      }
      if (hUnrealUsd !== null && costValueUsd !== null) {
        openCostUsd += costValueUsd;
        unrealizedPnlUsd += hUnrealUsd;
      }
    } else {
      costValueArs = lot.hasArsCost && lot.openCostArs > 0 ? lot.openCostArs : null;
      costValueUsd = lot.hasUsdCost && lot.openCostUsd > 0 ? lot.openCostUsd : null;
    }

    // La tasa y la duration son las del precio de esta especie, no las de la que se eligió en Renta fija.
    const usdPrice = pricePer100 === null ? null : currency === "USD" ? pricePer100 : fxMepNow !== null ? pricePer100 / fxMepNow : null;
    const rated = isUsdBond ? atUsdPrice(val, usdPrice) : atPutHorizon(val);
    const md = rated.modifiedDuration;
    const dv01Native = rated.dv01 !== null ? (lot.openVN / 100) * rated.dv01 : 0;
    const dv01Usd = hasMarketPrice
      ? isUsdBond
        ? dv01Native
        : fxMepNow !== null
          ? dv01Native / fxMepNow
          : 0
      : 0;
    const dv01Ars = hasMarketPrice
      ? isUsdBond
        ? fxMepNow !== null
          ? dv01Native * fxMepNow
          : 0
        : dv01Native
      : 0;
    totalDv01Ars += dv01Ars;
    totalDv01Usd += dv01Usd;

    if (hasMarketPrice && md !== null && marketValueArs > 0) {
      weightedMdNum += md * marketValueArs;
      weightedMdDen += marketValueArs;
    }

    const native = nativeYieldFor(rated);
    if (hasMarketPrice && isUsdBond && rated.impliedTEA !== null && marketValueArs > 0) {
      weightedUsdYieldNum += rated.impliedTEA * marketValueArs;
      weightedUsdYieldDen += marketValueArs;
    } else if (hasMarketPrice && !isUsdBond && rated.impliedTEA !== null && marketValueArs > 0) {
      weightedArsYieldNum += rated.impliedTEA * marketValueArs;
      weightedArsYieldDen += marketValueArs;
    }

    const fam = familyInfo(val.bond.type, val.bond.subType);
    if (hasMarketPrice && marketValueArs > 0) {
      const prevFam = familyTotals.get(fam.label) ?? {
        label: fam.label,
        color: fam.color,
        valueArs: 0,
      };
      prevFam.valueArs += marketValueArs;
      familyTotals.set(fam.label, prevFam);

      if (val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL") {
        usdInArsTotal += marketValueArs;
      } else {
        arsTotal += marketValueArs;
      }
    }

    for (const flow of val.projectedFlows) addUpcoming(val, flow, lot.openVN);

    const avgCostNative =
      lot.hasNativeCost && lot.openVN > 0 ? (lot.openCostNative / lot.openVN) * 100 : null;
    const avgFx =
      lot.hasArsCost && lot.hasUsdCost && lot.openCostUsd > 0
        ? lot.openCostArs / lot.openCostUsd
        : null;

    prelimHoldings.push({
      position: {
        id: lot.id,
        ticker: lot.ticker,
        species: lot.species,
        nominalVN: lot.openVN,
        avgCostPrice: avgCostNative ?? undefined,
      },
      bondName: val.bond.name,
      familyLabel: fam.label,
      currency,
      pricePer100: pricePer100 ?? null,
      ...(estimatedFrom ? { estimatedFrom } : {}),
      marketValueArs,
      marketValueUsd,
      theoreticalValueArs,
      theoreticalValueUsd,
      missingLiveFx,
      costValueArs,
      costValueUsd,
      unrealizedPnlArs: hUnrealArs,
      unrealizedPnlPct: hUnrealArsPct,
      unrealizedPnlUsd: hUnrealUsd,
      unrealizedPnlUsdPct: hUnrealUsdPct,
      avgCostPriceNative: avgCostNative,
      avgFxMep: avgFx,
      firstBuyDate: lot.firstBuyDate,
      isFromTrades: lot.isFromTrades,
      weightPct: 0,
      modifiedDuration: md,
      dv01Ars,
      dv01Usd,
      nativeYieldPct: native.value,
      nativeYieldLabel: native.label,
    });
  }

  const totalValueArs = prelimHoldings.reduce((s, h) => s + h.marketValueArs, 0);
  const totalValueUsd = fxMepNow !== null ? totalValueArs / fxMepNow : null;
  const holdings = prelimHoldings
    .map((h) => ({
      ...h,
      weightPct: totalValueArs > 0 ? (h.marketValueArs / totalValueArs) * 100 : 0,
    }))
    .sort((a, b) => b.marketValueArs - a.marketValueArs);

  const allocationByFamily = Array.from(familyTotals.values())
    .map((f) => ({
      ...f,
      sharePct: totalValueArs > 0 ? (f.valueArs / totalValueArs) * 100 : 0,
    }))
    .sort((a, b) => b.valueArs - a.valueArs);

  const allocationByCurrency = [
    {
      label: "Pesos / CER / DL",
      valueArs: arsTotal,
      sharePct: totalValueArs > 0 ? (arsTotal / totalValueArs) * 100 : 0,
    },
    {
      label: "Hard Dollar / BOPREAL",
      valueArs: usdInArsTotal,
      sharePct: totalValueArs > 0 ? (usdInArsTotal / totalValueArs) * 100 : 0,
    },
  ].filter((c) => c.valueArs > 0);

  const upcomingCashflows = Array.from(cashflowMap.values()).sort(
    (a, b) => a.date.localeCompare(b.date) || a.ticker.localeCompare(b.ticker)
  );

  // Las amortizaciones ya impactan en P&L realizado (devolución de capital contra costo); solo los cupones suman aparte
  const totalPnlArs = unrealizedPnlArs + realizedPnlArs + collectedCouponsArs;
  const totalPnlUsd = unrealizedPnlUsd + realizedPnlUsd + collectedCouponsUsd;

  const lotResults: PortfolioLotResult[] = Array.from(lots.values()).flatMap((lot) => {
    const bond = valByTicker.get(lot.ticker)?.bond;
    if (!bond) return [];
    return {
      ticker: lot.ticker,
      species: lot.species,
      bondName: bond.name,
      familyLabel: familyInfo(bond.type, bond.subType).label,
      isOpen: lot.openVN > 0,
      isFromTrades: lot.isFromTrades,
      hasArsCost: lot.hasArsCost,
      hasUsdCost: lot.hasUsdCost,
      investedArs: lot.investedArs,
      investedUsd: lot.investedUsd,
      realizedArs: lot.realizedArs,
      realizedUsd: lot.realizedUsd,
      couponsArs: lot.couponsArs,
      couponsUsd: lot.couponsUsd,
    };
  });

  return {
    holdings,
    lotResults,
    totalValueArs,
    totalValueUsd,
    openCostArs,
    openCostUsd,
    unrealizedPnlArs,
    unrealizedPnlUsd,
    realizedPnlArs,
    realizedPnlUsd,
    totalFeesArs,
    totalFeesUsd,
    collectedCouponsArs,
    collectedCouponsUsd,
    collectedAmortArs,
    collectedAmortUsd,
    totalPnlArs,
    totalPnlUsd,
    // P&L acumulado (realizado + no realizado + cobros) sobre el capital total aportado.
    // Dividir por el costo de lo que sigue abierto explotaba al vender casi todo.
    totalReturnArsPct: investedArs > 0 ? (totalPnlArs / investedArs) * 100 : null,
    totalReturnUsdPct: investedUsd > 0 ? (totalPnlUsd / investedUsd) * 100 : null,
    weightedModDuration: weightedMdDen > 0 ? weightedMdNum / weightedMdDen : null,
    weightedTirArsPct: weightedArsYieldDen > 0 ? weightedArsYieldNum / weightedArsYieldDen : null,
    weightedTirUsdPct: weightedUsdYieldDen > 0 ? weightedUsdYieldNum / weightedUsdYieldDen : null,
    totalDv01Ars,
    totalDv01Usd,
    allocationByFamily,
    allocationByCurrency,
    upcomingCashflows,
    collectedCashflows,
    pendingIndexCashflows,
    oversoldTrades,
    missingFxTrades,
    next12mArs,
    next12mUsd,
  };
}
