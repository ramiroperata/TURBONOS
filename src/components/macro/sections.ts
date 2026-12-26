/**
 * Temas de la vista Macro. El `id` va en la URL. Las series no llevan `inNav`: se abren desde el botón
 * que dice cuántas están al día. `navLabel` es el nombre en la tira, cuando el del tema es muy largo.
 */
export const MACRO_TOPICS = [
  { id: "proximos", label: "Agenda", inNav: true },
  { id: "bonos", label: "Qué bonos mueve cada dato", navLabel: "Bonos afectados", inNav: true },
  { id: "empates", label: "Tasa fija, CER y linked", inNav: true },
  { id: "eleccion", label: "Elección", inNav: true },
  { id: "dolar", label: "Dólar", inNav: true },
  { id: "tesoro", label: "Fiscal y deuda en pesos", inNav: true },
  { id: "reservas", label: "Reservas", inNav: true },
  { id: "liquidez", label: "Liquidez", inNav: true },
  { id: "inflacion", label: "Inflación", inNav: true },
  { id: "actividad", label: "Actividad y comercio", inNav: true },
  { id: "riesgo", label: "Riesgo país y afuera", inNav: true },
  { id: "series", label: "Series y fuentes", inNav: false },
] as const;

/** Los de la tira que está siempre a la vista. */
export const MACRO_NAV = MACRO_TOPICS.filter((t) => t.inNav).map((t) => ({ id: t.id, label: "navLabel" in t ? t.navLabel : t.label }));

export type MacroTopicId = (typeof MACRO_TOPICS)[number]["id"];

/** Temas que ahora son parte de otro: los enlaces que ya se compartieron siguen abriendo lo mismo. */
const MOVED: Readonly<Record<string, { topic: MacroTopicId; card: string }>> = {
  comercio: { topic: "actividad", card: "macro-comercio" },
  global: { topic: "riesgo", card: "macro-treasury" },
};

/** Qué abre un enlace: el tema y, si estaba en otro, la tarjeta. null si no existe. */
export function findTopic(id: string | null | undefined): { topic: MacroTopicId; card: string | null } | null {
  const own = MACRO_TOPICS.find((t) => t.id === id);
  return own ? { topic: own.id, card: null } : id && Object.hasOwn(MOVED, id) ? MOVED[id] : null;
}

/** La pantalla de mesa, en el buscador. */
export const DESK_SECTION = "macro-mesa";

