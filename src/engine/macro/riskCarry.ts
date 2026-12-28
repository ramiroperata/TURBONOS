import type { BandProjector } from "@/engine/macro/bandProjection";
import { semiannualYieldToTea } from "@/engine/dcfEngine";
import { atPutHorizon } from "@/engine/putHorizon";
import { breakevenFxAt } from "@/engine/strategyEngine";
import { hasFutureBook, type FuturesCurve } from "@/engine/futures/curve";
import { computeSyntheticDollarLinkedOpportunities } from "@/engine/syntheticsEngine";
import type { BondCatalogItem, BondValuation, MarketQuote, UstCurve } from "@/types/turbonos";
import type { MacroPoint } from "@/types/macro";

/**
 * Carry ajustado por riesgo de las Lecaps y Boncaps, comprando a la punta vendedora:
 *
 *   por unidad de riesgo = (TEA − tasa del Tesoro de EE.UU. a 6 meses) / volatilidad anual del dólar
 *
 * El dólar de equilibrio es el de la vista Estrategias y la tasa cubierta con futuros, la del
 * sintético de la vista Sintéticos: son los mismos motores.
 */
export const VOLATILITY_SESSIONS = 250;
/** Ruedas de un año, para llevar a un año el desvío diario. */
const SESSIONS_PER_YEAR = 250;
/** Debajo de esto, anualizar la tasa agranda cualquier centavo del precio. Es el corte de Estrategias. */
const MIN_DAYS = 7;

/** Desvío de la variación diaria del dólar en las últimas `sessions` ruedas, llevado a un año, en %. null si no hay tantas. */
export function annualVolatilityPct(points: readonly MacroPoint[], sessions = VOLATILITY_SESSIONS): number | null {
  const window = points.slice(-1 - sessions);
  if (window.length < sessions + 1) return null;
  const changes = window.slice(1).map(([, value], i) => Math.log(value / window[i][1]));
  const mean = changes.reduce((sum, c) => sum + c, 0) / changes.length;
  const variance = changes.reduce((sum, c) => sum + (c - mean) ** 2, 0) / (changes.length - 1);
  return Math.sqrt(variance * SESSIONS_PER_YEAR) * 100;
}

export interface RiskCarryRow {
  ticker: string;
  /** Vencimiento, o fecha del put si el bono tiene uno. */
  endDate: string;
  isPut: boolean;
  days: number;
  /** Tasa comprando a la punta vendedora. */
  teaPct: number;
  /** Dólar con el que empata contra quedarse en dólares. */
  breakevenFx: number;
  /** Suba del dólar hasta ese empate, en %. */
  breakevenPct: number;
  /** Techo de la banda ese día. null si falta la inflación de algún mes. */
  ceiling: { value: number; projected: boolean } | null;
  /** Tasa en dólares comprando también el futuro. null si el bono no paga todo junto o vence más allá de los contratos. */
  coveredTeaPct: number | null;
  /** Puntos de tasa por encima del Tesoro de EE.UU. por cada punto de volatilidad del dólar. */
  perRisk: number | null;
}

export interface RiskCarryReading {
  spot: MacroPoint;
  volatilityPct: number | null;
  /** Tasa a 6 meses del Tesoro de EE.UU., efectiva anual como la de los bonos. */
  treasury: { pct: number; asOf: string; isReference: boolean } | null;
  rows: RiskCarryRow[];
}

const SIX_MONTHS = 0.5;

export function buildRiskCarry(input: {
  valuations: readonly BondValuation[];
  catalog: readonly BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  contracts: FuturesCurve | null;
  dollar: readonly MacroPoint[];
  band: BandProjector | null;
  ust: UstCurve;
  settlementISO: string;
}): RiskCarryReading | null {
  const { valuations, catalog, quotes, contracts, dollar, band, ust, settlementISO } = input;
  const spot = dollar.at(-1);
  if (!spot) return null;
  const volatilityPct = annualVolatilityPct(dollar);
  const sixMonths = ust.points.find((p) => p.years === SIX_MONTHS);
  const treasury = sixMonths ? { pct: semiannualYieldToTea(sixMonths.yieldPct), asOf: ust.asOfDate, isReference: ust.source === "STATIC_FALLBACK" } : null;
  const covered = new Map(
    computeSyntheticDollarLinkedOpportunities({
      catalog: [...catalog],
      quotes,
      curve: contracts,
      dlBenchmark: [],
      spotA3500: spot[1],
      settlementDateISO: settlementISO,
      matchMode: "interpolated",
      priceBasis: "executable",
      // Los cierres de A3 no traen puntas: hasta que las haya, el futuro entra a su ajuste.
      futurePriceBasis: contracts && hasFutureBook(contracts.points) ? "executable" : "mid",
      commissionBps: 0,
    }).flatMap((row) => (row.bondPriceField === "ask" ? [[row.bondTicker, row.teaGrossPct] as const] : []))
  );
  const rows = valuations.flatMap((base): RiskCarryRow[] => {
    if (base.bond.type !== "FIXED" || base.isAnomalousQuote) return [];
    const v = atPutHorizon(base);
    if (v.impliedTeaAsk === null || v.daysToMaturity < MIN_DAYS) return [];
    const endDate = v.putHorizon?.date ?? v.bond.maturityDate;
    const breakevenFx = breakevenFxAt(spot[1], v.impliedTeaAsk, v.daysToMaturity);
    const at = band?.at(endDate) ?? null;
    return [
      {
        ticker: v.bond.ticker,
        endDate,
        isPut: v.putHorizon !== undefined,
        days: v.daysToMaturity,
        teaPct: v.impliedTeaAsk,
        breakevenFx,
        breakevenPct: (breakevenFx / spot[1] - 1) * 100,
        ceiling: at && { value: at.ceiling, projected: at.projected },
        coveredTeaPct: covered.get(v.bond.ticker) ?? null,
        perRisk: volatilityPct && treasury ? (v.impliedTeaAsk - treasury.pct) / volatilityPct : null,
      },
    ];
  });
  return { spot, volatilityPct, treasury, rows: rows.sort((a, b) => a.days - b.days) };
}
