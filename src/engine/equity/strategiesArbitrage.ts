/**
 * Estrategias de microestructura y arbitraje en acciones y CEDEARs:
 *
 * 1) Especies ARS / D (MEP) / C (CCL) de CEDEARs: dólar implícito punta a punta neto de comisión,
 *    ventaja ejecutable contra el MEP/CCL de bonos y canje implícito C↔D en CEDEARs vs bonos.
 * 2) Paridad local vs Nueva York (ADRs y CEDEARs líquidos): CCL implícito por puntas, spread
 *    bid/ask y desvío ejecutable neto de costos contra el CCL de bonos.
 *
 * Reutiliza `cedearSpeciesFx` y `readImpliedFx` para mantener una sola cuenta de dólar implícito.
 * Módulo puro: sin React, Next, red ni variables de entorno.
 */
import type { MarketSessionAR } from "@/lib/calendarAR";
import { computeQuoteMid, hasTwoSidedBook } from "@/lib/quoteMid";
import type { EquityList } from "@/types/equity";
import { cedearSpeciesFx, hasEnoughOperations, type SpeciesQuote } from "./cedearSpecies";
import { readImpliedFx } from "./impliedFx";

export interface SpeciesArbitrageInput {
  symbol: string;
  name: string;
  ars: SpeciesQuote;
  mep: SpeciesQuote | null;
  ccl: SpeciesQuote | null;
  medianUsd: number | null;
  isThin: boolean;
}

export interface SpeciesArbitrageRow {
  symbol: string;
  name: string;
  medianUsd: number | null;
  isThin: boolean;
  arsOps: number | null;
  mepOps: number | null;
  cclOps: number | null;
  /** MEP implícito mid/último del CEDEAR. */
  impliedMep: number | null;
  mepBasis: "mid" | "ultimo" | null;
  vsBondMepPct: number | null;
  /** Comprar MEP vía CEDEAR (paga ask ARS, cobra bid D) neto de comisión por pata. */
  netBuyMep: number | null;
  /** Ventaja en % de comprar MEP vía este CEDEAR vs el MEP de bonos (positivo = más barato que bonos). */
  buyMepEdgePct: number | null;
  /** Vender MEP vía CEDEAR (paga ask D, cobra bid ARS) neto de comisión por pata. */
  netSellMep: number | null;
  /** Ventaja en % de vender MEP vía este CEDEAR vs el MEP de bonos (positivo = vendés más caro que bonos). */
  sellMepEdgePct: number | null;
  /** CCL implícito mid/último del CEDEAR. */
  impliedCcl: number | null;
  cclBasis: "mid" | "ultimo" | null;
  vsBondCclPct: number | null;
  netBuyCcl: number | null;
  buyCclEdgePct: number | null;
  netSellCcl: number | null;
  sellCclEdgePct: number | null;
  /** Canje implícito mid `D / C - 1` en %, equivalente a `CCL / MEP - 1` en bonos. */
  midCanjePct: number | null;
  /** Costo ejecutable MEP → Cable (`ask_D / bid_C - 1`, neto de comisión), en %. */
  canjeMepToCclPct: number | null;
  /** Ahorro en pp de pasar MEP → Cable por este CEDEAR vs canje de bonos (positivo = más barato). */
  canjeMepToCclEdgePp: number | null;
  /** Rendimiento ejecutable Cable → MEP (`bid_D / ask_C - 1`, neto de comisión), en %. */
  canjeCclToMepPct: number | null;
  /** Mejora en pp de bajar Cable → MEP por este CEDEAR vs canje de bonos (positivo = mejor). */
  canjeCclToMepEdgePp: number | null;
  /** Mejor ventaja ejecutable disponible en cualquiera de las rutas, en %. */
  bestEdgePct: number | null;
}

export interface ParityArbitrageInput {
  list: EquityList;
  symbol: string;
  name: string;
  usSymbol: string;
  ratio: number;
  arsLast: number | null;
  arsBid: number | null;
  arsAsk: number | null;
  nyLast: number | null;
  operations: number | null;
  medianUsd: number | null;
  isThin: boolean;
  priceDate: string | null;
}

