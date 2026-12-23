/** Temas de la vista Macro, en el orden en que aparecen: de lo general al detalle. */
export const MACRO_TOPICS = [
  { id: "macro-general", label: "Monitoreo general" },
  { id: "macro-proximos", label: "Próximos datos" },
  { id: "macro-tema-dolar", label: "Dólar y bandas" },
  { id: "macro-tema-reservas", label: "Reservas" },
  { id: "macro-tema-liquidez", label: "Liquidez" },
  { id: "macro-tema-inflacion", label: "Inflación" },
  { id: "macro-tema-comercio", label: "Balanza comercial" },
  { id: "macro-tema-actividad", label: "Actividad" },
  { id: "macro-tema-riesgo", label: "Riesgo país" },
  { id: "macro-tema-series", label: "Series y fuentes" },
] as const;

export type MacroTopicId = (typeof MACRO_TOPICS)[number]["id"];

/** Tarjetas de la vista Macro que se pueden abrir desde el buscador. */
export const MACRO_SECTIONS = [
  { id: "macro-general", label: "Macro: monitoreo general", desc: "Dólar, tasas, inflación, reservas y riesgo país", keywords: "estado indicadores tablero" },
  { id: "macro-agenda", label: "Próximos datos", desc: "Fecha, hora y qué se espera de cada dato", keywords: "calendario agenda indec publicaciones" },
  { id: "macro-sorpresas", label: "Sorpresas contra el REM", desc: "Cada dato contra lo que esperaba la encuesta", keywords: "expectativas consenso desvios" },
  { id: "macro-bandas", label: "Bandas cambiarias", desc: "Dólar oficial, techo y piso", keywords: "a3500 mayorista tipo de cambio" },
  { id: "macro-futuros", label: "Futuros contra el techo de la banda", desc: "Margen de cada contrato", keywords: "rofex dlr dolar" },
  { id: "macro-puente", label: "Puente de reservas", desc: "De lo que compró el BCRA a lo que subieron las reservas", keywords: "bcra organismos fmi encajes" },
  { id: "macro-compras", label: "Compras de dólares del BCRA", desc: "Por día y por mes", keywords: "mulc intervencion" },
  { id: "macro-pesos", label: "Pesos y tasas cortas", desc: "REPO, BAIBAR, TAMAR y caución", keywords: "liquidez base monetaria" },
  { id: "macro-dolares", label: "Dólares en los bancos y en el Tesoro", desc: "Depósitos, préstamos y encajes", keywords: "encajes" },
  { id: "macro-ipc", label: "Inflación mensual y REM", desc: "General, núcleo y lo que espera la encuesta", keywords: "ipc indec nucleo regulados estacionales" },
  { id: "macro-rubros", label: "Inflación por rubro", desc: "Alimentos, vivienda, transporte y los demás", keywords: "ipc divisiones servicios bienes" },
  { id: "macro-comercio", label: "Balanza comercial", desc: "Exportaciones, importaciones y saldo", keywords: "ica comercio exterior superavit" },
  { id: "macro-actividad", label: "Actividad económica", desc: "EMAE sin estacionalidad", keywords: "emae pbi crecimiento" },
  { id: "macro-riesgo", label: "Riesgo país", desc: "Últimos 12 meses y estimación en vivo", keywords: "embi" },
  { id: "macro-series", label: "Series macro y fuentes", desc: "Último dato, demora y CSV de cada serie", keywords: "descargar bajar excel" },
] as const;

export const seriesRowId = (seriesId: string) => `macro-serie-${seriesId}`;
