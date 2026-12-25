/**
 * Semanas en las que el mercado argentino se movió de golpe, para ver qué le habría pasado a la cartera
 * de hoy. `prev` es la rueda anterior al hecho y `to` la última de la ventana: el retorno va de un cierre
 * al otro.
 *
 * Los dólares son los cierres de esas dos ruedas:
 * - MEP: AL30 contra AL30D (Data912); en 2019 y 2020, la serie "bolsa" de ArgentinaDatos.
 * - CCL: la serie "contadoconliqui" de ArgentinaDatos. No se usa AL30/AL30C porque en 2022 y 2023 la
 *   especie C casi no operaba o estaba intervenida, y daba un dólar distinto del que descontaban los
 *   CEDEARs. Hasta mediados de marzo de 2020 esa serie fecha cada cierre un día después (se ve
 *   comparándola con el MEP): para esas ruedas va el valor publicado a la rueda siguiente.
 *
 * La semana posterior a la elección general de octubre de 2023 no está: ese CCL bajó 7% medido con AL30
 * y 18% según el publicado, y el resultado en dólares depende de cuál se use.
 */
export interface MarketEpisode {
  id: string;
  label: string;
  /** Última rueda antes del hecho. */
  prev: string;
  /** Primera rueda de la ventana. */
  from: string;
  /** Última rueda de la ventana. */
  to: string;
  description: string;
  sources: ReadonlyArray<{ label: string; url: string }>;
  /** Pesos por dólar al cierre de `prev` y de `to`. */
  mep: readonly [number, number];
  ccl: readonly [number, number];
}

