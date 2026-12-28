import type { EquityModel } from "@/types/equityData";

/** Una empresa de EE.UU. con CEDEAR y balances cargados. Presenta 10-Q y 10-K, en dólares y con normas de EE.UU. */
export interface UsCompany {
  /** Especie en pesos en BYMA. */
  cedear: string;
  /** Símbolo en EE.UU. */
  symbol: string;
  name: string;
  /** Identificador en la SEC. */
  cik: number;
  model: EquityModel;
  /** Otro número de la SEC con parte de sus presentaciones: cambió de sociedad, o presenta junto con una controlada. */
  otherCik?: number;
  /** Primer cierre que se lee: antes presentaba por una sociedad que después se fusionó. */
  fromISO?: string;
  /** Primer cierre que entra en las bandas de valuación. Antes, el balance incluye un negocio que después separó. */
  historyFromISO?: string;
  /**
   * Etiqueta con todas las acciones al cierre. Va en vez de la tapa cuando esa cuenta solo las comunes y hay preferidas
   * que valen lo mismo que una común.
   */
  sharesConcept?: string;
  /** Lo que hay que saber para leer sus números. */
  note?: string;
}

const NO_OPERATING_INCOME = "No publica resultado operativo: el EBITDA sale del resultado antes de impuestos, más intereses, depreciación y amortización, y arrastra otros ingresos y gastos.";

