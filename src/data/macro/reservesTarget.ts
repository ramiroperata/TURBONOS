/**
 * Meta de reservas netas del acuerdo con el FMI: cuánto tienen que cambiar desde el 31/12/2024, en millones
 * de dólares. Se carga a mano con cada revisión. El FMI las publica en miles de millones, con un decimal.
 *
 * Su cuenta (memorando técnico, punto 11, páginas 108 y 109) resta los encajes, los swaps, los préstamos de
 * hasta un año y lo que el FMI prestó en el programa, y valúa todo a cambios fijos. No es la de "netas" de
 * `netReserves.ts`, que no resta lo del FMI y sí los REPO.
 */
export interface ReservesMark {
  date: string;
  targetM: number;
  /** La meta corregida por los préstamos de otros organismos que entraron de más o de menos. */
  adjustedM: number | null;
  /** Lo que midió el FMI. null si todavía no lo publicó. */
  actualM: number | null;
  /** false si es indicativa: no cumplirla no frena el acuerdo. */
  binding: boolean;
}

/** El cambio al 31/12/2025: el informe dice cuánto subieron en 2026, y el resto sale de sumar. */
const END_2025 = -12_100;

export const RESERVES_TARGET = {
  source: "tercera revisión del FMI, diciembre de 2026, cuadro 2, páginas 101 y 102",
  url: "https://www.elibrary.imf.org/view/journals/002/2026/317/002.2026.issue-317-en.xml",
  marks: [
    { date: "2025-06-13", targetM: -500, adjustedM: 200, actualM: -3_300, binding: true },
    { date: "2025-12-31", targetM: -1_000, adjustedM: -1_600, actualM: END_2025, binding: true },
    { date: "2026-03-31", targetM: -1_500, adjustedM: -1_600, actualM: -10_500, binding: false },
    { date: "2026-06-30", targetM: -8_600, adjustedM: -8_600, actualM: -4_700, binding: true },
    { date: "2026-12-31", targetM: -4_100, adjustedM: null, actualM: null, binding: true },
    { date: "2027-06-30", targetM: 400, adjustedM: null, actualM: null, binding: true },
  ] satisfies ReservesMark[] as readonly ReservesMark[],
  /** Otras fechas que midió el FMI. Marzo de 2025, cuadro 2; septiembre y noviembre de 2026, página 11: subieron 8,6 y 7,3 en el año. */
  measured: [
    ["2025-03-31", -4_900],
    ["2026-09-30", END_2025 + 8_600],
    ["2026-11-27", END_2025 + 7_300],
  ] as ReadonlyArray<readonly [date: string, changeM: number]>,
  /** Lo que el FMI espera para la próxima fecha (página 23, nota 16): 11,0 en el año. */
  projection: { date: "2026-12-31", changeM: END_2025 + 11_000 },
  /**
   * Préstamos de organismos que la planilla del BCRA de noviembre trae en la nota (c) y la de octubre no. No se
   * sabe si entraron antes o después de la última medición del FMI, que resta los de hasta un año. Con una medición
   * nueva se vuelve a mirar: cero si no hay dudas.
   */
  loansM: 703 as number,
  /** Cuánto se apartó la cuenta de `changeOnFundBasis` del cambio que midió el FMI entre junio, septiembre y noviembre de 2026, como máximo. */
  checkedErrorM: 150,
  /** Con qué monto de préstamos de otros organismos se fijó la meta de diciembre (memorando técnico, cuadro 3, página 110). */
  expectedLoansM: 2_000,
} as const;

/**
 * Capital que entra del FMI y que se le devuelve, en millones de DEG: mueve las reservas y no la cuenta de la
 * meta. Los pagos futuros son los del calendario del FMI al 30/11/2026. El desembolso del 17/12/2026 es el de la
 * tercera revisión (página 1 del informe): los próximos se agregan cuando entran.
 */
export const FUND_FLOWS = {
  url: "https://www.imf.org/external/np/fin/tad/extforth.aspx?memberKey1=30&date1key=2026-11-30&category=FORTH&year=2026&trxtype=REPCHG&overforth=F&schedule=exp&extend=y",
  /** Dólares por DEG a los cambios del programa: 1.992,62 sobre 1.459,42 (memorando técnico, cuadro 2, página 106). */
  usdPerSdr: 1992.62 / 1459.42,
  flows: [
    ["2026-05-26", 763],
    ["2026-09-25", -583.333],
    ["2026-12-17", 636],
    ["2026-12-24", -250],
    ["2027-03-25", -583.333],
    ["2027-04-07", -250],
    ["2027-06-22", -375],
    ["2027-06-28", -250],
  ] as ReadonlyArray<readonly [date: string, sdrM: number]>,
} as const;
