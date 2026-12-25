/**
 * Historial de la condición "poca caja y poco patrimonio" (`isThinBalance` en engine/issuerCredit.ts).
 *
 * Medido el 25/12/2026 con las planillas de la CNV de empresas no financieras con ONs. Cada balance se mira el
 * día en que se publicó y se cuenta si la empresa incumplió en los 12 meses siguientes: no pagó una deuda, pidió
 * concurso o anunció la reestructuración de toda su deuda financiera. Los canjes y prórrogas quedan afuera.
 * Los límites de la condición se eligieron mirando 2024-2026; 2019-2022 es la prueba con años que no se usaron.
 */
export interface ThinBalancePeriod {
  label: string;
  /** Incumplimientos medidos, y en cuántos algún balance de los 12 meses previos cumplía la condición. */
  defaults: number;
  defaultsFlagged: number;
  /** Empresas con balances sin incumplimiento en los 12 meses siguientes, y cuántas cumplieron la condición en alguno. */
  companies: number;
  companiesFlagged: number;
  /** Balances que cumplían la condición, y cuántos terminaron en incumplimiento dentro del año. */
  flagged: number;
  flaggedDefaulted: number;
}

export const THIN_BALANCE_RECORD: readonly ThinBalancePeriod[] = [
  { label: "2019 a 2022", defaults: 5, defaultsFlagged: 3, companies: 62, companiesFlagged: 6, flagged: 22, flaggedDefaulted: 6 },
  { label: "2024 a 2026", defaults: 11, defaultsFlagged: 7, companies: 75, companiesFlagged: 14, flagged: 64, flaggedDefaulted: 22 },
];
export const THIN_BALANCE_MEASURED_ISO = "2026-12-25";