/** Las que más se operan en Buenos Aires y tienen los datos completos. Qué etiqueta usa cada una está en `us_concepts.ts`. */
export const US_COMPANIES: readonly UsCompany[] = [
  { cedear: "AAPL", symbol: "AAPL", name: "Apple", cik: 320193, model: "no_financiera" },
  { cedear: "ADBE", symbol: "ADBE", name: "Adobe", cik: 796343, model: "no_financiera" },
  { cedear: "ALAB", symbol: "ALAB", name: "Astera Labs", cik: 1736297, model: "no_financiera" },
  { cedear: "AMAT", symbol: "AMAT", name: "Applied Materials", cik: 6951, model: "no_financiera" },
  { cedear: "AMD", symbol: "AMD", name: "AMD", cik: 2488, model: "no_financiera" },
  { cedear: "AMZN", symbol: "AMZN", name: "Amazon", cik: 1018724, model: "no_financiera" },
  { cedear: "ANET", symbol: "ANET", name: "Arista Networks", cik: 1596532, model: "no_financiera" },
  { cedear: "ANF", symbol: "ANF", name: "Abercrombie & Fitch", cik: 1018840, model: "no_financiera" },
  { cedear: "ASTS", symbol: "ASTS", name: "AST SpaceMobile", cik: 1780312, model: "no_financiera", note: "Las acciones, el patrimonio y el resultado son los de la clase A, que es la que cotiza. Otros socios tienen el 23% de la operación con acciones clase B y C, y entran al valor empresa a valor de libros." },
  { cedear: "AVGO", symbol: "AVGO", name: "Broadcom", cik: 1730168, model: "no_financiera" },
  { cedear: "AXP", symbol: "AXP", name: "American Express", cik: 4962, model: "banco" },
  { cedear: "BA", symbol: "BA", name: "Boeing", cik: 12927, model: "no_financiera", note: "El resultado operativo de los últimos 12 meses incluye unos US$9.600 millones por la venta de su negocio de aviación digital a fines de 2025: el EBITDA y el P/E no son los de un año normal. El patrimonio de los accionistas descuenta US$5.750 millones de preferidas convertibles, a lo que cobran si se liquida la empresa." },
  { cedear: "BA.C", symbol: "BAC", name: "Bank of America", cik: 70858, model: "banco" },
  { cedear: "BRKB", symbol: "BRK.B", name: "Berkshire Hathaway", cik: 1067983, model: "aseguradora", note: "El resultado incluye cuánto cambió el precio de las acciones que tiene en cartera, que mueve mucho el P/E de un trimestre a otro." },
  { cedear: "CAT", symbol: "CAT", name: "Caterpillar", cik: 18230, model: "no_financiera", note: "No se calculan la deuda neta ni el valor empresa: en los balances trimestrales, la deuda está abierta entre la fábrica y la financiera, sin el total." },
  { cedear: "CEG", symbol: "CEG", name: "Constellation Energy", cik: 1868275, model: "no_financiera", otherCik: 1168165, note: "El EBITDA suma solo la depreciación del estado de resultados: el combustible nuclear, que otras fuentes agregan, es un costo de generar." },
  { cedear: "COIN", symbol: "COIN", name: "Coinbase", cik: 1679788, model: "no_financiera", note: "Los activos cripto propios no se cuentan como caja: no bajan la deuda neta." },
  { cedear: "CRM", symbol: "CRM", name: "Salesforce", cik: 1108524, model: "no_financiera" },
  { cedear: "CRWD", symbol: "CRWD", name: "CrowdStrike", cik: 1535527, model: "no_financiera", note: "No se calcula el EBITDA: hasta 2026 no publicó el total de depreciación y amortización." },
  { cedear: "CRWV", symbol: "CRWV", name: "CoreWeave", cik: 1769628, model: "no_financiera", note: "La deuda es la de la nota del balance, a valor nominal: es cerca de 1% más que en el balance." },
  { cedear: "CSCO", symbol: "CSCO", name: "Cisco", cik: 858877, model: "no_financiera", note: "No se calcula el EBITDA: publica la depreciación y amortización con una etiqueta propia, que no viene en los datos de la SEC." },
  { cedear: "CVX", symbol: "CVX", name: "Chevron", cik: 93410, model: "no_financiera", note: `${NO_OPERATING_INCOME} La caja incluye la restringida, que es como la publica.` },
  { cedear: "DELL", symbol: "DELL", name: "Dell", cik: 1571996, model: "no_financiera", note: "La deuda incluye la que financia las compras de sus clientes." },
  { cedear: "DISN", symbol: "DIS", name: "Disney", cik: 1744489, model: "no_financiera", note: "Su resultado operativo es ventas menos costos y gastos: el que publica es la suma de sus negocios, sin los gastos centrales." },
  { cedear: "EBAY", symbol: "EBAY", name: "eBay", cik: 1065088, model: "no_financiera" },
  { cedear: "FSLR", symbol: "FSLR", name: "First Solar", cik: 1274494, model: "no_financiera" },
  { cedear: "GE", symbol: "GE", name: "GE Aerospace", cik: 40545, model: "no_financiera", historyFromISO: "2024-06-30", note: "No se calcula el EBITDA: no publica resultado operativo ni, en los trimestres, los intereses. La historia de los múltiplos empieza después de separar GE Vernova, en abril de 2024." },
  { cedear: "GEV", symbol: "GEV", name: "GE Vernova", cik: 1996810, model: "no_financiera", note: "La caja incluye la restringida, que es como la publica." },
  { cedear: "GOOGL", symbol: "GOOGL", name: "Alphabet", cik: 1652044, model: "no_financiera", note: "Su balance anual no abre la amortización de intangibles: al EBITDA le puede faltar esa parte, que es chica." },
  { cedear: "GS", symbol: "GS", name: "Goldman Sachs", cik: 886982, model: "banco" },
  { cedear: "HIMS", symbol: "HIMS", name: "Hims & Hers", cik: 1773751, model: "no_financiera" },
  { cedear: "HUT", symbol: "HUT", name: "Hut 8", cik: 1964789, model: "no_financiera", fromISO: "2023-12-31", note: "La deuda es la de la nota del balance, a valor nominal, y suma la de los centros de datos en construcción. La caja no incluye la restringida para pagar esa obra." },
  { cedear: "IBM", symbol: "IBM", name: "IBM", cik: 51143, model: "no_financiera", note: NO_OPERATING_INCOME },
  { cedear: "INTC", symbol: "INTC", name: "Intel", cik: 50863, model: "no_financiera" },
  { cedear: "IREN", symbol: "IREN", name: "IREN", cik: 1878848, model: "no_financiera" },
  { cedear: "JNJ", symbol: "JNJ", name: "Johnson & Johnson", cik: 200406, model: "no_financiera", note: NO_OPERATING_INCOME },
  { cedear: "JPM", symbol: "JPM", name: "JPMorgan Chase", cik: 19617, model: "banco" },
  { cedear: "KEEL", symbol: "KEEL", name: "Keel Infrastructure", cik: 1812477, model: "no_financiera" },
  { cedear: "KO", symbol: "KO", name: "Coca-Cola", cik: 21344, model: "no_financiera" },
  { cedear: "LAC", symbol: "LAC", name: "Lithium Americas", cik: 1966983, model: "no_financiera", note: "Todavía no produce: no tiene ventas ni EBITDA. No se calcula la deuda neta: el balance suma a los préstamos conceptos que no se pueden separar." },
  { cedear: "LLY", symbol: "LLY", name: "Eli Lilly", cik: 59478, model: "no_financiera", note: "No publica resultado operativo ni el gasto en intereses de cada trimestre: no se arma el EBITDA." },
  { cedear: "LMT", symbol: "LMT", name: "Lockheed Martin", cik: 936468, model: "no_financiera" },
  { cedear: "LRCX", symbol: "LRCX", name: "Lam Research", cik: 707549, model: "no_financiera" },
  { cedear: "MA", symbol: "MA", name: "Mastercard", cik: 1141391, model: "no_financiera" },
  { cedear: "MCD", symbol: "MCD", name: "McDonald's", cik: 63908, model: "no_financiera" },
  { cedear: "MELI", symbol: "MELI", name: "Mercado Libre", cik: 1099590, model: "mercado", note: "Su caja incluye la plata de los usuarios de Mercado Pago: no se calcula el valor empresa." },
  { cedear: "META", symbol: "META", name: "Meta", cik: 1326801, model: "no_financiera" },
  { cedear: "MO", symbol: "MO", name: "Altria", cik: 764180, model: "no_financiera" },
  { cedear: "MP", symbol: "MP", name: "MP Materials", cik: 1801368, model: "no_financiera" },
  { cedear: "MRNA", symbol: "MRNA", name: "Moderna", cik: 1682852, model: "no_financiera" },
  { cedear: "MRVL", symbol: "MRVL", name: "Marvell", cik: 1835632, model: "no_financiera" },
  { cedear: "MSFT", symbol: "MSFT", name: "Microsoft", cik: 789019, model: "no_financiera" },
  { cedear: "MSTR", symbol: "MSTR", name: "Strategy", cik: 1050446, model: "no_financiera", note: "El resultado operativo incluye cuánto cambió el precio de sus bitcoins, que es casi todo su activo y no se cuenta como caja: no baja la deuda neta. El patrimonio los toma al precio del cierre del balance." },
  { cedear: "MU", symbol: "MU", name: "Micron", cik: 723125, model: "no_financiera" },
  { cedear: "NFLX", symbol: "NFLX", name: "Netflix", cik: 1065280, model: "no_financiera", note: "La amortización de películas y series es un gasto y no se suma al EBITDA." },
  { cedear: "NKE", symbol: "NKE", name: "Nike", cik: 320187, model: "no_financiera", note: "Su resultado operativo es ventas menos costos y gastos de venta y administración: no lo publica como renglón." },
  { cedear: "NOW", symbol: "NOW", name: "ServiceNow", cik: 1373715, model: "no_financiera" },
  { cedear: "NVDA", symbol: "NVDA", name: "Nvidia", cik: 1045810, model: "no_financiera" },
  { cedear: "O", symbol: "O", name: "Realty Income", cik: 726728, model: "no_financiera", note: `${NO_OPERATING_INCOME} Es un fondo inmobiliario (REIT): la depreciación de sus locales baja el resultado y sube el P/E, aunque no sea un gasto en efectivo. La deuda puede no incluir todo lo usado de su línea de crédito.` },
  { cedear: "ORCL", symbol: "ORCL", name: "Oracle", cik: 1341439, model: "no_financiera" },
  { cedear: "PANW", symbol: "PANW", name: "Palo Alto Networks", cik: 1327567, model: "no_financiera" },
  { cedear: "PEP", symbol: "PEP", name: "PepsiCo", cik: 77476, model: "no_financiera" },
  { cedear: "PFE", symbol: "PFE", name: "Pfizer", cik: 78003, model: "no_financiera", note: NO_OPERATING_INCOME },
  { cedear: "PG", symbol: "PG", name: "Procter & Gamble", cik: 80424, model: "no_financiera" },
  { cedear: "PLTR", symbol: "PLTR", name: "Palantir", cik: 1321655, model: "no_financiera" },
  { cedear: "PYPL", symbol: "PYPL", name: "PayPal", cik: 1633917, model: "no_financiera" },
  { cedear: "QCOM", symbol: "QCOM", name: "Qualcomm", cik: 804328, model: "no_financiera" },
  { cedear: "RBLX", symbol: "RBLX", name: "Roblox", cik: 1315098, model: "no_financiera" },
  { cedear: "RGTI", symbol: "RGTI", name: "Rigetti Computing", cik: 1838359, model: "no_financiera" },
  { cedear: "RIOT", symbol: "RIOT", name: "Riot Platforms", cik: 1167419, model: "no_financiera" },
  { cedear: "RKLB", symbol: "RKLB", name: "Rocket Lab", cik: 1819994, model: "no_financiera", sharesConcept: "CommonStockSharesIssued", note: "Las acciones incluyen las preferidas del fundador, que se convierten una a una y cobran lo mismo que una común." },
  { cedear: "SATL", symbol: "SATL", name: "Satellogic", cik: 1874315, model: "no_financiera" },
  { cedear: "SNDK", symbol: "SNDK", name: "Sandisk", cik: 2023554, model: "no_financiera" },
  { cedear: "TSLA", symbol: "TSLA", name: "Tesla", cik: 1318605, model: "no_financiera" },
  { cedear: "UBER", symbol: "UBER", name: "Uber", cik: 1543151, model: "no_financiera" },
  { cedear: "V", symbol: "V", name: "Visa", cik: 1403161, model: "no_financiera", note: "Las acciones son el total convertido a la clase A que publica la empresa: incluye las clases B y C y las preferidas." },
  { cedear: "VST", symbol: "VST", name: "Vistra", cik: 1692819, model: "no_financiera", note: "El EBITDA suma solo la depreciación del estado de resultados: el combustible nuclear, que otras fuentes agregan, es un costo de generar." },
  { cedear: "WDC", symbol: "WDC", name: "Western Digital", cik: 106040, model: "no_financiera", historyFromISO: "2025-03-28", note: "La historia de los múltiplos empieza después de separar Sandisk, en febrero de 2025. El resultado incluye la ganancia por las acciones de Sandisk que conservó." },
  { cedear: "WMT", symbol: "WMT", name: "Walmart", cik: 104169, model: "no_financiera" },
  { cedear: "XOM", symbol: "XOM", name: "ExxonMobil", cik: 2115436, model: "no_financiera", otherCik: 34088, note: NO_OPERATING_INCOME },
];
