import type { FuturesCurve } from "@/engine/futures/curve";
import { hasFutureBook } from "@/engine/futures/curve";
import { ratesFromRatio, type TermRates } from "@/engine/futures/rateConversion";
import {
  buildDollarLinkedBenchmarkCurve,
  buildFixedBenchmarkCurve,
  computeSyntheticDollarLinkedOpportunities,
  computeSyntheticFixedOpportunities,
} from "@/engine/syntheticsEngine";
import type { BondCatalogItem, FutureMatchMode, MarketQuote, SyntheticOpportunityRow, SyntheticsMode, SyntheticsPriceBasis } from "@/types/turbonos";

/** Lo que muestra Sintéticos: la tabla, el gráfico y el panel de armado salen de acá. */

export interface SyntheticBoardRow {
  row: SyntheticOpportunityRow;
  /** Con comisiones y garantía. null a menos de 10 días. */
  net: TermRates | null;
  gross: TermRates | null;
  /** Lo que rinde comprar directo, llevado al mismo plazo. null si no hay un bono a 31 días o menos. */
  direct: TermRates | null;
  /** Días entre el bono directo y el sintético, si se compara contra uno solo y no contra la curva. */
  directDaysOff: number | null;
}

export interface SyntheticBoard {
  /** Por vencimiento. */
  rows: SyntheticBoardRow[];
  /** Las dos patas entran a una punta que alguien ofreció. */
  isExecutable: boolean;
  /** Bonos que quedaron afuera porque nadie los ofrece. Solo a precios operables. */
  withoutAsk: string[];
}

/** Más lejos que esto, el bono directo no sirve de vara: la tasa que falta entre los dos plazos aparecería como diferencia. */
export const MAX_DIRECT_GAP_DAYS = 31;

const ratesOf = (teaPct: number | null, days: number) => (teaPct === null ? null : ratesFromRatio(Math.pow(1 + teaPct / 100, days / 365), days));

/**
 * Los sintéticos contra comprar directo, con las tasas de la vista Futuros. Operable quiere decir comprar al
 * ask y vender al bid en las dos patas: un bono sin ask queda afuera, y si los futuros no tienen puntas
 * entran al ajuste y nada es operable.
 */
export function buildSyntheticBoard(input: {
  mode: SyntheticsMode;
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  curve: FuturesCurve | null;
  spotA3500: number;
  settlementDateISO: string;
  matchMode: FutureMatchMode;
  priceBasis: SyntheticsPriceBasis;
  commissionBps: number;
  marginPct: number;
  /** Lo que se deja de ganar por la garantía (TNA %). 0 si se integra con títulos. */
  collateralTnaPct: number;
}): SyntheticBoard {
  const { mode, curve, priceBasis } = input;
  const hasBook = curve !== null && hasFutureBook(curve.points);
  const isExecutable = priceBasis === "executable" && hasBook;
  const offered = (point: { priceField: string }) => !isExecutable || point.priceField === "ask";
  const benchmark = (mode === "SYNTHETIC_FIXED" ? buildFixedBenchmarkCurve(input) : buildDollarLinkedBenchmarkCurve(input)).filter(offered);
  const common = { ...input, futurePriceBasis: hasBook ? priceBasis : ("mid" as const) };
  const all =
    mode === "SYNTHETIC_FIXED"
      ? computeSyntheticFixedOpportunities({ ...common, fixedBenchmark: benchmark })
      : computeSyntheticDollarLinkedOpportunities({ ...common, dlBenchmark: benchmark });
  const rows = all.filter((r) => offered({ priceField: r.bondPriceField }));
  return {
    rows: rows
      .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate) || a.bondTicker.localeCompare(b.bondTicker))
      .map((row) => {
        const only = benchmark.find((p) => p.ticker === row.benchmarkLabel);
        const daysOff = only ? only.days - row.days : 0;
        return {
          row,
          net: ratesOf(row.teaNetPct, row.days),
          gross: ratesOf(row.teaGrossPct, row.days),
          direct: Math.abs(daysOff) > MAX_DIRECT_GAP_DAYS ? null : ratesOf(row.benchmarkTeaPct, row.days),
          directDaysOff: daysOff || null,
        };
      }),
    isExecutable,
    withoutAsk: all.filter((r) => !rows.includes(r)).map((r) => r.bondTicker).sort(),
  };
}
