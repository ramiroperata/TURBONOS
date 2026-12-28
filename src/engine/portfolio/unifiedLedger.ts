import { buildCashLedger, sumLines } from "@/engine/portfolio/cashLedger";
import { resolveActiveEvents } from "@/engine/portfolio/events";
import { byPurchaseDate, consumeFifo, scaleTranches, trancheCost } from "@/engine/portfolio/fifo";
import type {
  CashCurrency,
  CostTranche,
  DataQualityMeta,
  EvaluatedPosition,
  FeeOrTaxLine,
  InstrumentRef,
  MarketPriceInput,
  OversoldWarning,
  WrongAccountWarning,
  PortfolioEvent,
  ReportCurrency,
  TransferInEvent,
  UnifiedBookState,
  UnifiedPositionLot,
  UnifiedValuationSnapshot,
  ValuationResult,
} from "@/types/portfolioV2";

/**
 * Ledger unificado de posiciones (bonos, ONs, acciones, CEDEARs, FCI) y valuador patrimonial
 * estricto (Fase 1, RFC §2.4 y §3). Jamás inventa tipos de cambio ni mezcla precios teóricos
 * (DCF) dentro del patrimonio NAV.
 */

const EPS = 1e-9;

const validFx = (x: number | null | undefined): x is number =>
  typeof x === "number" && Number.isFinite(x) && x > 0;

/**
 * Convierte un monto desde `CashCurrency` hacia la moneda de reporte (`ARS`, `MEP` o `CCL`).
 * Devuelve `null` cuando falta el tipo de cambio necesario (nunca usa un valor de relleno).
 */
export function convertCurrency(
  amount: number,
  from: CashCurrency,
  to: ReportCurrency,
  fx: { mep: number | null; ccl: number | null }
): number | null {
  if (!Number.isFinite(amount)) return null;
  if (from === "ARS" && to === "ARS") return amount;
  if (from === "USD_MEP" && to === "MEP") return amount;
  if ((from === "USD_CCL" || from === "USD_EXT") && to === "CCL") return amount;

  if (from === "ARS") {
    const rate = to === "MEP" ? fx.mep : fx.ccl;
    return validFx(rate) ? amount / rate : null;
  }
  if (from === "USD_MEP") {
    if (to === "ARS") return validFx(fx.mep) ? amount * fx.mep : null;
    // USD_MEP -> CCL vía ARS.
    return validFx(fx.mep) && validFx(fx.ccl) ? (amount * fx.mep) / fx.ccl : null;
  }
  // USD_CCL o USD_EXT.
  if (to === "ARS") return validFx(fx.ccl) ? amount * fx.ccl : null;
  // USD_CCL/EXT -> MEP vía ARS.
  return validFx(fx.ccl) && validFx(fx.mep) ? (amount * fx.ccl) / fx.mep : null;
}

function sumConvertedLines(
  lines: readonly FeeOrTaxLine[],
  to: ReportCurrency,
  fx: { mep: number | null; ccl: number | null }
): number | null {
  let total = 0;
  for (const line of lines) {
    const converted = convertCurrency(line.amount, line.currency, to, fx);
    if (converted === null) return null;
    total += converted;
  }
  return total;
}

function sumLinesInCurrency(
  lines: readonly FeeOrTaxLine[],
  targetCurrency: CashCurrency,
  fx: { mep: number | null; ccl: number | null }
): number | null {
  const reportTarget: ReportCurrency =
    targetCurrency === "ARS" ? "ARS" : targetCurrency === "USD_MEP" ? "MEP" : "CCL";
  return sumConvertedLines(lines, reportTarget, fx);
}

const addOrNull = (current: number | null, delta: number | null): number | null =>
  current === null || delta === null ? null : current + delta;

const minusOrNull = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a - b);

const scaleOrNull = (current: number | null, factor: number): number | null =>
  current === null ? null : current * factor;

function createLot(accountId: string, instrument: InstrumentRef, priceUnit: 1 | 100): UnifiedPositionLot {
  return {
    key: `${accountId}::${instrument.instrumentId}`,
    accountId,
    instrument,
    priceUnit,
    quantity: 0,
    openCostNative: 0,
    openCostArs: 0,
    openCostUsdMep: 0,
    openCostUsdCcl: 0,
    avgCostNative: null,
    realizedPnlNative: 0,
    realizedPnlArs: 0,
    realizedPnlUsdMep: 0,
    realizedPnlUsdCcl: 0,
    couponsNative: 0,
    couponsArs: 0,
    couponsUsdMep: 0,
    couponsUsdCcl: 0,
    dividendsNative: 0,
    dividendsArs: 0,
    dividendsUsdMep: 0,
    dividendsUsdCcl: 0,
    feesNative: 0,
    taxesNative: 0,
    firstBuyDate: null,
    tranches: [],
    fifoRealizedArs: 0,
    fifoRealizedUsdMep: 0,
    hasMissingFx: false,
    hasMissingCost: false,
  };
}

