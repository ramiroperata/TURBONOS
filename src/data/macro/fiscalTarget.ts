/**
 * Metas de resultado primario del acuerdo con el FMI: lo que el Sector Público Nacional tiene que acumular
 * desde el 1 de enero. Se cargan a mano cuando el FMI publica una revisión. La de diciembre de 2027 todavía
 * no existe: la fija una revisión posterior.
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
  /**
   * true si se mide con la definición de la tercera revisión (memorando técnico, punto 5, páginas 107 y 108):
   * lo que se le paga a la Ciudad por la cautelar de la Corte no cuenta como gasto. Marzo y junio de 2026 se
   * midieron antes, contándolo.
   */
  courtExcluded: boolean;
}

export const FISCAL_TARGET: { source: string; url: string; marks: readonly FiscalMark[] } = {
  source: "tercera revisión del FMI, diciembre de 2026, cuadro 2, página 102",
  url: "https://www.elibrary.imf.org/view/journals/002/2026/317/002.2026.issue-317-en.xml",
  marks: [
    { month: "2026-03", amountM: 4_286_400, binding: false, courtExcluded: false },
    { month: "2026-06", amountM: 6_861_100, binding: true, courtExcluded: false },
    { month: "2026-12", amountM: 16_259_900, gdpPct: 1.4, binding: true, courtExcluded: true },
    { month: "2027-06", amountM: 7_691_500, binding: true, courtExcluded: true },
  ],
};