export interface ParityArbitrageRow {
  list: EquityList;
  symbol: string;
  name: string;
  usSymbol: string;
  ratio: number;
  arsLast: number | null;
  arsBid: number | null;
  arsAsk: number | null;
  nyLast: number | null;
  bidAskSpreadPct: number | null;
  /** CCL implícito sobre el último / mid local vs NY. */
  impliedCcl: number | null;
  /** Diferencia bruta contra el CCL de bonos, en %. */
  gapVsBondCclPct: number | null;
  /** CCL efectivo al comprar en ARS al ask (neto de comisión de 1 pata). */
  buyArsCcl: number | null;
  /** Ventaja de comprar local en ARS (entrar barato en CCL) vs CCL de bonos, en %. Positivo = ARS barato. */
  cheapArsEdgePct: number | null;
  /** CCL efectivo al vender en ARS al bid (neto de comisión de 1 pata). */
  sellArsCcl: number | null;
  /** Ventaja de vender local en ARS (salir caro en CCL) vs CCL de bonos, en %. Positivo = ARS caro. */
  richArsEdgePct: number | null;
  /** Mayor desvío ejecutable en valor absoluto o positivo entre compra/venta. */
  bestExecutableEdgePct: number | null;
  medianUsd: number | null;
  operations: number | null;
  isThin: boolean;
  priceDate: string | null;
}

export interface ArbitrageDashboard {
  bondMep: number | null;
  bondCcl: number | null;
  bondCanjePct: number | null;
  feeBps: number;
  speciesRows: SpeciesArbitrageRow[];
  parityRows: ParityArbitrageRow[];
  bestBuyMep: SpeciesArbitrageRow | null;
  bestSellMep: SpeciesArbitrageRow | null;
  bestCanjeMepToCcl: SpeciesArbitrageRow | null;
  bestCanjeCclToMep: SpeciesArbitrageRow | null;
}

const pos = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v) && v > 0;

function maxDefined(values: Array<number | null>): number | null {
  let best: number | null = null;
  for (const v of values) {
    if (v !== null && Number.isFinite(v) && (best === null || v > best)) best = v;
  }
  return best;
}