export const MARKET_EPISODES: readonly MarketEpisode[] = [
  {
    id: "noviembre-2026",
    label: "Noviembre de 2026",
    prev: "2026-11-13",
    from: "2026-11-16",
    to: "2026-11-20",
    description: "La peor semana del S&P 500 desde abril de 2025 (-8,6%). El riesgo país pasó los 1.000 puntos.",
    sources: [
      { label: "La Nación", url: "https://www.lanacion.com.ar/usa/how-major-us-stock-indexes-fared-friday-11202026-nid20112026/" },
      {
        label: "Diario Panorama",
        url: "https://www.diariopanorama.com/noticia/573649/fuerte-caida-bonos-argentinos-riesgo-pais-supero-1000-puntos-dolar-mayorista-alcanzo-record",
      },
    ],
    mep: [1576.92, 1701.05],
    ccl: [1671.9, 1806.2],
  },
  {
    id: "nacional-2025",
    label: "Elección nacional de 2025",
    prev: "2025-10-24",
    from: "2025-10-27",
    to: "2025-10-31",
    description: "La semana posterior a la legislativa del domingo 26/10.",
    sources: [
      {
        label: "Bloomberg Línea",
        url: "https://www.bloomberglinea.com/latinoamerica/argentina/bonos-y-acciones-argentinas-se-disparan-tras-el-triunfo-electoral-de-milei/",
      },
    ],
    mep: [1549.44, 1477.46],
    ccl: [1562.5, 1499.1],
  },
  {
    id: "bonaerense-2025",
    label: "Elección bonaerense de 2025",
    prev: "2025-09-05",
    from: "2025-09-08",
    to: "2025-09-19",
    description: "Desde la votación del domingo 7/9 hasta la rueda previa al anuncio de apoyo del Tesoro de EE.UU. (22/9).",
    sources: [
      {
        label: "La Nación",
        url: "https://lanacion.com.ar/economia/negocios/el-valor-de-las-principales-empresas-argentinas-cayo-us7865-millones-en-un-dia-tras-las-elecciones-nid09092025/",
      },
    ],
    mep: [1383.33, 1551.03],
    ccl: [1386.1, 1553.6],
  },
  {
    id: "cepo-2025",
    label: "Salida del cepo",
    prev: "2025-04-11",
    from: "2025-04-14",
    to: "2025-04-16",
    description: "Las tres primeras ruedas con bandas y sin restricción para personas. Bajaron los dólares financieros.",
    sources: [
      {
        label: "La Capital",
        url: "https://www.lacapital.com.ar/economia/el-dolar-salto-1210-el-fin-del-cepo-y-el-mercado-celebro-fuerte-suba-bonos-y-acciones-n10190177.html/amp",
      },
    ],
    mep: [1333.33, 1165.93],
    ccl: [1349.8, 1191],
  },
  {
    id: "aranceles-2025",
    label: "Aranceles de Trump",
    prev: "2025-04-01",
    from: "2025-04-03",
    to: "2025-04-08",
    description: "Del anuncio del 2/4 (feriado acá) a la rueda previa a la pausa de 90 días. Cayó todo el mundo.",
    sources: [
      {
        label: "La Nación",
        url: "https://www.lanacion.com.ar/economia/por-que-se-produjo-este-lunes-negro-en-los-mercados-nid07042025/",
      },
    ],
    mep: [1314.47, 1376.58],
    ccl: [1315.6, 1375.3],
  },
  {
    id: "dolar-2024",
    label: "Suba del dólar de mayo de 2024",
    prev: "2024-05-17",
    from: "2024-05-20",
    to: "2024-05-23",
    description: "Los dólares financieros subieron 14% en cuatro ruedas, después de la baja de tasa a 40%.",
    sources: [
      {
        label: "La Nación",
        url: "https://www.lanacion.com.ar/economia/dolar/dolar-hoy-dolar-blue-hoy-a-cuanto-cotiza-este-miercoles-22-de-mayo-nid22052024",
      },
    ],
    mep: [1071.12, 1234.4],
    ccl: [1103.2, 1254],
  },
  {
    id: "balotaje-2023",
    label: "Balotaje de 2023",
    prev: "2023-11-17",
    from: "2023-11-21",
    to: "2023-11-28",
    description: "Las seis ruedas posteriores a la votación del domingo 19/11, hasta que los dólares financieros volvieron adonde estaban.",
    sources: [{ label: "Ámbito", url: "https://www.ambito.com/bonos-dolares-alzas-13-y-riesgo-pais-perfora-los-2200-puntos-n5880984" }],
    mep: [855.23, 861.4],
    ccl: [873.88, 865.07],
  },
  {
    id: "paso-2023",
    label: "PASO de 2023",
    prev: "2023-08-11",
    from: "2023-08-14",
    to: "2023-08-18",
    description: "La semana posterior a las primarias del domingo 13/8. El lunes el dólar oficial subió 22%.",
    sources: [
      {
        label: "Ámbito",
        url: "https://www.ambito.com/finanzas/los-bonos-argentinos-se-desploman-12-sorpresivo-respaldo-milei-las-paso-n5794730",
      },
    ],
    mep: [539.83, 652.62],
    ccl: [601.24, 745.78],
  },
  {
    id: "cer-2022",
    label: "Caída de los bonos CER de 2022",
    prev: "2022-06-07",
    from: "2022-06-08",
    to: "2022-06-10",
    description: "Rescates en los fondos y ventas de deuda en pesos ajustada por inflación.",
    sources: [{ label: "Informe monetario del BCRA", url: "https://www.bcra.gob.ar/publicaciones/informe-monetario-mensual-junio-de-2022/" }],
    mep: [208.71, 220.95],
    ccl: [210.17, 227.61],
  },
  {
    id: "covid-2020",
    label: "Covid",
    prev: "2020-02-19",
    from: "2020-02-20",
    to: "2020-03-20",
    description: "Del máximo del S&P 500 (19/2) a la última rueda local antes de su mínimo (23/3, feriado acá).",
    sources: [
      {
        label: "S&P Dow Jones Indices",
        url: "https://www.spglobal.com/spdji/es/commentary/article/bye-bye-bull-market-reaction-to-coronavirus/",
      },
    ],
    mep: [80.74, 91.4],
    ccl: [81.74, 89.93],
  },
  {
    id: "paso-2019",
    label: "PASO de 2019",
    prev: "2019-08-09",
    from: "2019-08-12",
    to: "2019-08-16",
    description: "La semana posterior a las primarias del domingo 11/8. El Merval cayó 38% en pesos el lunes.",
    sources: [
      {
        label: "Cronista",
        url: "https://www.cronista.com/finanzas-mercados/efecto-paso-dos-anos-atras-el-merval-protagonizo-el-segundo-mayor-desplome-bursatil-de-la-historia",
      },
    ],
    mep: [45.28, 55.88],
    ccl: [46.19, 56.87],
  },
];
