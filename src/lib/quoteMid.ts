/**
 * Mid de una cotización, criterio único para todas las rutas.
 *
 * - Libro sano (bid ≤ ask): promedio de puntas.
 * - Libro cruzado (bid > ask, cualquier magnitud): las puntas no son simultáneas
 *   o una quedó vieja; el promedio no es un precio operable, se usa el último.
 *   (Antes algunas rutas toleraban hasta 5% de cruce y otras no lo controlaban.)
 * - Una sola punta: último operado si existe; si no, la punta disponible.
 */
export function computeQuoteMid(
  bid: number | null,
  ask: number | null,
  last: number | null
): number | null {
  if (bid !== null && ask !== null) {
    if (bid > ask) return last ?? null;
    return Number(((bid + ask) / 2).toFixed(4));
  }
  return last ?? ask ?? bid ?? null;
}