/** Construye la tabla ejecutable de especies ARS/D/C y canje en CEDEARs. */
export function buildSpeciesArbitrageRows(
  items: readonly SpeciesArbitrageInput[],
  reference: { mep: number | null; ccl: number | null },
  session: MarketSessionAR,
  feeBps: number
): SpeciesArbitrageRow[] {
  const f = Math.max(0, Math.min(500, feeBps)) / 10_000;
  const bondCanjePct =
    pos(reference.mep) && pos(reference.ccl) ? (reference.ccl / reference.mep - 1) * 100 : null;

  const rows: SpeciesArbitrageRow[] = [];
  for (const item of items) {
    const fx = cedearSpeciesFx({ ars: item.ars, mep: item.mep, ccl: item.ccl }, reference, session);
    const hasMep = fx.mep.status === "ok";
    const hasCcl = fx.ccl.status === "ok";
    if (!hasMep && !hasCcl) continue;

    // Puntas ejecutables netas de comisión por pata (2 patas: compra + venta)
    const netBuyMep = fx.mep.buyUsd !== null ? (fx.mep.buyUsd * (1 + f)) / (1 - f) : null;
    const netSellMep = fx.mep.sellUsd !== null ? (fx.mep.sellUsd * (1 - f)) / (1 + f) : null;
    const buyMepEdgePct = pos(reference.mep) && pos(netBuyMep) ? (reference.mep / netBuyMep - 1) * 100 : null;
    const sellMepEdgePct = pos(reference.mep) && pos(netSellMep) ? (netSellMep / reference.mep - 1) * 100 : null;

    const netBuyCcl = fx.ccl.buyUsd !== null ? (fx.ccl.buyUsd * (1 + f)) / (1 - f) : null;
    const netSellCcl = fx.ccl.sellUsd !== null ? (fx.ccl.sellUsd * (1 - f)) / (1 + f) : null;
    const buyCclEdgePct = pos(reference.ccl) && pos(netBuyCcl) ? (reference.ccl / netBuyCcl - 1) * 100 : null;
    const sellCclEdgePct = pos(reference.ccl) && pos(netSellCcl) ? (netSellCcl / reference.ccl - 1) * 100 : null;

    // Canje C↔D directo entre especie D y especie C (D / C = CCL / MEP)
    let midCanjePct: number | null = null;
    let canjeMepToCclPct: number | null = null;
    let canjeMepToCclEdgePp: number | null = null;
    let canjeCclToMepPct: number | null = null;
    let canjeCclToMepEdgePp: number | null = null;

    if (
      item.mep &&
      item.ccl &&
      hasEnoughOperations(item.mep.operations) &&
      hasEnoughOperations(item.ccl.operations)
    ) {
      const mepMid = computeQuoteMid(item.mep.bid, item.mep.ask, item.mep.last, session);
      const cclMid = computeQuoteMid(item.ccl.bid, item.ccl.ask, item.ccl.last, session);
      if (pos(mepMid) && pos(cclMid)) {
        midCanjePct = (mepMid / cclMid - 1) * 100;
      }
      if (hasTwoSidedBook(item.mep) && hasTwoSidedBook(item.ccl)) {
        // MEP → Cable: compra D al ask, vende C al bid. Costo = ask_D*(1+f) / (bid_C*(1-f)) - 1
        canjeMepToCclPct = ((item.mep.ask! * (1 + f)) / (item.ccl.bid! * (1 - f)) - 1) * 100;
        // Cable → MEP: compra C al ask, vende D al bid. Ganancia = bid_D*(1-f) / (ask_C*(1+f)) - 1
        canjeCclToMepPct = ((item.mep.bid! * (1 - f)) / (item.ccl.ask! * (1 + f)) - 1) * 100;
        if (bondCanjePct !== null) {
          canjeMepToCclEdgePp = bondCanjePct - canjeMepToCclPct;
          canjeCclToMepEdgePp = canjeCclToMepPct - bondCanjePct;
        }
      }
    }

    const bestEdgePct = maxDefined([
      buyMepEdgePct,
      sellMepEdgePct,
      buyCclEdgePct,
      sellCclEdgePct,
      canjeMepToCclEdgePp,
      canjeCclToMepEdgePp,
    ]);

    rows.push({
      symbol: item.symbol,
      name: item.name,
      medianUsd: item.medianUsd,
      isThin: item.isThin,
      arsOps: item.ars.operations,
      mepOps: item.mep?.operations ?? null,
      cclOps: item.ccl?.operations ?? null,
      impliedMep: fx.mep.implied,
      mepBasis: fx.mep.basis,
      vsBondMepPct: fx.mep.vsReferencePct,
      netBuyMep,
      buyMepEdgePct,
      netSellMep,
      sellMepEdgePct,
      impliedCcl: fx.ccl.implied,
      cclBasis: fx.ccl.basis,
      vsBondCclPct: fx.ccl.vsReferencePct,
      netBuyCcl,
      buyCclEdgePct,
      netSellCcl,
      sellCclEdgePct,
      midCanjePct,
      canjeMepToCclPct,
      canjeMepToCclEdgePp,
      canjeCclToMepPct,
      canjeCclToMepEdgePp,
      bestEdgePct,
    });
  }

  return rows.sort((a, b) => {
    const ae = a.bestEdgePct ?? -Infinity;
    const be = b.bestEdgePct ?? -Infinity;
    if (be !== ae) return be - ae;
    return (b.medianUsd ?? 0) - (a.medianUsd ?? 0);
  });
}

