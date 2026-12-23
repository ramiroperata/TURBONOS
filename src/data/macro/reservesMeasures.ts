/**
 * Reservas netas según quién las calcula, a una fecha en que las dos cuentas oficiales están
 * publicadas juntas. Millones de dólares.
 */
export const OFFICIAL_NET_RESERVES = {
  month: "2025-12",
  /** Gráfico 2: resta los pasivos propios en moneda extranjera emitidos a menos de un año. */
  bcra: 2867,
  /** Cuadro 1, publicado en miles de millones con un decimal. Resta también las compras netas al FMI desde que empezó el programa. */
  fmi: -14100,
  source: {
    name: "BCRA, Informe de Política Monetaria de diciembre de 2025, páginas 55 a 57",
    url: "https://www.bcra.gob.ar/archivos/Pdfs/PublicacionesEstadisticas/informes/informe-politica-monetaria-2025-T4.pdf",
  },
} as const;