function refreshAvgCost(lot: UnifiedPositionLot): void {
  lot.avgCostNative =
    lot.quantity > EPS && lot.openCostNative !== null
      ? (lot.openCostNative / lot.quantity) * lot.priceUnit
      : null;
}

function resetClosedLotCosts(lot: UnifiedPositionLot): void {
  lot.quantity = 0;
  lot.openCostNative = 0;
  lot.openCostArs = 0;
  lot.openCostUsdMep = 0;
  lot.openCostUsdCcl = 0;
  lot.avgCostNative = null;
  lot.tranches = [];
  lot.hasMissingFx = false;
  lot.hasMissingCost = false;
}

function defaultPriceUnit(instrument: InstrumentRef): 1 | 100 {
  return instrument.assetKind === "bond" ||
    instrument.assetKind === "on" ||
    instrument.assetKind === "provincial"
    ? 100
    : 1;
}

/**
 * Construye el libro unificado de posiciones y caja a una fecha dada a partir del stream
 * crudo de eventos append-only (resolviendo reversiones automáticamente).
 */
export function buildUnifiedBook(events: readonly PortfolioEvent[], asOfISO: string): UnifiedBookState {
  const { active, reversedIds, auditLog } = resolveActiveEvents(events);
  const lots = new Map<string, UnifiedPositionLot>();
  const oversold: OversoldWarning[] = [];
  const wrongAccount: WrongAccountWarning[] = [];
  const effectiveSellRatios = new Map<string, number>();
  const missingFxEventIds = new Set<string>();
  const missingCostIds = new Set<string>();

  const getLot = (accountId: string, instrument: InstrumentRef, priceUnit?: 1 | 100): UnifiedPositionLot => {
    const key = `${accountId}::${instrument.instrumentId}`;
    let lot = lots.get(key);
    if (!lot) {
      lot = createLot(accountId, instrument, priceUnit ?? defaultPriceUnit(instrument));
      lots.set(key, lot);
    } else if (priceUnit !== undefined) {
      lot.priceUnit = priceUnit;
    }
    return lot;
  };

  // Entre cuentas propias las compras viajan con su fecha y su costo. La entrada se lee antes que la salida.
  const alreadyTaken = new Set<string>();
  const transferKey = (from: string, to: string | undefined, ev: { tradeDate: string; quantity: number; instrument: InstrumentRef }) =>
    `${from}>${to ?? ""}|${ev.tradeDate}|${ev.quantity}|${ev.instrument.instrumentId}`;
  const takeFromSource = (ev: TransferInEvent): CostTranche[] | null => {
    if (ev.counterpartyAccountId === undefined) return null;
    const source = lots.get(`${ev.counterpartyAccountId}::${ev.instrument.instrumentId}`);
    const key = transferKey(ev.counterpartyAccountId, ev.accountId, ev);
    if (!source || source.quantity < ev.quantity - EPS || alreadyTaken.has(key)) return null;
    alreadyTaken.add(key);
    return consumeFifo(source.tranches, ev.quantity);
  };

  /**
   * Lo que le falta a una cuenta para una salida se trae, con su costo, de las otras que tienen el papel. La
   * tenencia de la pantalla junta las cuentas: si acá la venta se recortara, los dos libros no cerrarían.
   */
  const coverFromOtherAccounts = (lot: UnifiedPositionLot, wanted: number, ev: PortfolioEvent): void => {
    let missing = wanted - lot.quantity;
    // Una diferencia de redondeo no es una venta en otra cuenta.
    if (missing <= Math.max(EPS, wanted * 1e-9)) return;
    const heldIn: string[] = [];
    let covered = 0;
    for (const source of lots.values()) {
      if (missing <= EPS) break;
      if (source === lot || source.instrument.instrumentId !== lot.instrument.instrumentId || source.quantity <= EPS) continue;
      const quantity = Math.min(missing, source.quantity);
      const share = quantity / source.quantity;
      for (const cost of ["openCostNative", "openCostArs", "openCostUsdMep", "openCostUsdCcl"] as const) {
        lot[cost] = addOrNull(lot[cost], scaleOrNull(source[cost], share));
        source[cost] = scaleOrNull(source[cost], 1 - share);
      }
      lot.tranches.push(...consumeFifo(source.tranches, quantity));
      lot.hasMissingFx ||= source.hasMissingFx;
      lot.hasMissingCost ||= source.hasMissingCost;
      if (source.firstBuyDate !== null && (lot.firstBuyDate === null || source.firstBuyDate < lot.firstBuyDate)) lot.firstBuyDate = source.firstBuyDate;
      lot.quantity += quantity;
      source.quantity -= quantity;
      if (source.quantity <= EPS) resetClosedLotCosts(source);
      else refreshAvgCost(source);
      heldIn.push(source.accountId);
      covered += quantity;
      missing -= quantity;
    }
    if (covered <= EPS) return;
    lot.tranches.sort(byPurchaseDate);
    refreshAvgCost(lot);
    wrongAccount.push({ eventId: ev.id, accountId: lot.accountId, heldInAccountIds: heldIn, symbol: lot.instrument.symbol, date: ev.tradeDate, quantity: covered });
  };

  for (const ev of active) {
    switch (ev.type) {
      case "BUY": {
        if (ev.tradeDate > asOfISO) break;
        const lot = getLot(ev.accountId, ev.instrument, ev.priceUnit);
        const feesNative = sumLinesInCurrency(ev.fees, ev.settlementCurrency, ev.fxRefs) ?? sumLines(ev.fees, ev.settlementCurrency);
        const taxesNative = sumLinesInCurrency(ev.taxes, ev.settlementCurrency, ev.fxRefs) ?? sumLines(ev.taxes, ev.settlementCurrency);
        const grossArs = convertCurrency(ev.grossAmount, ev.settlementCurrency, "ARS", ev.fxRefs);
        const grossMep = convertCurrency(ev.grossAmount, ev.settlementCurrency, "MEP", ev.fxRefs);
        const grossCcl = convertCurrency(ev.grossAmount, ev.settlementCurrency, "CCL", ev.fxRefs);
        const feeTaxArs = sumConvertedLines([...ev.fees, ...ev.taxes], "ARS", ev.fxRefs);
        const feeTaxMep = sumConvertedLines([...ev.fees, ...ev.taxes], "MEP", ev.fxRefs);
        const feeTaxCcl = sumConvertedLines([...ev.fees, ...ev.taxes], "CCL", ev.fxRefs);

        const costNative = ev.grossAmount + feesNative + taxesNative;
        const costArs = addOrNull(grossArs, feeTaxArs);
        const costMep = addOrNull(grossMep, feeTaxMep);
        const costCcl = addOrNull(grossCcl, feeTaxCcl);

        if (costArs === null || costMep === null || costCcl === null) {
          lot.hasMissingFx = true;
          missingFxEventIds.add(ev.id);
        }

        lot.quantity += ev.quantity;
        lot.tranches.push({ date: ev.tradeDate, quantity: ev.quantity, costNative, costArs, costUsdMep: costMep });
        lot.openCostNative = addOrNull(lot.openCostNative, costNative);
        lot.openCostArs = addOrNull(lot.openCostArs, costArs);
        lot.openCostUsdMep = addOrNull(lot.openCostUsdMep, costMep);
        lot.openCostUsdCcl = addOrNull(lot.openCostUsdCcl, costCcl);
        lot.feesNative += feesNative;
        lot.taxesNative += taxesNative;
        lot.firstBuyDate ??= ev.tradeDate;
        refreshAvgCost(lot);
        break;
      }

      case "SELL": {
        if (ev.tradeDate > asOfISO) break;
        const lot = getLot(ev.accountId, ev.instrument, ev.priceUnit);
        coverFromOtherAccounts(lot, ev.quantity, ev);
        const available = lot.quantity;
        if (ev.quantity > available + EPS) {
          const excessQty = Math.max(0, ev.quantity - available);
          oversold.push({
            eventId: ev.id,
            accountId: ev.accountId,
            instrumentId: ev.instrument.instrumentId,
            symbol: ev.instrument.symbol,
            date: ev.tradeDate,
            requestedQty: ev.quantity,
            availableQty: available,
            excessQty,
          });
        }
        const effectiveRatio = available <= EPS ? 0 : Math.min(1, available / ev.quantity);
        if (effectiveRatio < 1) {
          effectiveSellRatios.set(ev.id, effectiveRatio);
        }
        const sold = ev.quantity * effectiveRatio;
        if (sold <= EPS) break;

        const costShare = Math.min(1, sold / available);
        const feesNative =
          (sumLinesInCurrency(ev.fees, ev.settlementCurrency, ev.fxRefs) ?? sumLines(ev.fees, ev.settlementCurrency)) *
          effectiveRatio;
        const taxesNative =
          (sumLinesInCurrency(ev.taxes, ev.settlementCurrency, ev.fxRefs) ?? sumLines(ev.taxes, ev.settlementCurrency)) *
          effectiveRatio;
        const scaledGross = ev.grossAmount * effectiveRatio;
        const proceedsNative = scaledGross - feesNative - taxesNative;

        const grossArs = convertCurrency(scaledGross, ev.settlementCurrency, "ARS", ev.fxRefs);
        const grossMep = convertCurrency(scaledGross, ev.settlementCurrency, "MEP", ev.fxRefs);
        const grossCcl = convertCurrency(scaledGross, ev.settlementCurrency, "CCL", ev.fxRefs);
        const feeTaxArs = scaleOrNull(sumConvertedLines([...ev.fees, ...ev.taxes], "ARS", ev.fxRefs), effectiveRatio);
        const feeTaxMep = scaleOrNull(sumConvertedLines([...ev.fees, ...ev.taxes], "MEP", ev.fxRefs), effectiveRatio);
        const feeTaxCcl = scaleOrNull(sumConvertedLines([...ev.fees, ...ev.taxes], "CCL", ev.fxRefs), effectiveRatio);

        const proceedsArs = grossArs === null || feeTaxArs === null ? null : grossArs - feeTaxArs;
        const proceedsMep = grossMep === null || feeTaxMep === null ? null : grossMep - feeTaxMep;
        const proceedsCcl = grossCcl === null || feeTaxCcl === null ? null : grossCcl - feeTaxCcl;

        const costOutNative = scaleOrNull(lot.openCostNative, costShare);
        const costOutArs = scaleOrNull(lot.openCostArs, costShare);
        const costOutMep = scaleOrNull(lot.openCostUsdMep, costShare);
        const costOutCcl = scaleOrNull(lot.openCostUsdCcl, costShare);

        if (proceedsArs === null || proceedsMep === null || proceedsCcl === null) {
          missingFxEventIds.add(ev.id);
        }

        if (costOutNative !== null) {
          lot.realizedPnlNative += proceedsNative - costOutNative;
        }
        lot.realizedPnlArs =
          lot.realizedPnlArs === null || proceedsArs === null || costOutArs === null
            ? null
            : lot.realizedPnlArs + (proceedsArs - costOutArs);
        lot.realizedPnlUsdMep =
          lot.realizedPnlUsdMep === null || proceedsMep === null || costOutMep === null
            ? null
            : lot.realizedPnlUsdMep + (proceedsMep - costOutMep);
        lot.realizedPnlUsdCcl =
          lot.realizedPnlUsdCcl === null || proceedsCcl === null || costOutCcl === null
            ? null
            : lot.realizedPnlUsdCcl + (proceedsCcl - costOutCcl);

        const fifoSold = consumeFifo(lot.tranches, sold);
        lot.fifoRealizedArs = addOrNull(lot.fifoRealizedArs, minusOrNull(proceedsArs, trancheCost(fifoSold, "costArs")));
        lot.fifoRealizedUsdMep = addOrNull(lot.fifoRealizedUsdMep, minusOrNull(proceedsMep, trancheCost(fifoSold, "costUsdMep")));

        lot.openCostNative = lot.openCostNative === null || costOutNative === null ? null : lot.openCostNative - costOutNative;
        lot.openCostArs = lot.openCostArs === null || costOutArs === null ? null : lot.openCostArs - costOutArs;
        lot.openCostUsdMep =
          lot.openCostUsdMep === null || costOutMep === null ? null : lot.openCostUsdMep - costOutMep;
        lot.openCostUsdCcl =
          lot.openCostUsdCcl === null || costOutCcl === null ? null : lot.openCostUsdCcl - costOutCcl;

        lot.feesNative += feesNative;
        lot.taxesNative += taxesNative;
        lot.quantity -= sold;

        if (lot.quantity <= EPS) {
          resetClosedLotCosts(lot);
        } else {
          refreshAvgCost(lot);
        }
        break;
      }

      case "TRANSFER_IN": {
        if (ev.tradeDate > asOfISO) break;
        const lot = getLot(ev.accountId, ev.instrument);
        const nativeFromCarry =
          ev.carryCostNative ??
          (ev.instrument.quoteCurrency === "ARS"
            ? ev.carryCostArs
            : ev.instrument.quoteCurrency === "USD_MEP"
              ? ev.carryCostUsdMep
              : ev.carryCostArs !== null && validFx(ev.fxRefs.ccl)
                ? ev.carryCostArs / ev.fxRefs.ccl
                : null);
        const carryCcl =
          ev.carryCostArs !== null && validFx(ev.fxRefs.ccl)
            ? ev.carryCostArs / ev.fxRefs.ccl
            : ev.carryCostUsdMep !== null && validFx(ev.fxRefs.mep) && validFx(ev.fxRefs.ccl)
              ? (ev.carryCostUsdMep * ev.fxRefs.mep) / ev.fxRefs.ccl
              : null;

        if (nativeFromCarry === null && ev.carryCostArs === null && ev.carryCostUsdMep === null) {
          lot.hasMissingCost = true;
          missingCostIds.add(ev.instrument.instrumentId);
        }
        lot.quantity += ev.quantity;
        lot.tranches.push(
          ...(takeFromSource(ev) ?? [
            {
              date: ev.snapshot ? null : ev.tradeDate,
              quantity: ev.quantity,
              costNative: nativeFromCarry,
              costArs: ev.carryCostArs,
              costUsdMep: ev.carryCostUsdMep,
            },
          ])
        );
        lot.tranches.sort(byPurchaseDate);
        lot.openCostNative = addOrNull(lot.openCostNative, nativeFromCarry);
        lot.openCostArs = addOrNull(lot.openCostArs, ev.carryCostArs);
        lot.openCostUsdMep = addOrNull(lot.openCostUsdMep, ev.carryCostUsdMep);
        lot.openCostUsdCcl = addOrNull(lot.openCostUsdCcl, carryCcl);
        lot.firstBuyDate ??= ev.tradeDate;
        refreshAvgCost(lot);
        break;
      }

      case "TRANSFER_OUT": {
        if (ev.tradeDate > asOfISO) break;
        const lot = getLot(ev.accountId, ev.instrument);
        coverFromOtherAccounts(lot, ev.quantity, ev);
        const available = lot.quantity;
        if (ev.quantity > available + EPS) {
          oversold.push({
            eventId: ev.id,
            accountId: ev.accountId,
            instrumentId: ev.instrument.instrumentId,
            symbol: ev.instrument.symbol,
            date: ev.tradeDate,
            requestedQty: ev.quantity,
            availableQty: available,
            excessQty: ev.quantity - available,
          });
        }
        const transferred = Math.min(available, ev.quantity);
        if (transferred <= EPS) break;
        const remainFactor = Math.max(0, 1 - transferred / available);
        lot.openCostNative = scaleOrNull(lot.openCostNative, remainFactor);
        lot.openCostArs = scaleOrNull(lot.openCostArs, remainFactor);
        lot.openCostUsdMep = scaleOrNull(lot.openCostUsdMep, remainFactor);
        lot.openCostUsdCcl = scaleOrNull(lot.openCostUsdCcl, remainFactor);
        lot.quantity -= transferred;
        const moved = transferKey(ev.accountId, ev.counterpartyAccountId, ev);
        if (!alreadyTaken.delete(moved)) consumeFifo(lot.tranches, transferred);
        if (lot.quantity <= EPS) {
          resetClosedLotCosts(lot);
        } else {
          refreshAvgCost(lot);
        }
        break;
      }

      case "AMORTIZATION": {
        // Se reconoce desde recordDate (ex-amortización) para acompañar el derecho en receivables.
        if (ev.recordDate > asOfISO) break;
        const lot = getLot(ev.accountId, ev.instrument);
        if (!(ev.residualBeforePer100 > 0) || !(ev.amortUnitsPer100 > 0)) break;
        const payCurrency = ev.instrument.paymentCurrency;
        const feeTaxNative =
          sumLinesInCurrency([...ev.fees, ...ev.taxes], payCurrency, ev.fxRefs) ??
          sumLines([...ev.fees, ...ev.taxes], payCurrency);
        const netProceedsNative = ev.grossAmount - feeTaxNative;

        const grossArs = convertCurrency(ev.grossAmount, payCurrency, "ARS", ev.fxRefs);
        const grossMep = convertCurrency(ev.grossAmount, payCurrency, "MEP", ev.fxRefs);
        const grossCcl = convertCurrency(ev.grossAmount, payCurrency, "CCL", ev.fxRefs);
        const feeTaxArs = sumConvertedLines([...ev.fees, ...ev.taxes], "ARS", ev.fxRefs);
        const feeTaxMep = sumConvertedLines([...ev.fees, ...ev.taxes], "MEP", ev.fxRefs);
        const feeTaxCcl = sumConvertedLines([...ev.fees, ...ev.taxes], "CCL", ev.fxRefs);

        const netArs = grossArs === null || feeTaxArs === null ? null : grossArs - feeTaxArs;
        const netMep = grossMep === null || feeTaxMep === null ? null : grossMep - feeTaxMep;
        const netCcl = grossCcl === null || feeTaxCcl === null ? null : grossCcl - feeTaxCcl;

        if (netArs === null || netMep === null || netCcl === null) {
          missingFxEventIds.add(ev.id);
        }

        const f = Math.min(1, ev.amortUnitsPer100 / ev.residualBeforePer100);
        const costReducedNative = scaleOrNull(lot.openCostNative, f);
        const costReducedArs = scaleOrNull(lot.openCostArs, f);
        const costReducedMep = scaleOrNull(lot.openCostUsdMep, f);
        const costReducedCcl = scaleOrNull(lot.openCostUsdCcl, f);

        if (costReducedNative !== null) {
          lot.realizedPnlNative += netProceedsNative - costReducedNative;
        }
        lot.realizedPnlArs =
          lot.realizedPnlArs === null || netArs === null || costReducedArs === null
            ? null
            : lot.realizedPnlArs + (netArs - costReducedArs);
        lot.realizedPnlUsdMep =
          lot.realizedPnlUsdMep === null || netMep === null || costReducedMep === null
            ? null
            : lot.realizedPnlUsdMep + (netMep - costReducedMep);
        lot.realizedPnlUsdCcl =
          lot.realizedPnlUsdCcl === null || netCcl === null || costReducedCcl === null
            ? null
            : lot.realizedPnlUsdCcl + (netCcl - costReducedCcl);

        lot.openCostNative =
          lot.openCostNative === null || costReducedNative === null ? null : lot.openCostNative - costReducedNative;
        lot.openCostArs =
          lot.openCostArs === null || costReducedArs === null ? null : lot.openCostArs - costReducedArs;
        lot.openCostUsdMep =
          lot.openCostUsdMep === null || costReducedMep === null ? null : lot.openCostUsdMep - costReducedMep;
        lot.openCostUsdCcl =
          lot.openCostUsdCcl === null || costReducedCcl === null ? null : lot.openCostUsdCcl - costReducedCcl;
        lot.fifoRealizedArs = addOrNull(lot.fifoRealizedArs, minusOrNull(netArs, scaleOrNull(trancheCost(lot.tranches, "costArs"), f)));
        lot.fifoRealizedUsdMep = addOrNull(lot.fifoRealizedUsdMep, minusOrNull(netMep, scaleOrNull(trancheCost(lot.tranches, "costUsdMep"), f)));
        scaleTranches(lot.tranches, { cost: 1 - f });
        // La cantidad permanece en nominales originales (convención argentina).
        refreshAvgCost(lot);
        break;
      }

      case "COUPON": {
        if (ev.recordDate > asOfISO) break;
        const lot = getLot(ev.accountId, ev.instrument);
        const payCurrency = ev.instrument.paymentCurrency;
        const feeTaxNative =
          sumLinesInCurrency([...ev.fees, ...ev.taxes], payCurrency, ev.fxRefs) ??
          sumLines([...ev.fees, ...ev.taxes], payCurrency);
        const netNative = ev.grossAmount - feeTaxNative;

        const grossArs = convertCurrency(ev.grossAmount, payCurrency, "ARS", ev.fxRefs);
        const grossMep = convertCurrency(ev.grossAmount, payCurrency, "MEP", ev.fxRefs);
        const grossCcl = convertCurrency(ev.grossAmount, payCurrency, "CCL", ev.fxRefs);
        const feeTaxArs = sumConvertedLines([...ev.fees, ...ev.taxes], "ARS", ev.fxRefs);
        const feeTaxMep = sumConvertedLines([...ev.fees, ...ev.taxes], "MEP", ev.fxRefs);
        const feeTaxCcl = sumConvertedLines([...ev.fees, ...ev.taxes], "CCL", ev.fxRefs);

        const netArs = grossArs === null || feeTaxArs === null ? null : grossArs - feeTaxArs;
        const netMep = grossMep === null || feeTaxMep === null ? null : grossMep - feeTaxMep;
        const netCcl = grossCcl === null || feeTaxCcl === null ? null : grossCcl - feeTaxCcl;

        if (netArs === null || netMep === null || netCcl === null) {
          missingFxEventIds.add(ev.id);
        }

        lot.couponsNative += netNative;
        lot.couponsArs = addOrNull(lot.couponsArs, netArs);
        lot.couponsUsdMep = addOrNull(lot.couponsUsdMep, netMep);
        lot.couponsUsdCcl = addOrNull(lot.couponsUsdCcl, netCcl);
        break;
      }

      case "DIVIDEND": {
        const triggerDate = ev.exDate ?? ev.tradeDate;
        if (triggerDate > asOfISO) break;
        const lot = getLot(ev.accountId, ev.instrument);
        const payCurrency = ev.settlementCurrency;
        const feeTaxNative =
          sumLinesInCurrency([...ev.fees, ...ev.taxes], payCurrency, ev.fxRefs) ??
          sumLines([...ev.fees, ...ev.taxes], payCurrency);
        const netNative = ev.grossAmount - feeTaxNative;

        const grossArs = convertCurrency(ev.grossAmount, payCurrency, "ARS", ev.fxRefs);
        const grossMep = convertCurrency(ev.grossAmount, payCurrency, "MEP", ev.fxRefs);
        const grossCcl = convertCurrency(ev.grossAmount, payCurrency, "CCL", ev.fxRefs);
        const feeTaxArs = sumConvertedLines([...ev.fees, ...ev.taxes], "ARS", ev.fxRefs);
        const feeTaxMep = sumConvertedLines([...ev.fees, ...ev.taxes], "MEP", ev.fxRefs);
        const feeTaxCcl = sumConvertedLines([...ev.fees, ...ev.taxes], "CCL", ev.fxRefs);

        const netArs = grossArs === null || feeTaxArs === null ? null : grossArs - feeTaxArs;
        const netMep = grossMep === null || feeTaxMep === null ? null : grossMep - feeTaxMep;
        const netCcl = grossCcl === null || feeTaxCcl === null ? null : grossCcl - feeTaxCcl;

        if (netArs === null || netMep === null || netCcl === null) {
          missingFxEventIds.add(ev.id);
        }

        lot.dividendsNative += netNative;
        lot.dividendsArs = addOrNull(lot.dividendsArs, netArs);
        lot.dividendsUsdMep = addOrNull(lot.dividendsUsdMep, netMep);
        lot.dividendsUsdCcl = addOrNull(lot.dividendsUsdCcl, netCcl);
        break;
      }

      case "SPLIT": {
        if (ev.effectiveDate > asOfISO || !(ev.factor > 0)) break;
        const lot = getLot(ev.accountId, ev.instrument);
        if (lot.quantity <= EPS) break;
        // Factor 0.5 => split 2:1 (la cantidad se duplica y el costo total queda invariante).
        lot.quantity = lot.quantity / ev.factor;
        scaleTranches(lot.tranches, { quantity: 1 / ev.factor });
        refreshAvgCost(lot);
        break;
      }

      case "ADJUST": {
        if (ev.tradeDate > asOfISO) break;
        if (ev.instrument !== null && ev.quantityDelta !== null) {
          const lot = getLot(ev.accountId, ev.instrument);
          if (ev.quantityDelta < 0) coverFromOtherAccounts(lot, -ev.quantityDelta, ev);
          const before = lot.quantity;
          lot.quantity = Math.max(0, lot.quantity + ev.quantityDelta);
          // El ajuste mantiene el costo por unidad, el promedio y el de cada compra: corregir una carga no crea un resultado.
          if (before > EPS) {
            const factor = lot.quantity / before;
            scaleTranches(lot.tranches, { quantity: factor, cost: factor });
            lot.openCostNative = scaleOrNull(lot.openCostNative, factor);
            lot.openCostArs = scaleOrNull(lot.openCostArs, factor);
            lot.openCostUsdMep = scaleOrNull(lot.openCostUsdMep, factor);
            lot.openCostUsdCcl = scaleOrNull(lot.openCostUsdCcl, factor);
          } else if (lot.quantity > EPS) {
            lot.openCostNative = lot.openCostArs = lot.openCostUsdMep = lot.openCostUsdCcl = null;
            lot.hasMissingCost = true;
            missingCostIds.add(ev.instrument.instrumentId);
            lot.tranches.push({ date: null, quantity: lot.quantity, costNative: null, costArs: null, costUsdMep: null });
          }
          if (lot.quantity <= EPS) {
            resetClosedLotCosts(lot);
          } else {
            refreshAvgCost(lot);
          }
        }
        break;
      }

      case "DEPOSIT":
      case "WITHDRAWAL":
      case "FX_CONVERSION":
      case "FEE":
      case "TAX":
      case "CAUCION_OPEN":
      case "CAUCION_MATURE":
        break;
    }
  }

  const cash = buildCashLedger(active, asOfISO, effectiveSellRatios);

  return {
    asOfDate: asOfISO,
    lots: Array.from(lots.values()).sort((a, b) => a.key.localeCompare(b.key)),
    cash,
    oversold,
    wrongAccount,
    missingFxEventIds: Array.from(missingFxEventIds),
    missingCostIds: Array.from(missingCostIds),
    reversedIds: Array.from(reversedIds),
    auditLog,
  };
}