/** Construye la tabla de paridad ejecutable (ARS local vs precio en Nueva York). */
export function buildParityArbitrageRows(
  items: readonly ParityArbitrageInput[],
  bondCcl: number | null,
  feeBps: number
): ParityArbitrageRow[] {
  const f = Math.max(0, Math.min(500, feeBps)) / 10_000;
  const rows: ParityArbitrageRow[] = [];

  for (const item of items) {
    if (!pos(item.nyLast) || !pos(item.ratio)) continue;
    const hasBook = pos(item.arsBid) && pos(item.arsAsk) && item.arsAsk >= item.arsBid;
    const midArs = hasBook ? (item.arsBid! + item.arsAsk!) / 2 : item.arsLast;
    const read = readImpliedFx({ localArs: midArs, ratio: item.ratio, usd: item.nyLast }, bondCcl);
    if (!read) continue;

    const bidAskSpreadPct = hasBook ? ((item.arsAsk! - item.arsBid!) / ((item.arsBid! + item.arsAsk!) / 2)) * 100 : null;
    const buyArsCcl = pos(item.arsAsk) ? ((item.arsAsk * (1 + f)) * item.ratio) / item.nyLast : null;
    const sellArsCcl = pos(item.arsBid) ? ((item.arsBid * (1 - f)) * item.ratio) / item.nyLast : null;

    // Comprar en ARS es conveniente cuando el CCL pagado al ask+fee está por debajo del CCL de bonos
    const cheapArsEdgePct = pos(bondCcl) && pos(buyArsCcl) ? (bondCcl / buyArsCcl - 1) * 100 : null;
    // Vender en ARS es conveniente cuando el CCL cobrado al bid-fee está por encima del CCL de bonos
    const richArsEdgePct = pos(bondCcl) && pos(sellArsCcl) ? (sellArsCcl / bondCcl - 1) * 100 : null;
    const bestExecutableEdgePct = maxDefined([cheapArsEdgePct, richArsEdgePct]);

    rows.push({
      list: item.list,
      symbol: item.symbol,
      name: item.name,
      usSymbol: item.usSymbol,
      ratio: item.ratio,
      arsLast: item.arsLast,
      arsBid: item.arsBid,
      arsAsk: item.arsAsk,
      nyLast: item.nyLast,
      bidAskSpreadPct,
      impliedCcl: read.implied,
      gapVsBondCclPct: read.gapPct,
      buyArsCcl,
      cheapArsEdgePct,
      sellArsCcl,
      richArsEdgePct,
      bestExecutableEdgePct,
      medianUsd: item.medianUsd,
      operations: item.operations,
      isThin: item.isThin,
      priceDate: item.priceDate,
    });
  }

  return rows.sort((a, b) => {
    const ae = a.bestExecutableEdgePct ?? -Infinity;
    const be = b.bestExecutableEdgePct ?? -Infinity;
    if (be !== ae) return be - ae;
    return Math.abs(b.gapVsBondCclPct ?? 0) - Math.abs(a.gapVsBondCclPct ?? 0);
  });
}

function pickBest<T>(rows: readonly T[], score: (row: T) => number | null): T | null {
  let best: T | null = null;
  let bestVal = -Infinity;
  for (const r of rows) {
    const v = score(r);
    if (v !== null && Number.isFinite(v) && v > bestVal) {
      bestVal = v;
      best = r;
    }
  }
  return best;
}

export function buildArbitrageDashboard(input: {
  species: readonly SpeciesArbitrageInput[];
  parity: readonly ParityArbitrageInput[];
  bondMep: number | null;
  bondCcl: number | null;
  session: MarketSessionAR;
  feeBps: number;
}): ArbitrageDashboard {
  const { species, parity, bondMep, bondCcl, session, feeBps } = input;
  const speciesRows = buildSpeciesArbitrageRows(species, { mep: bondMep, ccl: bondCcl }, session, feeBps);
  const parityRows = buildParityArbitrageRows(parity, bondCcl, feeBps);
  const bondCanjePct = pos(bondMep) && pos(bondCcl) ? (bondCcl / bondMep - 1) * 100 : null;
  return {
    bondMep,
    bondCcl,
    bondCanjePct,
    feeBps,
    speciesRows,
    parityRows,
    bestBuyMep: pickBest(speciesRows, (r) => r.buyMepEdgePct),
    bestSellMep: pickBest(speciesRows, (r) => r.sellMepEdgePct),
    bestCanjeMepToCcl: pickBest(speciesRows, (r) => r.canjeMepToCclEdgePp),
    bestCanjeCclToMep: pickBest(speciesRows, (r) => r.canjeCclToMepEdgePp),
  };
}
