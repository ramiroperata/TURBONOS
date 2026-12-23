import { net, type Estimate, type ExpectationMonth } from "@/engine/macro/expectations";
import { expectedInflationPct } from "@/engine/macro/realRate";

/** Un valor por mes (YYYY-MM), en % mensual. Un mes sin cargar no está: no se completa con nada. */
export type ByMonth = Readonly<Record<string, number>>;

/** La inflación y el dólar que espera la mesa. */
export interface DeskAssumptions {
  /** El IPC de cada mes, como lo publica el INDEC. */
  inflation: ByMonth;
  /** Suba del dólar oficial medida igual que los futuros: de un vencimiento al siguiente, por mes de 30,4 días. */
  dollar: ByMonth;
  /** Iniciales de quien los cargó. Vacío si no las puso. */
  by: string;
  /** Último cambio, en ISO. */
  at: string;
}

/** Los supuestos de un mes contra lo que descuenta el precio. null donde falta cualquiera de los dos. */
export interface AssumedMonth {
  inflation: number | null;
  dollar: number | null;
  /** Inflación de la mesa menos la que descuentan los bonos, en puntos. */
  overBonds: Estimate | null;
  /** Dólar de la mesa menos el de los futuros, en puntos. */
  overFutures: number | null;
  /** Lo que paga la tasa fija de ese mes si se cumple la inflación de la mesa. */
  realRate: number | null;
  /** Y si se cumple su dólar. */
  dollarRate: number | null;
}

export function compareAssumptions(months: readonly ExpectationMonth[], { inflation, dollar }: Pick<DeskAssumptions, "inflation" | "dollar">): AssumedMonth[] {
  // De un vencimiento al otro entran uno o dos días del mes vecino: si la mesa no lo cargó, esos días van con el REM.
  const path = new Map([...months.flatMap((m) => (m.remInflation ? [[m.month, m.remInflation.pct] as const] : [])), ...Object.entries(inflation)]);
  return months.map((m) => {
    const ownInflation = inflation[m.month] ?? null;
    const ownDollar = dollar[m.month] ?? null;
    return {
      inflation: ownInflation,
      dollar: ownDollar,
      overBonds: ownInflation === null || !m.bondInflation ? null : { pct: ownInflation - m.bondInflation.pct, estimated: m.bondInflation.estimated },
      overFutures: ownDollar === null || m.dollar === null ? null : ownDollar - m.dollar,
      realRate: ownInflation === null || !m.span ? null : net(m.fixedRate, expectedInflationPct(m.span.fromISO, m.span.days, path)),
      dollarRate: net(m.fixedRate, ownDollar),
    };
  });
}