export interface EvaluateUnifiedPortfolioParams {
  asOfISO: string;
  reportCurrency: ReportCurrency;
  pricesByInstrumentId: Readonly<Record<string, MarketPriceInput>>;
  liveFx: { mep: number | null; ccl: number | null };
}

/**
 * Valúa el libro unificado en `reportCurrency` respetando la invariante patrimonial del RFC §2.4:
 * los precios teóricos (DCF) nunca suman al `NAV` y la falta de FX nunca usa un fallback arbitrario.
 */
export function evaluateUnifiedPortfolio(
  book: UnifiedBookState,
  params: EvaluateUnifiedPortfolioParams
): UnifiedValuationSnapshot {
  const { asOfISO, reportCurrency, pricesByInstrumentId, liveFx } = params;

  const missingPriceIds = new Set<string>();
  const staleIds = new Set<string>();
  const priceReturnOnlyIds = new Set<string>();
  const excludedByReason: Record<string, string[]> = {};
  const addExclusion = (reason: string, id: string): void => {
    const list = excludedByReason[reason] ?? [];
    if (!list.includes(id)) list.push(id);
    excludedByReason[reason] = list;
  };

  let positionsTotal = 0;
  let freshPricedPositionsTotal = 0;
  let pricedCount = 0;
  let theoreticalTotal = 0;

  const evaluatedRaw: Array<Omit<EvaluatedPosition, "weightPct">> = [];
  const openLots = book.lots.filter((l) => l.quantity > EPS);

  for (const lot of openLots) {
    const id = lot.instrument.instrumentId;
    const priceInput = pricesByInstrumentId[id];
    const priceUnit = priceInput?.priceUnit ?? lot.priceUnit;
    const quoteCurrency = priceInput?.currency ?? lot.instrument.quoteCurrency;

    let marketValue: ValuationResult<number>;
    if (!priceInput || priceInput.marketStatus === "missing" || priceInput.price === null || !Number.isFinite(priceInput.price)) {
      missingPriceIds.add(id);
      addExclusion("sin_precio_mercado", id);
      marketValue = {
        value: null,
        marketStatus: "missing",
        priceDate: priceInput?.priceDate ?? null,
        source: priceInput?.source ?? "none",
        isTheoretical: false,
        warnings: ["Sin precio real de mercado; excluido del NAV."],
      };
    } else {
      const nativeVal = (lot.quantity / priceUnit) * priceInput.price;
      const converted = convertCurrency(nativeVal, quoteCurrency, reportCurrency, liveFx);
      if (converted === null) {
        addExclusion("sin_fx_valuacion", id);
        marketValue = {
          value: null,
          marketStatus: priceInput.marketStatus,
          priceDate: priceInput.priceDate,
          source: priceInput.source,
          isTheoretical: false,
          warnings: [`Sin tipo de cambio para convertir ${quoteCurrency} a ${reportCurrency}.`],
        };
      } else {
        const warnings: string[] = [];
        if (priceInput.marketStatus === "stale") {
          staleIds.add(id);
          warnings.push("Precio desactualizado (stale).");
        } else {
          freshPricedPositionsTotal += converted;
        }
        positionsTotal += converted;
        pricedCount += 1;
        marketValue = {
          value: converted,
          marketStatus: priceInput.marketStatus,
          priceDate: priceInput.priceDate,
          source: priceInput.source,
          isTheoretical: false,
          warnings,
        };
      }
    }

    let theoreticalValue: ValuationResult<number> | null = null;
    if (priceInput?.theoreticalPrice !== undefined && priceInput.theoreticalPrice !== null && Number.isFinite(priceInput.theoreticalPrice)) {
      const theoNative = (lot.quantity / priceUnit) * priceInput.theoreticalPrice;
      const theoConverted = convertCurrency(theoNative, quoteCurrency, reportCurrency, liveFx);
      theoreticalValue = {
        value: theoConverted,
        marketStatus: priceInput.marketStatus,
        priceDate: priceInput.priceDate,
        source: priceInput.theoreticalSource ?? "theoretical",
        isTheoretical: true,
        warnings: ["Valor teórico (modelo): no suma al NAV."],
      };
      if (theoConverted !== null) theoreticalTotal += theoConverted;
    }

    if (
      (lot.instrument.assetKind === "stock" || lot.instrument.assetKind === "cedear") &&
      lot.dividendsNative <= EPS
    ) {
      priceReturnOnlyIds.add(id);
    }

    const costBasis =
      reportCurrency === "ARS"
        ? lot.openCostArs
        : reportCurrency === "MEP"
          ? lot.openCostUsdMep
          : lot.openCostUsdCcl;
    const unrealizedPnl =
      marketValue.value !== null && costBasis !== null ? marketValue.value - costBasis : null;

    evaluatedRaw.push({
      lot,
      marketValue,
      theoreticalValue,
      costBasis,
      unrealizedPnl,
    });
  }

  // Caja neta trade-date (available + pendingT1), cauciones abiertas y derechos ex-cupón.
  let navFxMissing = false;
  let cashTotal = 0;
  for (const b of book.cash.balances) {
    if (Math.abs(b.netTotal) < EPS) continue;
    const converted = convertCurrency(b.netTotal, b.currency, reportCurrency, liveFx);
    if (converted === null) {
      navFxMissing = true;
      addExclusion("sin_fx_caja", `${b.accountId}:${b.currency}`);
    } else {
      cashTotal += converted;
    }
  }

  let caucionesTotal = 0;
  for (const c of book.cash.openCauciones) {
    const converted = convertCurrency(c.carryingValue, c.currency, reportCurrency, liveFx);
    if (converted === null) {
      navFxMissing = true;
      addExclusion("sin_fx_caucion", c.caucionId);
    } else {
      caucionesTotal += converted;
    }
  }

  let receivablesTotal = 0;
  for (const r of book.cash.receivables) {
    const converted = convertCurrency(r.netAmount, r.currency, reportCurrency, liveFx);
    if (converted === null) {
      navFxMissing = true;
      addExclusion("sin_fx_derecho_cobro", r.eventId);
    } else {
      receivablesTotal += converted;
    }
  }

  const nav = navFxMissing ? null : positionsTotal + cashTotal + caucionesTotal + receivablesTotal;

  const positions: EvaluatedPosition[] = evaluatedRaw.map((p) => ({
    ...p,
    weightPct:
      p.marketValue.value !== null && nav !== null && nav > EPS
        ? (p.marketValue.value / nav) * 100
        : null,
  }));

  // Lo que no tiene precio pesa por lo que costó: sin eso, una cartera con un activo sin precio daría 100%.
  const unvalued = evaluatedRaw.filter((p) => p.marketValue.value === null);
  const unvaluedCost = unvalued.reduce((s, p) => s + (p.costBasis ?? 0), 0);
  const isMeasurable = nav !== null && unvalued.every((p) => p.costBasis !== null && p.costBasis > 0);
  let coveragePct: number | null = null;
  if (openLots.length === 0 && !navFxMissing) {
    coveragePct = 100;
  } else if (isMeasurable) {
    const whole = nav + unvaluedCost;
    const covered = freshPricedPositionsTotal + cashTotal + caucionesTotal + receivablesTotal;
    coveragePct = whole > EPS ? Math.max(0, Math.min(100, (covered / whole) * 100)) : 0;
  }

  const quality: DataQualityMeta = {
    asOfDate: asOfISO,
    coveragePct,
    pricedCount,
    missingPriceIds: Array.from(missingPriceIds),
    staleIds: Array.from(staleIds),
    missingFxEventIds: book.missingFxEventIds,
    missingCostIds: book.missingCostIds,
    priceReturnOnlyIds: Array.from(priceReturnOnlyIds),
    negativeCashAccounts: book.cash.negativeCashAccounts,
    excludedByReason,
    // Acá no hay contra qué comparar: los dos controles los hace `valuePortfolio`.
    reconciliationDiff: null,
    resultGaps: [],
  };

  return {
    asOfDate: asOfISO,
    reportCurrency,
    nav,
    positionsTotal,
    cashTotal,
    caucionesTotal,
    receivablesTotal,
    theoreticalTotal,
    positions,
    quality,
  };
}
