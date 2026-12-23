import { monthlyAverages } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";

/**
 * Cobertura de la dolarización privada, con el balance cambiario del BCRA. En millones de dólares:
 *
 *   cobertura = (cuenta corriente + inversión directa + deuda privada) / compras de billetes y transferencias
 *
 * Con 1 o más, los dólares que entraron por esas tres vías alcanzaron para los que compró el sector
 * privado; con menos, la diferencia salió de otro lado: del Tesoro, de organismos o de las reservas.
 * No cuenta la inversión de cartera, que muchas veces entra y sale el mismo mes por el canje de
 * transferencias.
 */

/**
 * Primer mes sin cepo para las personas: el BCRA lo levantó el 14 de abril de 2025 (Comunicación
 * "A" 8226). Antes casi no se podía comprar y la proporción no dice nada.
 */
export const FREE_SINCE = "2025-04";

export interface DollarizationMonth {
  /** Último día del mes. */
  date: string;
  /** Lo que compró el sector privado, neto. Negativo si vendió. */
  purchases: number;
  currentAccount: number;
  directInvestment: number;
  privateDebt: number;
  /** Suma de las tres vías por las que entraron dólares. */
  inflows: number;
  /** Cuántas veces lo que entró cubre lo que se compró, en 6 y en 12 meses. null si no hubo compras netas o si falta algún mes. */
  coverage6: number | null;
  coverage12: number | null;
  /** Compras del mes sobre el M2 transaccional, en %. null si falta alguno de los dos promedios. */
  pctOfM2: number | null;
}

/** Un mes por fila, desde que se puede comprar sin cepo. */
export function buildDollarization(series: MacroSeriesPoints): DollarizationMonth[] {
  const [current, investment, debt] = [
    series["cambios-cuenta-corriente"],
    series["cambios-inversion-directa"],
    series["cambios-deuda-privada"],
  ].map((points) => new Map(points));
  const rate = new Map(monthlyAverages(series["dolar-oficial"]));
  const m2 = new Map(monthlyAverages(series["m2-transaccional"]));
  const flows = series["cambios-dolarizacion"].flatMap(([date, balance]) => {
    const [currentAccount, directInvestment, privateDebt] = [current.get(date), investment.get(date), debt.get(date)];
    if (date < FREE_SINCE || currentAccount === undefined || directInvestment === undefined || privateDebt === undefined) return [];
    const inflows = currentAccount + directInvestment + privateDebt;
    return [{ date, purchases: -balance, currentAccount, directInvestment, privateDebt, inflows }];
  });
  return flows.map((month, i) => {
    const coverage = (months: number): number | null => {
      const window = flows.slice(i + 1 - months, i + 1);
      if (i + 1 < months) return null;
      const bought = window.reduce((sum, f) => sum + f.purchases, 0);
      const entered = window.reduce((sum, f) => sum + f.inflows, 0);
      return bought > 0 ? entered / bought : null;
    };
    const [a3500, pesos] = [rate.get(month.date), m2.get(month.date)];
    return {
      ...month,
      coverage6: coverage(6),
      coverage12: coverage(12),
      pctOfM2: a3500 && pesos ? ((month.purchases * a3500) / pesos) * 100 : null,
    };
  });
}
