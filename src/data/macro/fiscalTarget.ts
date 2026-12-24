/**
 * Metas de resultado primario del acuerdo con el FMI: lo que el Sector Público Nacional tiene que acumular
 * desde el 1 de enero. Se cargan a mano cuando el FMI publica una revisión. Las de 2027 las fijó la tercera,
 * de diciembre de 2026, y todavía no están cargadas: el informe de mayo traía otra, indicativa, para junio.
 */
export interface FiscalMark {
  /** Hasta qué mes se acumula, YYYY-MM. */
  month: string;
  /** En millones de pesos. */
  amountM: number;
  /** Como la dice el informe, en % del PBI. */
  gdpPct?: number;
  /** false si es indicativa: no cumplirla no frena el acuerdo. */
  binding: boolean;
}

export const FISCAL_TARGET: { source: string; url: string; marks: readonly FiscalMark[] } = {
  source: "informe del FMI de mayo de 2026, cuadro 2, página 107",
  url: "https://www.imf.org/-/media/files/publications/cr/2026/english/1argea2026001.pdf#page=111",
  marks: [
    { month: "2026-03", amountM: 4_286_400, binding: false },
    { month: "2026-06", amountM: 6_861_100, binding: true },
    { month: "2026-12", amountM: 16_259_900, gdpPct: 1.4, binding: true },
  ],
};
