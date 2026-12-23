/** Tarjetas de la vista Macro que se pueden abrir desde el buscador. */
export const MACRO_SECTIONS = [
  { id: "macro-lectura", label: "Macro: lectura del día", desc: "Cómo están el dólar, las reservas y los pesos", keywords: "estado resumen" },
  { id: "macro-puente", label: "Puente de reservas", desc: "De lo que compró el BCRA a lo que subieron las reservas", keywords: "bcra organismos fmi encajes" },
  { id: "macro-compras", label: "Compras de dólares del BCRA", desc: "Por día y por mes", keywords: "mulc intervencion" },
  { id: "macro-bandas", label: "Bandas cambiarias", desc: "Dólar oficial, techo y piso", keywords: "a3500 mayorista tipo de cambio" },
  { id: "macro-futuros", label: "Futuros contra el techo de la banda", desc: "Margen de cada contrato", keywords: "rofex dlr dolar" },
  { id: "macro-pesos", label: "Pesos y tasas cortas", desc: "REPO, BAIBAR, TAMAR y caución", keywords: "liquidez base monetaria" },
  { id: "macro-riesgo", label: "Riesgo país", desc: "Últimos 12 meses y estimación en vivo", keywords: "embi" },
  { id: "macro-dolares", label: "Dólares en los bancos y en el Tesoro", desc: "Depósitos, préstamos y encajes", keywords: "encajes" },
  { id: "macro-series", label: "Series macro y fuentes", desc: "Último dato, demora y CSV de cada serie", keywords: "descargar bajar excel" },
] as const;

export const seriesRowId = (seriesId: string) => `macro-serie-${seriesId}`;
