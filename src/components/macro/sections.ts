/** Temas de la vista Macro: cada uno se abre desde el monitoreo general. El `id` va en la URL. */
export const MACRO_TOPICS = [
  { id: "proximos", label: "Próximos datos y sorpresas", desc: "Qué sale, a qué hora y qué se espera" },
  { id: "bonos", label: "Qué bonos mueve cada dato", desc: "Qué gana y qué pierde cada bono, y qué pasó otras veces" },
  { id: "dolar", label: "Dólar y bandas", desc: "Distancia al techo y al piso, y futuros" },
  { id: "reservas", label: "Reservas", desc: "Netas y supernetas, qué las movió y compras del BCRA" },
  { id: "liquidez", label: "Liquidez", desc: "Pesos y dólares de los bancos, tasas cortas y tasa real" },
  { id: "inflacion", label: "Inflación", desc: "General, núcleo, momentum, rubros y REM" },
  { id: "comercio", label: "Balanza comercial", desc: "Exportaciones, importaciones y saldo" },
  { id: "actividad", label: "Actividad", desc: "EMAE por mes y contra un año antes" },
  { id: "riesgo", label: "Riesgo país", desc: "Los últimos 12 meses y la estimación en vivo" },
  { id: "series", label: "Series y fuentes", desc: "Último dato, demora y descarga de cada serie" },
] as const;

export type MacroTopicId = (typeof MACRO_TOPICS)[number]["id"];

export const isMacroTopic = (id: string | null | undefined): id is MacroTopicId => MACRO_TOPICS.some((t) => t.id === id);

/** Tarjetas de la vista Macro que se pueden abrir desde el buscador, con su tema. */
export const MACRO_SECTIONS: ReadonlyArray<{ id: string; topic: MacroTopicId | null; label: string; desc: string; keywords: string }> = [
  { id: "macro-general", topic: null, label: "Macro: monitoreo general", desc: "Dólar, tasas, inflación, reservas y riesgo país", keywords: "estado indicadores tablero" },
  { id: "macro-agenda", topic: "proximos", label: "Próximos datos", desc: "Fecha, hora y qué se espera de cada dato", keywords: "calendario agenda indec publicaciones" },
  { id: "macro-sorpresas", topic: "proximos", label: "Sorpresas contra el REM", desc: "Cada dato contra lo que esperaba la encuesta", keywords: "expectativas consenso desvios" },
  {
    id: "macro-efecto",
    topic: "bonos",
    label: "Efecto de cada dato en los bonos",
    desc: "Inflación, dólar, tasa y riesgo país, por familia y por bono",
    keywords: "sensibilidad choque shock escenario sorpresa ganan pierden matriz",
  },
  { id: "macro-ranking", topic: "bonos", label: "Bonos que más ganan y más pierden", desc: "Con todos los movimientos juntos", keywords: "ranking sensibilidad" },
  { id: "macro-mi-cartera", topic: "bonos", label: "Efecto en tu cartera", desc: "Cuánta plata gana o pierde cada tenencia", keywords: "portfolio posicion resultado" },
  {
    id: "macro-reaccion",
    topic: "bonos",
    label: "Cuánto se movieron los bonos con cada dato",
    desc: "Desde 2023, contra un día común",
    keywords: "reaccion historica evento ipc emae sorpresa",
  },
  { id: "macro-episodios", topic: "bonos", label: "Cada IPC y lo que hicieron los bonos", desc: "Sorpresa contra el REM y rueda siguiente", keywords: "episodios historia inflacion" },
  { id: "macro-bandas", topic: "dolar", label: "Bandas cambiarias", desc: "Dólar oficial, techo y piso", keywords: "a3500 mayorista tipo de cambio" },
  { id: "macro-futuros", topic: "dolar", label: "Futuros contra el techo de la banda", desc: "Margen de cada contrato", keywords: "rofex dlr dolar" },
  {
    id: "macro-netas",
    topic: "reservas",
    label: "Reservas netas y supernetas",
    desc: "Por mes con la planilla del BCRA y estimadas por día",
    keywords: "rin liquidas swap china encajes bopreal repo fmi",
  },
  { id: "macro-netas-cuenta", topic: "reservas", label: "De las brutas a las supernetas", desc: "Qué se resta, renglón por renglón", keywords: "netas pasivos bcra fmi" },
  { id: "macro-puente", topic: "reservas", label: "Puente de reservas", desc: "De lo que compró el BCRA a lo que subieron las reservas", keywords: "bcra organismos fmi encajes" },
  { id: "macro-compras", topic: "reservas", label: "Compras de dólares del BCRA", desc: "Por día y por mes", keywords: "mulc intervencion" },
  { id: "macro-pesos", topic: "liquidez", label: "Pesos y tasas cortas", desc: "REPO, BAIBAR, TAMAR y caución", keywords: "liquidez base monetaria" },
  { id: "macro-dolares", topic: "liquidez", label: "Dólares en los bancos y en el Tesoro", desc: "Depósitos, préstamos y encajes", keywords: "encajes" },
  { id: "macro-tasa-real", topic: "liquidez", label: "Incentivo de tasa real", desc: "Caución, plazo fijo y TAMAR contra la inflación y el dólar", keywords: "ex ante ex post carry rem tem" },
  { id: "macro-composicion", topic: "liquidez", label: "Índice de composición monetaria", desc: "Pesos para gastar sobre el M3 privado", keywords: "m2 m3 transaccional agregados plazo fijo circulante" },
  { id: "macro-ipc", topic: "inflacion", label: "Inflación mensual y REM", desc: "General, núcleo y lo que espera la encuesta", keywords: "ipc indec nucleo regulados estacionales" },
  { id: "macro-rubros", topic: "inflacion", label: "Inflación por rubro", desc: "Alimentos, vivienda, transporte y los demás", keywords: "ipc divisiones servicios bienes" },
  { id: "macro-momentum", topic: "inflacion", label: "Momentum inflacionario", desc: "Ritmo de 3 meses contra 12", keywords: "aceleracion anualizada nucleo tendencia" },
  { id: "macro-momentum-rubros", topic: "inflacion", label: "Momentum por rubro", desc: "Qué rubros se aceleran", keywords: "difusion ipc divisiones" },
  { id: "macro-comercio", topic: "comercio", label: "Balanza comercial", desc: "Exportaciones, importaciones y saldo", keywords: "ica comercio exterior superavit" },
  { id: "macro-actividad", topic: "actividad", label: "Actividad económica", desc: "EMAE sin estacionalidad", keywords: "emae pbi crecimiento" },
  { id: "macro-riesgo", topic: "riesgo", label: "Riesgo país", desc: "Últimos 12 meses y estimación en vivo", keywords: "embi" },
  { id: "macro-series", topic: "series", label: "Series macro y fuentes", desc: "Último dato, demora y CSV de cada serie", keywords: "descargar bajar excel" },
];

const SERIES_ROW = "macro-serie-";
export const seriesRowId = (seriesId: string) => `${SERIES_ROW}${seriesId}`;

/** En qué tema está una tarjeta o una serie. null para el monitoreo general. */
export const topicOf = (cardId: string): MacroTopicId | null =>
  cardId.startsWith(SERIES_ROW) ? "series" : (MACRO_SECTIONS.find((s) => s.id === cardId)?.topic ?? null);
