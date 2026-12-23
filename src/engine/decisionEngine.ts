import { getMarketSessionAR, isTradingOnlyDay, marketCloseMinutesAR } from "@/lib/calendarAR";
import { DAYS_PER_MONTH } from "@/lib/dayCount";
import { computeCaucionCft, DEFAULT_LEVERAGE, takerCaucionTna } from "@/engine/leverageEngine";
import { atPutHorizon } from "@/engine/putHorizon";
import { isUnreliableQuote } from "@/lib/quoteMid";
import { DEFAULT_SIGNAL_THRESHOLDS, resolveSignalThresholds } from "@/lib/scenarioLimits";
import type {
  BondValuation,
  CarryTradeRow,
  CurveCalibrationReport,
  QuoteQuality,
  CouponCutFlow,
  CouponCutoffStatus,
  SignalThresholds,
  StrategiesAnalytics,
  SwitchSimulationResult,
} from "@/types/turbonos";
import {
  LEGISLATION_THRESHOLDS,
  computeImpliedFxDispersion,
  computeLegislationSpreads,
} from "./marketSignalsEngine";
import type { MarketQuote } from "@/types/turbonos";
import { computeCouponCut, isFlowPayableForSettlement, sumCutFlows } from "./couponCutEngine";

/**
 * Capa de decisión: traduce las métricas que ya calcula TURBONOS en
 * (1) un semáforo de estrategias con su ratio gatillo,
 * (2) un checklist pre-operación para el simulador de switch y
 * (3) el arbitraje de plazos Contado Inmediato vs 24 hs contra caución.
 */

// ---------------------------------------------------------------------------
// 1. Semáforo de estrategias
// ---------------------------------------------------------------------------

export type SignalStatus = "go" | "watch" | "off" | "nodata";

export interface StrategySignal {
  id: string;
  name: string;
  family: "Direccional" | "Valor relativo" | "Pesos" | "Apalancamiento";
  status: SignalStatus;
  /** Lectura corta del ratio gatillo con su valor actual. */
  metric: string;
  /** Regla que dispara la señal. */
  trigger: string;
  /** Qué hacer si la señal está activa (o por qué no). */
  action: string;
  horizon: string;
  risk: string;
  /** Motivo por el que una señal se degradó por calidad de cotizaciones. */
  qualityNote?: string;
  /** Regla activa legible, p. ej. "Entrar ≥ 750 pb · Salir < 550 pb". */
  appliedThresholdLabel: string;
  /** true si algún umbral de esta señal difiere del default. */
  isCustomThreshold: boolean;
}

export interface StrategySignalInputs {
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  strategies: StrategiesAnalytics;
  embiBps: number | null;
  /** El riesgo país es la estimación en vivo de la app, no el dato publicado. */
  embiIsEstimate?: boolean;
  canjePct: number | null;
  caucion7dTna: number | null;
  caucion30dTna: number | null;
  /** Puntos de TNA sobre la colocadora para tomar caución (default 0). */
  caucionTakerMarginPct?: number;
  /** Calidad por ticker de cotización (si falta se usa la de cada valuación). */
  quoteQualityByTicker?: Record<string, QuoteQuality>;
  /** Overrides parciales de los umbrales (se validan con sanitizeSignalThresholds). */
  thresholds?: Partial<SignalThresholds>;
  /** Costo por punta (%) de los swaps entre bonos; el mismo que usan los paneles. */
  costPerLegPct?: number;
}

const QUALITY_LABEL: Record<QuoteQuality["status"], string> = {
  FRESH: "puntas activas",
  WIDE: "puntas abiertas",
  ONE_SIDED: "una sola punta",
  CROSSED: "libro cruzado",
  STALE: "sin volumen ni puntas",
  CLOSED_REF: "precio de cierre",
  MISSING: "sin precio",
};