/** Tarjetas de la vista Macro que se pueden abrir desde el buscador, con su tema. */
export const MACRO_SECTIONS: ReadonlyArray<{ id: string; topic: MacroTopicId | null; label: string; desc: string; keywords: string }> = [
  { id: "macro-general", topic: null, label: "Macro: monitoreo general", desc: "Dólar, tasas, inflación, reservas y riesgo país", keywords: "estado indicadores tablero mep ccl contado con liquidacion brecha canje caucion" },
  { id: DESK_SECTION, topic: null, label: "Macro: pantalla de mesa", desc: "Todo Macro a la vista, para un monitor grande", keywords: "monitor grande pantalla completa tablero grafico comparar" },
  { id: "macro-agenda", topic: "proximos", label: "Agenda", desc: "Datos, licitaciones del Tesoro, pagos y feriados", keywords: "calendario proximos datos indec publicaciones vencimientos cupones subasta llamado" },
  { id: "macro-sorpresas", topic: "proximos", label: "Sorpresas contra el REM", desc: "Cada dato contra lo que esperaba la encuesta", keywords: "expectativas consenso desvios" },
  { id: "macro-sorpresa-nominal", topic: "proximos", label: "Índice de sorpresa nominal", desc: "Inflación general y núcleo contra el REM, acumuladas", keywords: "sorpresas desvios encuesta" },
  {
    id: "macro-empate-inflacion",
    topic: "empates",
    label: "Inflación que empata tasa fija y CER",
    desc: "Por vencimiento, contra el REM y según las puntas",
    keywords: "breakeven break even implicita lecap boncap boncer ipc real",
  },
  {
    id: "macro-empate-pesos",
    topic: "empates",
    label: "Cuánto rinde cada bono en pesos",
    desc: "Tasa fija, CER y dólar linked, con el REM y con los futuros",
    keywords: "tem comparar lecap boncer linked sintetico escenario",
  },
  {
    id: "macro-empate-dolar",
    topic: "empates",
    label: "Dólar que empata tasa fija y dólar linked",
    desc: "Por vencimiento, contra el futuro y el REM",
    keywords: "breakeven break even devaluacion implicita rofex a3500",
  },
  {
    id: "macro-empate-real",
    topic: "empates",
    label: "Dólar contra inflación: linked y CER",
    desc: "Cuánto más que la inflación tiene que subir el dólar",
    keywords: "breakeven tipo de cambio real devaluacion atraso",
  },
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
  {
    id: "macro-eleccion-curvas",
    topic: "eleccion",
    label: "Tasa según el vencimiento, antes y después de la elección",
    desc: "Dólar futuro, CER, dólar linked y Bonares",
    keywords: "electoral voto octubre 2027 riesgo politico curva forward",
  },
  {
    id: "macro-eleccion-tramos",
    topic: "eleccion",
    label: "Lo que paga cada tramo de la elección",
    desc: "Tasa forward que cruza el voto, y según las puntas",
    keywords: "electoral forward ao27 ao28 tzxs7 tzxd7 premio",
  },
  { id: "macro-eleccion-fechas", topic: "eleccion", label: "Fechas de la elección", desc: "Primera vuelta, balotaje y cambio de gobierno", keywords: "electoral calendario paso asuncion" },
  { id: "macro-bandas", topic: "dolar", label: "Bandas cambiarias", desc: "Dólar oficial, techo y piso", keywords: "a3500 mayorista tipo de cambio techo piso" },
  { id: "macro-futuros", topic: "dolar", label: "Futuros contra el techo de la banda", desc: "Margen de cada contrato", keywords: "matba rofex dlr dolar futuro devaluacion" },
  {
    id: "macro-tocar-banda",
    topic: "dolar",
    label: "Probabilidad de tocar la banda",
    desc: "Techo y piso, con los futuros y la volatilidad del dólar",
    keywords: "probabilidad implicita techo piso barrera volatilidad salto devaluacion romper",
  },
  { id: "macro-brechas", topic: "dolar", label: "Brechas del dólar", desc: "MEP y CCL contra el oficial, y canje, con su historia", keywords: "brecha mep ccl contado con liquidacion bolsa canje oficial a3500 financieros" },
  { id: "macro-tcr", topic: "dolar", label: "Tipo de cambio real", desc: "ITCRM del BCRA y contra cada socio", keywords: "itcrm multilateral bilateral atraso competitividad" },
  { id: "macro-dolarizacion", topic: "dolar", label: "Cobertura de la dolarización privada", desc: "Dólares que entran contra los que compra el sector privado", keywords: "balance cambiario mulc fae atesoramiento" },
  { id: "macro-carry", topic: "empates", label: "Carry ajustado por riesgo", desc: "Lecaps y Boncaps contra la volatilidad del dólar", keywords: "breakeven equilibrio lecap cubierta sintetico volatilidad" },
  {
    id: "macro-tesoro-vencimientos",
    topic: "tesoro",
    label: "Pesos que vencen del Tesoro",
    desc: "Por mes y por tipo de bono, con la elección marcada",
    keywords: "deuda vencimientos lecap boncap cer tamar dual linked muro perfil rollover",
  },
  { id: "macro-tesoro-licitaciones", topic: "tesoro", label: "Últimas licitaciones del Tesoro", desc: "Lo que vencía, lo que adjudicó, renovación y plazo", keywords: "rollover subasta ofertas primario" },
  { id: "macro-tesoro-bonos", topic: "tesoro", label: "Qué vence en pesos, bono por bono", desc: "Día de pago, monto y acumulado", keywords: "deuda vencimientos lecap cer agenda" },
  {
    id: "macro-tesoro-proxima",
    topic: "tesoro",
    label: "Próxima licitación contra el secundario",
    desc: "Qué tasa conviene ofrecer, frente a comprar en BYMA",
    keywords: "licitaciones subasta primaria comparador breakeven canje reapertura oferta llamado",
  },
  { id: "macro-tesoro-cortes", topic: "tesoro", label: "Tasa de corte de las licitaciones", desc: "Contra la tasa de hoy de cada bono", keywords: "corte adjudicado tem premio subasta" },
  {
    id: "macro-fiscal-meta",
    topic: "tesoro",
    label: "Resultado primario y meta del FMI",
    desc: "Acumulado del año, próxima meta y lo que espera el REM",
    keywords: "fiscal superavit deficit hacienda acuerdo programa primario pbi",
  },
  { id: "macro-fiscal-cuenta", topic: "tesoro", label: "De la caja a la meta del FMI", desc: "Lo que el FMI no cuenta y la diferencia en cada fecha", keywords: "fiscal primario programa cuenta extraordinarios cautelar ciudad caba corte" },
  { id: "macro-fiscal-mes", topic: "tesoro", label: "Resultado fiscal por mes", desc: "Primario, intereses y financiero", keywords: "superavit deficit hacienda imig base caja" },
  { id: "macro-fiscal-real", topic: "tesoro", label: "Ingresos y gasto, sin inflación", desc: "Contra un año antes, por mes y en el año", keywords: "fiscal recaudacion gasto primario real interanual ajuste" },
  {
    id: "macro-netas",
    topic: "reservas",
    label: "Reservas netas y supernetas",
    desc: "Por mes con la planilla del BCRA y estimadas por día",
    keywords: "rin liquidas swap china encajes bopreal repo fmi",
  },
  { id: "macro-netas-cuenta", topic: "reservas", label: "De las brutas a las supernetas", desc: "Qué se resta, renglón por renglón", keywords: "netas pasivos bcra fmi" },
  {
    id: "macro-reservas-meta",
    topic: "reservas",
    label: "Meta de reservas del FMI",
    desc: "Lo último que midió el FMI, estimación al día y próximas metas",
    keywords: "acuerdo programa rin netas acumulacion desembolso objetivo",
  },
  { id: "macro-reservas-fechas", topic: "reservas", label: "Cada meta de reservas del FMI", desc: "Meta, resultado y diferencia en cada fecha", keywords: "acuerdo programa revision cumplimiento waiver" },
  { id: "macro-puente", topic: "reservas", label: "Puente de reservas", desc: "De lo que compró el BCRA a lo que subieron las reservas", keywords: "bcra organismos fmi encajes" },
  { id: "macro-compras", topic: "reservas", label: "Compras de dólares del BCRA", desc: "Por día y por mes", keywords: "mulc intervencion" },
  { id: "macro-vencimientos", topic: "reservas", label: "Vencimientos en dólares y dólares del Tesoro", desc: "Pagos de 12 meses y cuánto cubre el Tesoro", keywords: "deuda globales bonares bopreal cobertura" },
  {
    id: "macro-dolares-anios",
    topic: "reservas",
    label: "Pagos en dólares por año",
    desc: "Capital e intereses hasta 2046, por ley y BOPREAL",
    keywords: "vencimientos deuda perfil bonares globales ley nueva york argentina renta amortizacion",
  },
  { id: "macro-retencion", topic: "reservas", label: "Cuánto queda de lo que compra el BCRA", desc: "Aumento de las reservas sobre las compras", keywords: "retencion acumulacion" },
  { id: "macro-pesos", topic: "liquidez", label: "Pesos y tasas cortas", desc: "REPO, BAIBAR, TAMAR y caución", keywords: "liquidez base monetaria" },
  { id: "macro-dolares", topic: "liquidez", label: "Dólares en los bancos y en el Tesoro", desc: "Depósitos, préstamos y encajes", keywords: "encajes" },
  { id: "macro-tasa-real", topic: "liquidez", label: "Incentivo de tasa real", desc: "Caución, plazo fijo y TAMAR contra la inflación y el dólar", keywords: "ex ante ex post carry rem tem" },
  { id: "macro-composicion", topic: "liquidez", label: "Índice de composición monetaria", desc: "Pesos para gastar sobre el M3 privado", keywords: "m2 m3 transaccional agregados plazo fijo circulante" },
  { id: "macro-factores", topic: "liquidez", label: "Pesos que emite el BCRA al comprar dólares", desc: "Cuántos quedan en la base y qué absorbe el resto", keywords: "esterilizacion factores base monetaria emision" },
  { id: "macro-liquidez-ampliada", topic: "liquidez", label: "Liquidez ampliada de los bancos", desc: "Cuentas corrientes y REPO sobre depósitos", keywords: "encajes pases" },
  { id: "macro-ipc", topic: "inflacion", label: "Inflación mensual y REM", desc: "General, núcleo y lo que espera la encuesta", keywords: "ipc indec nucleo regulados estacionales" },
  { id: "macro-rubros", topic: "inflacion", label: "Inflación por rubro", desc: "Alimentos, vivienda, transporte y los demás", keywords: "ipc divisiones servicios bienes" },
  { id: "macro-momentum", topic: "inflacion", label: "Momentum inflacionario", desc: "Ritmo de 3 meses contra 12", keywords: "aceleracion anualizada nucleo tendencia" },
  { id: "macro-momentum-rubros", topic: "inflacion", label: "Momentum por rubro", desc: "Qué rubros se aceleran", keywords: "difusion ipc divisiones" },
  { id: "macro-recortada", topic: "inflacion", label: "Inflación recortada y mediana", desc: "Sin los precios que más subieron y más bajaron", keywords: "tendencia subyacente media" },
  { id: "macro-difusion", topic: "inflacion", label: "Difusión de las subas", desc: "Qué parte de los precios sube más de 2%", keywords: "ipc aperturas" },
  { id: "macro-comercio", topic: "actividad", label: "Balanza comercial", desc: "Exportaciones, importaciones y saldo", keywords: "ica comercio exterior superavit" },
  { id: "macro-terminos", topic: "actividad", label: "Términos de intercambio", desc: "Precio de exportación sobre precio de importación", keywords: "precios expo impo" },
  { id: "macro-materias-primas", topic: "riesgo", label: "Precios de las materias primas", desc: "Agro, metales e hidrocarburos por día", keywords: "ipmp commodities soja petroleo" },
  { id: "macro-actividad", topic: "actividad", label: "Actividad económica", desc: "EMAE sin estacionalidad", keywords: "emae pbi crecimiento" },
  { id: "macro-rubros-actividad", topic: "actividad", label: "Actividad por rubro", desc: "Qué rubros crecen y cuáles caen", keywords: "sectores emae industria construccion comercio" },
  { id: "macro-difusion-actividad", topic: "actividad", label: "Difusión de la actividad", desc: "Qué parte de los rubros crece", keywords: "sectorial emae amplitud" },
  { id: "macro-riesgo", topic: "riesgo", label: "Riesgo país", desc: "Últimos 12 meses y estimación en vivo", keywords: "embi" },
  { id: "macro-riesgo-partes", topic: "riesgo", label: "Riesgo país: parte global y parte propia", desc: "Cuánto del cambio acompaña a los emergentes", keywords: "embi spread high yield emergentes beta" },
  { id: "macro-treasury", topic: "riesgo", label: "Tasas del Tesoro de EE.UU.", desc: "A 2 y a 10 años, y la diferencia entre las dos", keywords: "treasury treasuries ust bono americano curva pendiente fed" },
  { id: "macro-real", topic: "riesgo", label: "Real brasileño", desc: "Reales por dólar y pesos por real", keywords: "brl brasil moneda cambio" },
  { id: "macro-series", topic: "series", label: "Series macro y fuentes", desc: "Último dato, demora y CSV de cada serie", keywords: "descargar bajar excel" },
];

const SERIES_ROW = "macro-serie-";
export const seriesRowId = (seriesId: string) => `${SERIES_ROW}${seriesId}`;

/** En qué tema está una tarjeta o una serie. null para el monitoreo general y la pantalla de mesa. */
export const topicOf = (cardId: string): MacroTopicId | null =>
  cardId.startsWith(SERIES_ROW) ? "series" : (MACRO_SECTIONS.find((s) => s.id === cardId)?.topic ?? null);
