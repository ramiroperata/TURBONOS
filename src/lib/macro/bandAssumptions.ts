import type { BandInflation } from "@/engine/macro/bandProjection";
import { formatNumberAR } from "@/lib/format";
import { formatMonthName } from "@/lib/macro/formatMacro";

/** "la inflación que descuentan los bonos: 1,6% en diciembre y 2,1% en enero" */
export function describeAssumptions(assumptions: readonly BandInflation[]): string | null {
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