function qualityText(ticker: string, q: QuoteQuality): string {
  return `${ticker}: ${QUALITY_LABEL[q.status]}${q.reason ? ` (${q.reason})` : ""}`;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

const fmt = (x: number, d = 1) =>
  x.toLocaleString("es-AR", { minimumFractionDigits: d, maximumFractionDigits: d });

/** TNA (%) → TEA (%) capitalizando cada `days` días. */
export function tnaToTea(tnaPct: number, days: number): number {
  const d = Math.max(1, days);
  return (Math.pow(1 + (tnaPct / 100) * (d / 365), 365 / d) - 1) * 100;
}

export { DEFAULT_SIGNAL_THRESHOLDS };
/** Alias histórico de los umbrales por defecto. */
export const SIGNAL_THRESHOLDS: Readonly<SignalThresholds> = DEFAULT_SIGNAL_THRESHOLDS;

/** Umbrales que usa cada señal (para la regla visible y el badge de personalizado). */
const SIGNAL_THRESHOLD_FIELDS: Record<string, Array<keyof SignalThresholds>> = {
  compresion: ["embiGo", "embiOff"],
  defensivo: ["shortLegGoPct", "shortLegWatchPct"],
  curva: ["slopeExtremeBps"],
  canje: ["canjeHighPct", "canjeLowPct"],
  mep_especies: ["mepDispersionGoPct"],
  carry: ["carryMarginGoPct"],
  caucion: ["leverageSpreadGoPct"],
  cer_fija: ["rotationMinEdgePct"],
  dl: ["rotationMinEdgePct"],
};

/** Regla activa de cada señal, legible para la tarjeta del semáforo. */
export function signalThresholdLabel(id: string, T: SignalThresholds): string {
  switch (id) {
    case "compresion":
      return `Entrar ≥ ${fmt(T.embiGo, 0)} pb · Salir < ${fmt(T.embiOff, 0)} pb`;
    case "defensivo":
      return `Entrar ≥ ${fmt(T.shortLegGoPct)}% · Vigilar ≥ ${fmt(T.shortLegWatchPct)}%`;
    case "curva":
      return `Vigilar con pendiente ≤ ${fmt(T.slopeExtremeBps, 0)} pb`;
    case "legislacion":
      return `ARG − NY ≥ ${LEGISLATION_THRESHOLDS.toArgBps} pb · ≤ ${LEGISLATION_THRESHOLDS.toNyBps} pb (fijo)`;
    case "canje":
      return `Alto ≥ ${fmt(T.canjeHighPct, 2)}% · Bajo ≤ ${fmt(T.canjeLowPct, 2)}%`;
    case "mep_especies":
      return `Ahorro vs AL30 ≥ ${fmt(T.mepDispersionGoPct, 2)}%`;
    case "carry":
      return `Margen vs escenario ≥ ${fmt(T.carryMarginGoPct)} pp`;
    case "caucion":
      return `Spread vs caución ≥ ${fmt(T.leverageSpreadGoPct)} pp`;
    case "cer_fija":
    case "dl":
      return `Ventaja al vencimiento ≥ ${fmt(T.rotationMinEdgePct)}% en 2 o más plazos de hasta 2 años`;
    default:
      return "Escenario vs mercado (sin umbral fijo)";
  }
}

interface RotationVote {
  ticker: string;
  maturityDate: string;
  daysToMaturity: number;
  /** Ventaja acumulada hasta el vencimiento (%), siempre positiva. */
  edgePct: number;
}

interface RotationTally {
  indexed: RotationVote[];
  fixed: RotationVote[];
  /** Plazos con precio confiable y dentro del tramo observado de la curva. */
  eligible: number;
  discardedNote?: string;
}

/**
 * Cuenta los plazos donde rotar entre tasa fija e indexados deja una ventaja que supera
 * costos y ruido de precios. La brecha mensual sola engaña: 0,2%/mes a 30 días es menos que
 * el spread de compra-venta. Un voto por vencimiento: DICP y DIP0 son la misma apuesta.
 */
function tallyRotation(
  rows: Array<{
    ticker: string;
    maturityDate: string;
    daysToMaturity: number;
    /** Plazo económico (duration) si el bono paga cupones; si falta, el vencimiento. */
    horizonDays?: number;
    gapMonthlyPct: number;
    side: "indexed" | "fixed" | null;
  }>,
  valByTicker: Map<string, BondValuation>,
  minEdgePct: number
): RotationTally {
  const best = { indexed: new Map<string, RotationVote>(), fixed: new Map<string, RotationVote>() };
  const maturities = new Set<string>();
  const discarded: string[] = [];
  for (const r of rows) {
    const v = valByTicker.get(r.ticker);
    const days = r.horizonDays ?? r.daysToMaturity;
    const edgePct = (Math.pow(1 + Math.abs(r.gapMonthlyPct) / 100, days / DAYS_PER_MONTH) - 1) * 100;
    const votes = r.side !== null && edgePct >= minEdgePct;
    if (v && (v.isAnomalousQuote || v.isExtrapolatedValue || isUnreliableQuote(v.quoteQuality))) {
      if (votes) {
        discarded.push(
          v.isExtrapolatedValue
            ? `${r.ticker}: curva extrapolada`
            : v.quoteQuality && isUnreliableQuote(v.quoteQuality)
              ? qualityText(r.ticker, v.quoteQuality)
              : `${r.ticker}: precio anómalo`
        );
      }
      continue;
    }
    maturities.add(r.maturityDate);
    if (!votes || r.side === null) continue;
    const prev = best[r.side].get(r.maturityDate);
    if (!prev || edgePct > prev.edgePct) {
      best[r.side].set(r.maturityDate, {
        ticker: r.ticker,
        maturityDate: r.maturityDate,
        daysToMaturity: days,
        edgePct,
      });
    }
  }
  const sorted = (m: Map<string, RotationVote>) => [...m.values()].sort((a, b) => b.edgePct - a.edgePct);
  return {
    indexed: sorted(best.indexed),
    fixed: sorted(best.fixed),
    eligible: maturities.size,
    ...(discarded.length > 0 ? { discardedNote: `Plazos descartados: ${discarded.join("; ")}.` } : {}),
  };
}

/**
 * Plazo hasta el que un voto cuenta para dar la señal. Más allá, la inflación y el dólar salen
 * del supuesto de largo plazo del escenario y casi no hay tasa fija contra la cual comparar.
 */
const ROTATION_SIGNAL_MAX_DAYS = 730;

/** Un lado gana si junta al menos 2 plazos de hasta 2 años y más del doble que el otro. */
function isClearRotation(side: RotationVote[], other: RotationVote[]): boolean {
  const near = side.filter((v) => v.daysToMaturity <= ROTATION_SIGNAL_MAX_DAYS);
  return near.length >= 2 && side.length > other.length * 2;
}

function rotationStatus(tally: RotationTally, clear: boolean, anyVote: boolean): SignalStatus {
  if (clear) return "go";
  if (anyVote) return "watch";
  if (tally.discardedNote) return "watch";
  return tally.eligible === 0 ? "nodata" : "off";
}

/** Los plazos que dan la señal primero: la ventaja acumulada de un bono a 10 años no es comparable. */
function rotationList(votes: RotationVote[]): string {
  const near = votes.filter((v) => v.daysToMaturity <= ROTATION_SIGNAL_MAX_DAYS);
  return (near.length > 0 ? near : votes)
    .slice(0, 3)
    .map((v) => `${v.ticker} (${fmt(v.edgePct)}%)`)
    .join(", ");
}

/**
 * Plazo máximo de los nodos de carry. El margen es acumulado: sin tope, un bono a varios
 * años pasa siempre el umbral solo por plazo.
 */
const CARRY_MAX_DAYS = 365;

export function computeStrategySignals(inputs: StrategySignalInputs): StrategySignal[] {
  const { valuations, quotes, strategies, embiBps, canjePct, caucion7dTna, caucion30dTna } = inputs;
  const T = resolveSignalThresholds(inputs.thresholds);
  const out: Array<Omit<StrategySignal, "appliedThresholdLabel" | "isCustomThreshold">> = [];

  const qualityOfQuote = (quoteTicker: string): QuoteQuality | undefined =>
    inputs.quoteQualityByTicker?.[quoteTicker] ??
    valuations.find((v) => v.quoteTicker === quoteTicker)?.quoteQuality;
  const valByBondTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const dirtyBond = (bondTicker: string): QuoteQuality | null => {
    const q = valByBondTicker.get(bondTicker)?.quoteQuality;
    return q && isUnreliableQuote(q) ? q : null;
  };

  const sov = valuations.filter(
    (v) =>
      v.bond.type === "HARD_DOLLAR" &&
      !isUnreliableQuote(v.quoteQuality) &&
      !v.isAnomalousQuote &&
      v.impliedTEA !== null &&
      v.modifiedDuration !== null
  );
  const shortLeg = median(sov.filter((v) => v.modifiedDuration! < 2.5).map((v) => v.impliedTEA!));
  const longLeg = median(sov.filter((v) => v.modifiedDuration! >= 2.5).map((v) => v.impliedTEA!));

  // 1. Compresión de riesgo país
  out.push({
    id: "compresion",
    name: "Compresión de riesgo país (beta largo)",
    family: "Direccional",
    status:
      embiBps === null ? "nodata" : embiBps >= T.embiGo ? "go" : embiBps >= T.embiOff ? "watch" : "off",
    metric: embiBps === null ? "EMBI sin dato" : `EMBI ${Math.round(embiBps)} pb${inputs.embiIsEstimate ? " (estimado en vivo)" : ""}`,
    trigger: `Entrar con EMBI ≥ ${T.embiGo} pb; con < ${T.embiOff} pb el potencial se agota y queda carry.`,
    action:
      embiBps !== null && embiBps >= T.embiGo
        ? "Tramo largo (GD35/AL35, GD41, GD38/AE38): mirá la tabla de compresión a TIR objetivo en Soberanos."
        : "Sin margen grande de compresión: priorizar carry o rotar a crédito corporativo.",
    horizon: "6 a 24 meses",
    risk: "Reversión fiscal o política, suba de tasas de EE.UU., reestructuración.",
  });

  // 2. Soberano defensivo / flujo corto
  out.push({
    id: "defensivo",
    name: "Soberano defensivo / flujo corto",
    family: "Direccional",
    status:
      shortLeg === null
        ? "nodata"
        : shortLeg >= T.shortLegGoPct
          ? "go"
          : shortLeg >= T.shortLegWatchPct
            ? "watch"
            : "off",
    metric: shortLeg === null ? "Sin TIRs de tramo corto" : `TIR mediana tramo corto ${fmt(shortLeg, 2)}%`,
    trigger: `Tramo corto (MD < 2,5) rindiendo ≥ ${T.shortLegGoPct}% en la base de precio elegida.`,
    action: "GD29/AL30, AO27 o BOPREAL: recupero rápido de capital con poca duration.",
    horizon: "6 a 18 meses",
    risk: "Concentración de vencimientos y riesgo de roll-over.",
  });

  // 3. Curve trade USD (pendiente)
  const slopeBps = shortLeg !== null && longLeg !== null ? (longLeg - shortLeg) * 100 : null;
  out.push({
    id: "curva",
    name: "Curve trade USD (normalización de pendiente)",
    family: "Valor relativo",
    status: slopeBps === null ? "nodata" : slopeBps <= T.slopeExtremeBps ? "watch" : "off",
    metric:
      slopeBps === null
        ? "Sin curva"
        : `Pendiente largo − corto ${slopeBps > 0 ? "+" : ""}${Math.round(slopeBps)} pb`,
    trigger: `Curva invertida más de ${Math.abs(T.slopeExtremeBps)} pb: apostar a bull steepening si mejora el crédito.`,
    action:
      slopeBps !== null && slopeBps <= T.slopeExtremeBps
        ? "Inversión marcada: rotar parte del tramo corto al largo usando el ratio de paridades, no el de precios."
        : "Pendiente sin extremos: no hay trade de curva claro.",
    horizon: "3 a 12 meses",
    risk: "Bear flattening si reaparece temor a default de corto plazo.",
  });

  // 4. Arbitraje de legislación
  const leg = computeLegislationSpreads({ valuations, costPerLegPct: inputs.costPerLegPct });
  const legDirty = (r: { arg: string; ny: string }) => dirtyBond(r.arg) ?? dirtyBond(r.ny);
  const legDirtyTicker = (r: { arg: string; ny: string }) => (dirtyBond(r.arg) ? r.arg : r.ny);
  const blockedLegs = leg.filter((r) => r.signal !== "neutral" && legDirty(r) !== null);
  const toArg = leg
    .filter((r) => r.signal === "to_arg" && legDirty(r) === null)
    .sort((a, b) => (b.tirSpreadBps ?? 0) - (a.tirSpreadBps ?? 0));
  const toNy = leg
    .filter((r) => r.signal === "to_ny" && legDirty(r) === null)
    .sort((a, b) => (a.tirSpreadBps ?? 0) - (b.tirSpreadBps ?? 0));
  out.push({
    id: "legislacion",
    name: "Arbitraje de legislación (Ley NY vs Ley ARG)",
    family: "Valor relativo",
    status:
      leg.length === 0
        ? "nodata"
        : toArg.length > 0 || toNy.length > 0
          ? "go"
          : blockedLegs.length > 0
            ? "watch"
            : "off",
    // Un par con precio malo no frena la señal de otro que cotiza bien.
    qualityNote:
      blockedLegs.length > 0 && toArg.length === 0 && toNy.length === 0
        ? `Pares con precio no confiable: ${blockedLegs
            .map((r) => qualityText(legDirtyTicker(r), legDirty(r)!))
            .join("; ")}.`
        : undefined,
    metric:
      leg.length === 0
        ? "Sin pares AL/GD"
        : leg
            .map((r) =>
              `${r.arg}−${r.ny} ${r.tirSpreadBps !== null ? `${Math.round(r.tirSpreadBps)} pb` : "—"}${legDirty(r) !== null ? " (no operable)" : ""}`
            )
            .join(" · "),
    trigger: `Spread de TIR ARG − NY ≥ ${LEGISLATION_THRESHOLDS.toArgBps} pb: sumar nominales en Ley ARG. ≤ ${LEGISLATION_THRESHOLDS.toNyBps} pb: pasar a Ley NY.`,
    action:
      toArg.length > 0 || toNy.length > 0
        ? [
            toArg.length > 0 ? `Vender ${toArg[0].ny} → comprar ${toArg[0].arg} (${fmt(toArg[0].nominalGainPct ?? 0, 2)}% nominales netos)` : null,
            toNy.length > 0 ? `Vender ${toNy[0].arg} → comprar ${toNy[0].ny} barato` : null,
          ]
            .filter(Boolean)
            .join(". ") + "."
        : "Spreads en zona media: sin swap.",
    horizon: "1 a 12 meses",
    risk: "Un default que amplíe la prima de Ley NY de forma permanente.",
  });

  // 5. Canje C ↔ D
  out.push({
    id: "canje",
    name: "Arbitraje de canje (Cable vs MEP)",
    family: "Valor relativo",
    status:
      canjePct === null
        ? "nodata"
        : canjePct >= T.canjeHighPct || canjePct <= T.canjeLowPct
          ? "go"
          : "off",
    metric: canjePct === null ? "Canje sin dato" : `Canje ${fmt(canjePct, 2)}%`,
    trigger: `Canje ≥ ${T.canjeHighPct}%: comprar en C y vender en D. ≤ ${T.canjeLowPct}%: subir dólares al exterior barato.`,
    action:
      canjePct !== null && canjePct >= T.canjeHighPct
        ? "Comprar AL30C/GD30C y vender en especie D: suma dólares locales (neto de costos y transferencias)."
        : canjePct !== null && canjePct <= T.canjeLowPct
          ? "Dolarizar en cuenta del exterior (D → C) a costo mínimo."
          : "Canje en rango normal.",
    horizon: "Intradiario a 3 meses",
    risk: "Restricciones cambiarias (90 días cruzados y parking para personas jurídicas), poca profundidad en especies C.",
  });

  // 6. Dólar MEP más barato, a puntas reales
  const usdCatalog = valuations.map((v) => v.bond);
  const fx = computeImpliedFxDispersion(quotes, usdCatalog);
  out.push({
    id: "mep_especies",
    name: "Dolarizar por la especie más barata",
    family: "Valor relativo",
    qualityNote: (() => {
      const bad = [fx.bestBuyMep?.ticker]
        .filter((t): t is string => typeof t === "string")
        .map((t) => ({ t, q: qualityOfQuote(t) }))
        .filter((x): x is { t: string; q: QuoteQuality } => x.q !== undefined && isUnreliableQuote(x.q));
      return bad.length > 0 ? `Especies con precio no confiable: ${bad.map((x) => qualityText(x.t, x.q)).join("; ")}.` : undefined;
    })(),
    status:
      fx.buySavingVsAl30Pct === null ? "nodata" : fx.buySavingVsAl30Pct >= T.mepDispersionGoPct ? "go" : "off",
    metric:
      fx.bestBuyMep === null || fx.buySavingVsAl30Pct === null
        ? "Pocas especies con puntas"
        : `MEP más barato $${fmt(fx.bestBuyMep.mep, 2)} por ${fx.bestBuyMep.ticker} (${fmt(fx.buySavingVsAl30Pct, 2)}% menos que AL30)`,
    trigger: `Comprar al ask en pesos y vender al bid en D sale ≥ ${T.mepDispersionGoPct}% más barato que por AL30.`,
    action:
      fx.bestBuyMep === null || fx.buySavingVsAl30Pct === null
        ? "—"
        : fx.buySavingVsAl30Pct >= T.mepDispersionGoPct
          ? `Comprar dólares por ${fx.bestBuyMep.ticker} en vez de AL30 (chequear volumen).`
          : "AL30 ya da un dólar casi tan barato como cualquier otra especie: no vale la pena cambiar de bono.",
    horizon: "Intradiario",
    risk: "Legging risk y especies con poco volumen.",
  });

  // Con el escenario de mercado, la referencia es el REM (ver compareWithRem).
  const ofRef = strategies.benchmark === "rem" ? "del REM" : "del escenario";
  const refCap = strategies.benchmark === "rem" ? "El REM" : "El escenario";

  // 7. Carry trade descubierto
  const carryAll = strategies.carryRows.filter(
    (r) => Number.isFinite(r.marginVsScenarioPct) && !(r.daysToMaturity > CARRY_MAX_DAYS)
  );
  const carryDirty = (r: CarryTradeRow) => {
    const q = qualityOfQuote(r.quoteTicker);
    return q && isUnreliableQuote(q) ? q : null;
  };
  const carry = carryAll.filter((r) => carryDirty(r) === null);
  const bestCarry: CarryTradeRow | null =
    carry.length > 0 ? carry.reduce((b, r) => (r.marginVsScenarioPct > b.marginVsScenarioPct ? r : b)) : null;
  const blockedCarry = carryAll.filter(
    (r) =>
      carryDirty(r) !== null &&
      r.marginVsScenarioPct >= T.carryMarginGoPct &&
      (bestCarry === null || r.marginVsScenarioPct > bestCarry.marginVsScenarioPct)
  );
  out.push({
    id: "carry",
    name: "Carry trade en pesos (descubierto)",
    family: "Pesos",
    qualityNote:
      blockedCarry.length > 0
        ? `Nodos con mejor margen pero precio no confiable: ${blockedCarry
            .map((r) => qualityText(r.quoteTicker, carryDirty(r)!))
            .join("; ")}.`
        : undefined,
    status:
      bestCarry === null
        ? blockedCarry.length > 0
          ? "watch"
          : "nodata"
        : bestCarry.marginVsScenarioPct >= T.carryMarginGoPct
          ? "go"
          : bestCarry.marginVsScenarioPct >= 0
            ? "watch"
            : "off",
    metric:
      bestCarry === null
        ? "Sin tasa fija con precio"
        : `${bestCarry.quoteTicker}: dólar de equilibrio $${fmt(bestCarry.breakevenFx, 0)} (${fmt(bestCarry.cushionVsSpotPct)}% sobre spot)`,
    trigger: `El dólar de equilibrio supera al dólar proyectado ${ofRef} por ≥ ${T.carryMarginGoPct}%, en plazos de hasta 12 meses.`,
    action:
      bestCarry !== null && bestCarry.marginVsScenarioPct >= 0
        ? `Mejor nodo ${bestCarry.quoteTicker}: margen ${fmt(bestCarry.marginVsScenarioPct)}% contra el dólar ${ofRef}. Definí stop contra el dólar de equilibrio.`
        : `${refCap} proyecta un dólar por encima del equilibrio: no conviene salir del dólar.`,
    horizon: "1 a 12 meses",
    risk: "Salto discreto del dólar financiero.",
  });

  // 8. Cobertura de inflación (CER vs Fija)
  const cerVotes = tallyRotation(
    strategies.beiRows.map((r) => ({ ...r, side: r.signal === "CER" ? "indexed" : r.signal === "FIXED" ? "fixed" : null })),
    valByBondTicker,
    T.rotationMinEdgePct
  );
  const cerLead = cerVotes.indexed.length > cerVotes.fixed.length ? cerVotes.indexed : cerVotes.fixed;
  const cerClear = isClearRotation(cerVotes.indexed, cerVotes.fixed) || isClearRotation(cerVotes.fixed, cerVotes.indexed);
  out.push({
    id: "cer_fija",
    name: "Rotación CER vs Tasa Fija",
    family: "Pesos",
    qualityNote: !cerClear ? cerVotes.discardedNote : undefined,
    status: rotationStatus(cerVotes, cerClear, cerLead.length > 0),
    metric:
      strategies.beiRows.length === 0
        ? "Sin breakevens"
        : `${cerVotes.indexed.length} plazos favorecen CER · ${cerVotes.fixed.length} favorecen Fija (de ${cerVotes.eligible} con precio confiable)`,
    trigger: `Inflación ${ofRef} vs breakeven de mercado (Fisher): ventaja al vencimiento ≥ ${fmt(T.rotationMinEdgePct)}% en al menos 2 plazos de hasta 2 años, y del mismo lado.`,
    action:
      cerLead.length === 0
        ? "La diferencia no cubre costos y ruido de precios en ningún plazo: no rotar."
        : !cerClear
          ? `Sin un lado claro hasta 2 años: ${rotationList([...cerVotes.indexed, ...cerVotes.fixed])}. Mirá la tabla de breakevens antes de rotar.`
          : cerLead === cerVotes.indexed
            ? `${refCap} espera más inflación que la que paga la Fija: CER en ${rotationList(cerLead)}.`
            : `El breakeven exige más inflación que la ${ofRef}: Tasa Fija en los plazos de ${rotationList(cerLead)}.`,
    horizon: "3 a 18 meses",
    risk: "Desinflación rápida (golpea CER) o rebrote (golpea Fija).",
  });

  // 9. Cobertura oficial (Dollar-Linked)
  const dlVotes = tallyRotation(
    strategies.devalRows.map((r) => ({ ...r, side: r.signal === "DL" ? "indexed" : r.signal === "FIXED" ? "fixed" : null })),
    valByBondTicker,
    T.rotationMinEdgePct
  );
  const dlClear = isClearRotation(dlVotes.indexed, dlVotes.fixed);
  out.push({
    id: "dl",
    name: "Cobertura del oficial (Dollar-Linked)",
    family: "Pesos",
    qualityNote: !dlClear ? dlVotes.discardedNote : undefined,
    status: rotationStatus(dlVotes, dlClear, dlVotes.indexed.length > 0),
    metric:
      strategies.devalRows.length === 0
        ? "Sin bonos DL"
        : `${dlVotes.indexed.length} plazos favorecen DL · ${dlVotes.fixed.length} favorecen Fija (de ${dlVotes.eligible} con precio confiable)`,
    trigger: `Devaluación ${ofRef} mayor a la implícita (Fija vs DL): ventaja al vencimiento ≥ ${fmt(T.rotationMinEdgePct)}% en al menos 2 plazos de hasta 2 años, y del mismo lado.`,
    action: dlClear
      ? `La devaluación implícita luce baja: cubrirse con ${rotationList(dlVotes.indexed)}.`
      : dlVotes.indexed.length > 0
        ? `Sin un lado claro: ${rotationList([...dlVotes.indexed, ...dlVotes.fixed])}. Mirá la tabla de devaluación implícita.`
        : dlVotes.fixed.length > 0
          ? "La Fija paga más que la devaluación esperada."
          : "La diferencia no cubre costos y ruido de precios en ningún plazo.",
    horizon: "3 a 12 meses",
    risk: "Apreciación cambiaria real.",
  });

  // 10. Apalancamiento con caución tomadora
  const fixed = valuations.map(atPutHorizon).filter(
    (v) => v.bond.type === "FIXED" && !isUnreliableQuote(v.quoteQuality) && !v.isAnomalousQuote && v.impliedTEA !== null && v.daysToMaturity >= 15
  );
  const bestFixed = fixed.length > 0 ? fixed.reduce((b, v) => (v.impliedTEA! > b.impliedTEA! ? v : b)) : null;
  const caucionTna = caucion30dTna ?? caucion7dTna;
  const caucionDays = caucion30dTna !== null ? 30 : 7;
  const fundingTea =
    caucionTna !== null
      ? tnaToTea(
          computeCaucionCft({
            caucionTnaPct: caucionTna,
            takerMarginPct: inputs.caucionTakerMarginPct,
            brokerTnaPct: DEFAULT_LEVERAGE.brokerTnaPct,
            guaranteeFeePct30d: DEFAULT_LEVERAGE.guaranteeFeePct30d,
          }),
          caucionDays
        )
      : null;
  const levSpread = bestFixed && fundingTea !== null ? bestFixed.impliedTEA! - fundingTea : null;
  out.push({
    id: "caucion",
    name: "Apalancamiento con caución tomadora",
    family: "Apalancamiento",
    status: levSpread === null ? "nodata" : levSpread >= T.leverageSpreadGoPct ? "watch" : "off",
    metric:
      levSpread === null
        ? "Sin caución o Fija"
        : `${bestFixed!.quoteTicker} ${fmt(bestFixed!.impliedTEA!)}% TEA vs costo total de caución ${fmt(fundingTea!)}% TEA (${levSpread > 0 ? "+" : ""}${fmt(levSpread)} pp)`,
    trigger: `TEA del activo supera el costo total de la caución (tasa tomadora, comisión, garantía e IVA) por ≥ ${T.leverageSpreadGoPct} pp.`,
    action:
      levSpread !== null && levSpread >= T.leverageSpreadGoPct
        ? "Spread positivo, pero solo para cuentas sofisticadas: ≤ 1,5x–2x y stress de aforo antes de entrar."
        : "El spread no compensa el riesgo de margin call.",
    horizon: "1 semana a 3 meses",
    risk: "Liquidación forzosa, recorte de aforos de BYMA, saltos de tasa de caución.",
  });

  // Nunca una señal verde sobre precios no confiables: baja a "Vigilar" con el motivo.
  return out.map((raw) => {
    const sig: StrategySignal = {
      ...raw,
      appliedThresholdLabel: signalThresholdLabel(raw.id, T),
      isCustomThreshold: (SIGNAL_THRESHOLD_FIELDS[raw.id] ?? []).some(
        (k) => T[k] !== DEFAULT_SIGNAL_THRESHOLDS[k]
      ),
    };
    return sig.qualityNote && sig.status === "go" ? { ...sig, status: "watch" as const } : sig;
  });
}

// ---------------------------------------------------------------------------
// 2. Checklist pre-operación
// ---------------------------------------------------------------------------

export type ChecklistStatus = "ok" | "warn" | "fail" | "manual";

export interface ChecklistItem {
  id: string;
  question: string;
  status: ChecklistStatus;
  detail: string;
}

/** Hora y día en Buenos Aires (UTC−3, sin horario de verano). */
export function buenosAiresClock(now: Date): { minutes: number; weekday: number; isoDate: string } {
  const ba = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  return {
    minutes: ba.getUTCHours() * 60 + ba.getUTCMinutes(),
    weekday: ba.getUTCDay(),
    isoDate: ba.toISOString().slice(0, 10),
  };
}

function speciesOf(quoteTicker: string, currency: "ARS" | "USD"): "ARS" | "D" | "C" {
  if (currency === "ARS") return "ARS";
  return quoteTicker.toUpperCase().endsWith("C") ? "C" : "D";
}

export function buildPreTradeChecklist(params: {
  result: SwitchSimulationResult;
  sellVal: BondValuation;
  buyVal: BondValuation;
  canjePct: number | null;
  now?: Date;
  /** Volumen diario mínimo en ARS para considerar líquida una especie. */
  minDailyVolume?: number;
  /** MEP para llevar el umbral a dólares en especies D/C (cotizan y operan en USD). */
  fxMep?: number | null;
  /** Calibración de las curvas de descuento contra las que se compara el valor. */
  curveCalibration?: { ars?: CurveCalibrationReport; usd?: CurveCalibrationReport };
}): ChecklistItem[] {
  const { result, sellVal, buyVal, canjePct, now = new Date(), minDailyVolume = 50_000_000 } = params;
  const fxMep = params.fxMep && params.fxMep > 0 ? params.fxMep : 1500;
  // tradedVolumeMoney está en la moneda de cotización: ARS 50 M ≈ USD 33 mil, no USD 50 M.
  const minVolumeFor = (v: BondValuation) =>
    v.displayCurrency === "USD" ? minDailyVolume / fxMep : minDailyVolume;
  const items: ChecklistItem[] = [];

  // 1. Misma moneda de liquidación
  const sSp = speciesOf(result.sellQuoteTicker, result.sellCurrency);
  const bSp = speciesOf(result.buyQuoteTicker, result.buyCurrency);
  const usdInvolved = sSp !== "ARS" || bSp !== "ARS";
  items.push({
    id: "moneda",
    question: "¿Estoy comparando en la misma moneda de liquidación (C vs D)?",
    status:
      sSp !== "ARS" && bSp !== "ARS" && sSp !== bSp
        ? "fail"
        : usdInvolved && (sSp === "D" || bSp === "D") && canjePct !== null && canjePct > 2
          ? "warn"
          : "ok",
    detail:
      sSp !== "ARS" && bSp !== "ARS" && sSp !== bSp
        ? `Mezclás especie ${sSp} con ${bSp}: la diferencia de TIR incluye el canje.`
        : usdInvolved && (sSp === "D" || bSp === "D") && canjePct !== null && canjePct > 2
          ? `TIRs en MEP con canje ${fmt(canjePct, 2)}%: no las compares con el EMBI.`
          : `Venta en ${sSp}, compra en ${bSp}.`,
  });

  // 2. Valor residual y próximo corte (fecha de registro por plazo CI / 24 hs)
  const tradeISO = buenosAiresClock(now).isoDate;
  const cutText = (v: BondValuation): string | null => {
    const c = computeCouponCut(v.bond, tradeISO);
    if (!c || c.phase === "far") return null;
    const amt = c.includesAmortization ? "pago" : "cupón";
    if (c.phase === "split")
      return `${v.bond.ticker}: hoy CI todavía cobra el ${amt} del ${c.paymentDate}, 24 hs ya opera ex`;
    if (c.phase === "ex_pending")
      return `${v.bond.ticker}: CI y 24 hs ya operan ex (pago ${c.paymentDate})`;
    return `${v.bond.ticker}: registro ${c.recordDate} (en ${c.bdaysToRecord} hábiles), último día con ${amt} en 24 hs ${c.h24.lastCumTradeDate} y en CI ${c.ci.lastCumTradeDate}`;
  };
  const cuts = [cutText(sellVal), cutText(buyVal)].filter((x): x is string => x !== null);
  // VR dinámico: amortizaciones contractuales que faltan cobrar (el residualPct del
  // catálogo queda viejo apenas pasa un corte de amortización).
  const residualOf = (v: BondValuation): number | undefined => {
    const fut = v.bond.cashflows.filter((cf) =>
      isFlowPayableForSettlement(cf, v.settlementDate, v.bond)
    );
    const amortOf = (cf: (typeof fut)[number]) =>
      cf.realAmortization ??
      cf.usdAmortization ??
      (cf.usdAmount !== undefined ? Math.max(0, cf.usdAmount - (cf.usdInterest ?? 0)) : undefined) ??
      cf.amortization ??
      Math.max(0, (cf.amount ?? 0) - (cf.interest ?? 0));
    const sum = fut.reduce((a, cf) => a + amortOf(cf), 0);
    const raw = v.bond.residualPct;
    return sum > 0 ? sum : raw !== undefined ? (raw <= 1 ? raw * 100 : raw) : undefined;
  };
  const sRes = residualOf(sellVal);
  const bRes = residualOf(buyVal);
  items.push({
    id: "residual",
    question: "¿Verifiqué valor residual y próximo corte de cupón?",
    status: cuts.length > 0 ? "warn" : "ok",
    detail:
      [
        `${sellVal.bond.ticker}: VR ${sRes !== undefined ? `${sRes.toFixed(0)}%` : "—"}, paridad ${sellVal.parityPct !== null ? `${fmt(sellVal.parityPct, 1)}%` : "—"}`,
        `${buyVal.bond.ticker}: VR ${bRes !== undefined ? `${bRes.toFixed(0)}%` : "—"}, paridad ${buyVal.parityPct !== null ? `${fmt(buyVal.parityPct, 1)}%` : "—"}`,
      ].join(" · ") + (cuts.length > 0 ? `. Corte cerca: ${cuts.join("; ")}.` : ". Sin cortes en los próximos 5 hábiles."),
  });

  // 1b. Calidad de las cotizaciones de ambas patas
  const legs = [sellVal, buyVal];
  const dirtyLegs = legs.filter((v) => isUnreliableQuote(v.quoteQuality));
  const wideLegs = legs.filter((v) => v.quoteQuality?.status === "WIDE");
  if (dirtyLegs.length > 0) {
    items.push({
      id: "calidad_precio",
      question: "¿Los precios de ambas patas son operables?",
      status: "fail",
      detail: `${dirtyLegs
        .map((v) => qualityText(v.quoteTicker, v.quoteQuality!))
        .join("; ")}. No es una señal operable hasta que haya puntas activas.`,
    });
  }
  for (const v of wideLegs) {
    const sp = v.quoteQuality?.bidAskSpreadPct ?? null;
    items.push({
      id: `spread_amplio_${v.quoteTicker}`,
      question: "¿El spread bid-ask es razonable?",
      status: "warn",
      detail: `${v.quoteTicker}: Spread bid-ask amplio (${sp !== null ? fmt(sp * 100, 1) : "—"}%): revisar profundidad antes de cruzar puntas.`,
    });
  }
  const degradedCurves = [
    params.curveCalibration?.ars?.calibrationQuality === "DEGRADED" ? "pesos" : null,
    params.curveCalibration?.usd?.calibrationQuality === "DEGRADED" ? "USD" : null,
  ].filter((x): x is string => x !== null);
  if (degradedCurves.length > 0) {
    items.push({
      id: "curva_degradada",
      question: "¿La curva de comparación está bien calibrada?",
      status: "warn",
      detail: `Curva ${degradedCurves.join(" y ")} degradada (poca liquidez): el valor contra curva es menos confiable.`,
    });
  }

  // 2b. Corte entre CI y 24 hs: el diferencial de precios incluye un flujo, no solo tasa.
  const cutToday = [sellVal, buyVal].filter(
    (v) => v.couponCutoff?.status === "CUTS_TODAY_IN_CI"
  );
  if (cutToday.length > 0) {
    items.push({
      id: "corte_ci_24",
      question: "¿Hay corte de cupón entre CI y 24 hs?",
      status: "warn",
      detail: `${CUTOFF_CHECKLIST_WARNING} (${cutToday
        .map((v) => {
          const f = v.couponCutoff?.cutFlows[0];
          return f ? `${v.bond.ticker}: registro ${f.recordDate}, pago ${f.adjustedPaymentDate}` : v.bond.ticker;
        })
        .join("; ")}).`,
    });
  }

  // 3. Ganancia vs costo ida y vuelta
  const frictionPct = result.totalFrictionBps / 100;
  items.push({
    id: "costos",
    question: "¿La ganancia supera el costo total ida y vuelta?",
    status: result.netPvGainPct <= 0 ? "fail" : result.netPvGainPct < frictionPct ? "warn" : "ok",
    detail: `Ganancia neta de valor ${fmt(result.netPvGainPct, 2)}% vs fricción ${fmt(frictionPct, 2)}% (comisiones + derechos + bid-ask).${
      result.yieldPickupNetBps !== null ? ` Pickup neto ${Math.round(result.yieldPickupNetBps)} pb.` : ""
    }`,
  });

  // 4. Liquidez
  const thin = [sellVal, buyVal].filter(
    (v) => v.tradedVolumeMoney === null || v.tradedVolumeMoney < minVolumeFor(v)
  );
  items.push({
    id: "liquidez",
    question: "¿Tiene liquidez real la especie que voy a operar?",
    status: result.exceedsTopOfBook ? "warn" : thin.length > 0 ? "warn" : "ok",
    detail: result.exceedsTopOfBook
      ? `El ticket supera la primera punta (máximo ejecutable ${result.maxExecutableSellVN !== null ? Math.round(result.maxExecutableSellVN).toLocaleString("es-AR") : "—"} VN): partir la orden o cotizar en SENEBI.`
      : thin.length > 0
        ? `Poco volumen hoy en ${thin.map((v) => v.quoteTicker).join(", ")}: operar con órdenes límite.`
        : "Volumen suficiente en ambas puntas.",
  });

  // 5. Horario y plazo
  const clock = buenosAiresClock(now);
  const close = marketCloseMinutesAR(clock.isoDate);
  const closed = getMarketSessionAR(now) === "CLOSED";
  const closeHour = (close ?? 0) / 60;
  const only24 = isTradingOnlyDay(clock.isoDate);
  const ciClosed = only24 || clock.minutes >= 16 * 60;
  items.push({
    id: "horario",
    question: "¿Están calzados el plazo de liquidación y el horario de la rueda?",
    status: closed ? "fail" : ciClosed ? "warn" : "ok",
    detail: closed
      ? close === null
        ? "Hoy no hay rueda."
        : `Mercado cerrado ahora (la rueda de hoy va de 11 a ${closeHour} hs).`
      : only24
        ? `Hoy BYMA negocia hasta las ${closeHour} hs y no liquida: solo hay 24 hs, sin Contado Inmediato ni caución.`
        : ciClosed
          ? "Contado Inmediato ya cerró (16 hs): las dos puntas tienen que ir a 24 hs."
          : "Rueda abierta. CI cierra a las 16 hs y 24 hs a las 17 hs: no mezcles plazos entre puntas.",
  });

  // 6–8. Verificaciones manuales
  items.push({
    id: "perfil",
    question: "¿Cumplo las restricciones cambiarias de mi perfil (Persona Humana vs Jurídica)?",
    status: "manual",
    detail:
      sSp !== bSp && usdInvolved
        ? "La operación cambia de moneda: si operás para una empresa, revisá la restricción cruzada de 90 días con el MLC y el parking."
        : "Si operás para una empresa, revisá la restricción cruzada de 90 días con el MLC.",
  });
  items.push({
    id: "impuestos",
    question: "¿Contemplé Ganancias y Bienes Personales?",
    status: "manual",
    detail:
      "Títulos públicos y BOPREAL están exentos para personas humanas. Cauciones y saldos líquidos al 31/12 pagan Bienes Personales.",
  });
  items.push({
    id: "salida",
    question: "¿Tengo definida la regla de salida (stop y toma de ganancias)?",
    status: "manual",
    detail: "Fijá antes de entrar el nivel de TIR, spread o dólar en el que desarmás.",
  });

  return items;
}

// ---------------------------------------------------------------------------
// 3. Contado Inmediato vs 24 hs
// ---------------------------------------------------------------------------

export const CUTOFF_CHECKLIST_WARNING =
  "Corte de cupón entre CI y 24 hs: el arbitraje incluye cobro de renta/amortización y riesgo de acreditación/tipo de cambio";

export interface CiVs24Result {
  days: number;
  /** true si entre CI y 24 hs corta un flujo (CUTS_TODAY_IN_CI). */
  hasCouponCutoff: boolean;
  /** C_cut sumado al precio 24 hs, por 100 VN en la moneda de las cotizaciones (0 sin corte). */
  cutoffCashflow: number | null;
  /** Hay corte pero falta proyectar o convertir C_cut: no hay señal de arbitraje. */
  cutoffUnresolved: boolean;
  /** Advertencias para el checklist pre-operación. */
  warnings: string[];
  grossTnaPct: number;
  netTnaPct: number;
  caucionTnaPct: number | null;
  /** TNA que cuesta la operación inversa (vender CI / recomprar 24 hs), con costos. */
  reverseCostTnaPct: number;
  /**
   * Ventaja vs caución en la dirección operable, en pb (positiva = conviene):
   * buy_ci → neta − (colocadora + margen tomador + costo); sell_ci → (colocadora − costo) − costo inverso.
   * Sin dirección operable, la mejor de las dos (negativa).
   */
  spreadVsCaucionBps: number | null;
  /** buy_ci: comprar CI / vender 24 hs y fondear con caución. sell_ci: vender CI / recomprar 24 hs y colocar caución. */
  direction: "buy_ci" | "sell_ci" | "none";
}

/**
 * TNA implícita entre Contado Inmediato (T+0) y 24 hs (T+1), ACT/365:
 *   TNA_bruta = ((P24 + C_cut) / PCI − 1) × 365 / días
 *   TNA_neta  = ((P24·(1−c) + C_cut) / (PCI·(1+c)) − 1) × 365 / días, con c = costo por punta.
 * C_cut es el flujo (renta + amortización) que CI cobra y 24 hs no cuando
 * ciDate <= registro < t1Date; 0 en días sin corte. Sin C_cut resuelto no hay dirección.
 * Si la neta supera la caución del mismo plazo conviene comprar CI y vender 24 hs.
 * Si queda por debajo, conviene vender CI, recomprar 24 hs y colocar los pesos en caución.
 * La caución no es gratis: quien toma paga tasa + costo (arancel y derechos, en pp de
 * TNA) y quien coloca cobra tasa − costo. El margen tomador (colocadora → tomadora) solo
 * lo paga quien toma: comprar CI fondeado. Colocar los pesos rinde la colocadora sin recargo.
 * Sin ese CFT los arbitrajes se sobreestiman.
 */
export function computeCiVs24(params: {
  priceCI: number;
  price24: number;
  days: number;
  costPerLegPct: number;
  caucionTnaPct: number | null;
  /** Costo de la caución en pp de TNA (arancel + derechos de mercado). Default 0. */
  caucionCostTnaPct?: number;
  /** Puntos de TNA sobre la colocadora para tomar caución (default 0). */
  caucionTakerMarginPct?: number;
  /**
   * Puntas de la operación inversa: vender CI se ejecuta al bid de CI y recomprar
   * 24 hs al ask de 24. priceCI/price24 son las de comprar CI (ask CI, bid 24).
   * Si se omiten se usan las mismas.
   */
  priceCIBid?: number;
  price24Ask?: number;
  /**
   * Corte de cupón entre CI y 24 hs (CUTS_TODAY_IN_CI): CI cobra el flujo y 24 hs opera ex.
   * cutCashflow es C_cut (renta + amortización) por 100 VN en la moneda de las cotizaciones;
   * null si no se pudo proyectar o convertir.
   */
  hasCouponCutoff?: boolean;
  cutCashflow?: number | null;
}): CiVs24Result | null {
  const { priceCI, price24, days, costPerLegPct, caucionTnaPct } = params;
  const caucionCost = Math.max(0, params.caucionCostTnaPct ?? 0);
  if (!(priceCI > 0) || !(price24 > 0) || !(days >= 1)) return null;
  const hasCouponCutoff = params.hasCouponCutoff === true;
  const rawCut = params.cutCashflow;
  const cutResolved =
    !hasCouponCutoff || (rawCut !== null && rawCut !== undefined && Number.isFinite(rawCut) && rawCut >= 0);
  const cut = hasCouponCutoff && cutResolved && rawCut !== null && rawCut !== undefined ? rawCut : 0;
  const c = Math.max(0, costPerLegPct) / 100;
  const ann = 365 / days;
  // Quien compra CI cobra C_cut; quien recibe 24 hs no: P24 + C_cut es comparable con PCI.
  const grossTnaPct = ((price24 + cut) / priceCI - 1) * ann * 100;
  const netTnaPct = ((price24 * (1 - c) + cut) / (priceCI * (1 + c)) - 1) * ann * 100;

  // Para "vender CI y recomprar 24 hs", la tasa que se paga es la bruta más los costos
  // (y el flujo cortado al que se renuncia al vender CI).
  const ciBid = params.priceCIBid && params.priceCIBid > 0 ? params.priceCIBid : priceCI;
  const t24Ask = params.price24Ask && params.price24Ask > 0 ? params.price24Ask : price24;
  const reverseCostTnaPct = ((t24Ask * (1 + c) + cut) / (ciBid * (1 - c)) - 1) * ann * 100;
  let direction: CiVs24Result["direction"] = "none";
  let spreadVsCaucionBps: number | null = null;
  const warnings: string[] = [];
  if (hasCouponCutoff) {
    warnings.push(CUTOFF_CHECKLIST_WARNING + ".");
    if (!cutResolved)
      warnings.push(
        "Falta proyectar o convertir el flujo cortado: la tasa implícita no es comparable con la caución."
      );
  }
  if (caucionTnaPct !== null && cutResolved) {
    const buyEdgeBps = (netTnaPct - (takerCaucionTna(caucionTnaPct, params.caucionTakerMarginPct) + caucionCost)) * 100;
    const sellEdgeBps = (caucionTnaPct - caucionCost - reverseCostTnaPct) * 100;
    if (buyEdgeBps > 0) {
      direction = "buy_ci";
      spreadVsCaucionBps = buyEdgeBps;
    } else if (sellEdgeBps > 0) {
      direction = "sell_ci";
      spreadVsCaucionBps = sellEdgeBps;
    } else {
      spreadVsCaucionBps = Math.max(buyEdgeBps, sellEdgeBps);
    }
  }
  return {
    days,
    hasCouponCutoff,
    cutoffCashflow: hasCouponCutoff ? (cutResolved ? cut : null) : 0,
    cutoffUnresolved: !cutResolved,
    warnings,
    grossTnaPct,
    netTnaPct,
    caucionTnaPct,
    reverseCostTnaPct,
    spreadVsCaucionBps,
    direction,
  };
}

export interface CiVs24Breakevens {
  parityPriceCI: number;
  maxBuyPriceCI: number;
  minSellPriceCI: number;
}

/**
 * Calcula los precios de Contado Inmediato (CI) de equilibrio dada la punta 24 hs,
 * los días corridos hasta T+1, el costo por punta y la tasa de caución.
 */
export function computeCiVs24Breakevens(params: {
  price24: number;
  days: number;
  costPerLegPct: number;
  caucionTnaPct: number;
  /** Costo de la caución en pp de TNA (tomadora paga +, colocadora cobra −). */
  caucionCostTnaPct?: number;
  /** Puntos de TNA sobre la colocadora para tomar caución (default 0). */
  caucionTakerMarginPct?: number;
  /** C_cut por 100 VN si CI cobra un flujo que 24 hs ya no cobra (default 0). */
  cutCashflow?: number;
}): CiVs24Breakevens | null {
  const { price24, days, costPerLegPct, caucionTnaPct } = params;
  const cut =
    params.cutCashflow !== undefined && Number.isFinite(params.cutCashflow) && params.cutCashflow > 0
      ? params.cutCashflow
      : 0;
  const caucionCost = Math.max(0, params.caucionCostTnaPct ?? 0);
  if (
    !(price24 > 0) ||
    !(days >= 1) ||
    !Number.isFinite(caucionTnaPct) ||
    !Number.isFinite(costPerLegPct)
  ) {
    return null;
  }
  const factor = 1 + (caucionTnaPct / 100) * (days / 365);
  const takerTna = takerCaucionTna(caucionTnaPct, params.caucionTakerMarginPct);
  const fundingFactor = 1 + ((takerTna + caucionCost) / 100) * (days / 365);
  const placementFactor = 1 + ((caucionTnaPct - caucionCost) / 100) * (days / 365);
  const c = Math.max(0, costPerLegPct) / 100;
  if (!(factor > 0) || !(placementFactor > 0) || c >= 0.5) return null;

  return {
    parityPriceCI: (price24 + cut) / factor,
    maxBuyPriceCI: (price24 * (1 - c) + cut) / ((1 + c) * fundingFactor),
    minSellPriceCI: (price24 * (1 + c) + cut) / ((1 - c) * placementFactor),
  };
}

export interface CiVs24CutCashflow {
  hasCouponCutoff: boolean;
  /** C_cut por 100 VN en la moneda de las cotizaciones; null si no se pudo resolver. */
  cutCashflow: number | null;
  interest: number | null;
  amortization: number | null;
  /** Moneda original del flujo cortado. */
  flowCurrency: "ARS" | "USD" | null;
  /** Tipo de cambio aplicado (ARS por USD) si hubo conversión. */
  fxApplied: number | null;
  isProjected: boolean;
  cutFlows: CouponCutFlow[];
}

/**
 * Lleva el flujo cortado entre CI y 24 hs a la moneda y base (c/100 VN) de las
 * cotizaciones. Un flujo USD de un bono hard dollar cotizado en pesos se convierte con
 * el tipo de cambio implícito del propio par (ARS / USD, misma liquidación). Sin
 * proyección o sin tipo de cambio devuelve cutCashflow null (no hay señal automática).
 */
export function resolveCiVs24CutCashflow(params: {
  cutoff: CouponCutoffStatus | null | undefined;
  priceCurrency: "ARS" | "USD";
  /** ARS por USD para convertir flujos en dólares cuando se cotiza en pesos. */
  fxArsPerUsd?: number | null;
}): CiVs24CutCashflow {
  const { cutoff, priceCurrency } = params;
  const none: CiVs24CutCashflow = {
    hasCouponCutoff: false,
    cutCashflow: 0,
    interest: 0,
    amortization: 0,
    flowCurrency: null,
    fxApplied: null,
    isProjected: false,
    cutFlows: [],
  };
  if (!cutoff || cutoff.status !== "CUTS_TODAY_IN_CI") return none;
  const isProjected = cutoff.cutFlows.some((f) => f.isProjected);
  const sum = sumCutFlows(cutoff.cutFlows);
  const unresolved: CiVs24CutCashflow = {
    hasCouponCutoff: true,
    cutCashflow: null,
    interest: null,
    amortization: null,
    flowCurrency: sum?.currency ?? null,
    fxApplied: null,
    isProjected,
    cutFlows: cutoff.cutFlows,
  };
  if (!sum) return unresolved;
  let fx = 1;
  if (sum.currency !== priceCurrency) {
    const rate = params.fxArsPerUsd;
    if (rate === null || rate === undefined || !(rate > 0)) return unresolved;
    fx = sum.currency === "USD" ? rate : 1 / rate;
  }
  return {
    hasCouponCutoff: true,
    cutCashflow: sum.total * fx,
    interest: sum.interest * fx,
    amortization: sum.amortization * fx,
    flowCurrency: sum.currency,
    fxApplied: sum.currency !== priceCurrency ? fx : null,
    isProjected,
    cutFlows: cutoff.cutFlows,
  };
}

/** Días corridos entre hoy (T+0) y el próximo día hábil (T+1): 1 de lunes a jueves, 3 los viernes, más con feriados. */
export function calendarDaysToNextBusinessDay(
  isoDate: string,
  isBusinessDay: (iso: string) => boolean
): number {
  const d = new Date(`${isoDate}T12:00:00Z`);
  for (let i = 1; i <= 10; i++) {
    const next = new Date(d.getTime() + i * 86_400_000).toISOString().slice(0, 10);
    if (isBusinessDay(next)) return i;
  }
  return 1;
}
