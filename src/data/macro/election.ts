/**
 * Fechas de la elección presidencial de 2027. El cambio de gobierno está en `argLawCurve.ts`
 * (`NEXT_GOVERNMENT_DATE`), que también lo usa para valuar los Bonares.
 *
 * Al 23/12/2026 el Poder Ejecutivo todavía no convocó: cuando salga el decreto, confirmar las dos y
 * cambiar `runoffConfirmed`.
 */
export const ELECTION = {
  year: 2027,
  /** Cuarto domingo de octubre: artículo 53 del Código Electoral Nacional (Ley 19.945). */
  firstRound: "2027-10-24",
  firstRoundSource: "https://www.argentina.gob.ar/normativa/nacional/ley-19945-19442/actualizacion",
  /**
   * Prevista, según la prensa (Ámbito y Letra P, diciembre de 2026). La Constitución da hasta 30 días
   * después de la primera vuelta (artículo 96), así que no puede pasar del 23/11.
   */
  runoff: "2027-11-21",
  runoffConfirmed: false,
} as const;
