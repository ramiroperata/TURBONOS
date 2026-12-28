import { formatDateAR } from "@/lib/format";
import type { PendingIndexCashflow } from "@/types/turbonos";

/**
 * Los pagos que tocaba cobrar y no se pueden calcular: falta el índice con el que se ajustan o el monto de un
 * pago viejo. Quedan afuera de la caja y del resultado, así que la cartera vale de menos hasta que aparezcan.
 */
export function unsummedPaymentsText(pending: readonly PendingIndexCashflow[]): string | null {
  const names = [...new Set(pending.map((p) => `${p.ticker} del ${formatDateAR(p.date)}`))];
  if (names.length === 0) return null;
  const listed = names.length <= 4 ? names.join(", ") : `${names.slice(0, 3).join(", ")} y ${names.length - 3} más`;
  return names.length === 1
    ? `Hay un pago sin sumar: ${listed}. Falta el índice o el monto para calcularlo.`
    : `Hay ${names.length} pagos sin sumar: ${listed}. Falta el índice o el monto para calcularlos.`;
}
