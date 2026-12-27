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
  /** Lo que hay que saber para leer sus números. */
  note?: string;
}

const NO_OPERATING_INCOME = "No publica resultado operativo: el EBITDA sale del resultado antes de impuestos, más intereses, depreciación y amortización, y arrastra otros ingresos y gastos.";

/** Las que más se operan en Buenos Aires y tienen los datos completos. Qué etiqueta usa cada una está en `us_concepts.ts`. */
export const US_COMPANIES: readonly UsCompany[] = [
  { cedear: "AAPL", symbol: "AAPL", name: "Apple", cik: 320193, model: "no_financiera" },
  { cedear: "AMAT", symbol: "AMAT", name: "Applied Materials", cik: 6951, model: "no_financiera" },
  { cedear: "AMD", symbol: "AMD", name: "AMD", cik: 2488, model: "no_financiera" },
  { cedear: "AMZN", symbol: "AMZN", name: "Amazon", cik: 1018724, model: "no_financiera" },
  { cedear: "AVGO", symbol: "AVGO", name: "Broadcom", cik: 1730168, model: "no_financiera" },
  { cedear: "CVX", symbol: "CVX", name: "Chevron", cik: 93410, model: "no_financiera", note: `${NO_OPERATING_INCOME} La caja incluye la restringida, que es como la publica.` },
  { cedear: "DISN", symbol: "DIS", name: "Disney", cik: 1744489, model: "no_financiera", note: "Su resultado operativo es ventas menos costos y gastos: el que publica es la suma de sus negocios, sin los gastos centrales." },
  { cedear: "GOOGL", symbol: "GOOGL", name: "Alphabet", cik: 1652044, model: "no_financiera", note: "Su balance anual no abre la amortización de intangibles: al EBITDA le puede faltar esa parte, que es chica." },
  { cedear: "IBM", symbol: "IBM", name: "IBM", cik: 51143, model: "no_financiera", note: NO_OPERATING_INCOME },
  { cedear: "INTC", symbol: "INTC", name: "Intel", cik: 50863, model: "no_financiera" },
  { cedear: "JNJ", symbol: "JNJ", name: "Johnson & Johnson", cik: 200406, model: "no_financiera", note: NO_OPERATING_INCOME },
  { cedear: "JPM", symbol: "JPM", name: "JPMorgan Chase", cik: 19617, model: "banco" },
  { cedear: "KO", symbol: "KO", name: "Coca-Cola", cik: 21344, model: "no_financiera" },
  { cedear: "LLY", symbol: "LLY", name: "Eli Lilly", cik: 59478, model: "no_financiera", note: "No publica resultado operativo ni el gasto en intereses de cada trimestre: no se arma el EBITDA." },
  { cedear: "MA", symbol: "MA", name: "Mastercard", cik: 1141391, model: "no_financiera" },
  { cedear: "MCD", symbol: "MCD", name: "McDonald's", cik: 63908, model: "no_financiera" },
  { cedear: "MELI", symbol: "MELI", name: "Mercado Libre", cik: 1099590, model: "mercado", note: "Su caja incluye la plata de los usuarios de Mercado Pago: no se calcula el valor empresa." },
  { cedear: "META", symbol: "META", name: "Meta", cik: 1326801, model: "no_financiera" },
  { cedear: "MRVL", symbol: "MRVL", name: "Marvell", cik: 1835632, model: "no_financiera" },
  { cedear: "MSFT", symbol: "MSFT", name: "Microsoft", cik: 789019, model: "no_financiera" },
  { cedear: "MU", symbol: "MU", name: "Micron", cik: 723125, model: "no_financiera" },
  { cedear: "NFLX", symbol: "NFLX", name: "Netflix", cik: 1065280, model: "no_financiera", note: "La amortización de películas y series es un gasto y no se suma al EBITDA." },
  { cedear: "NVDA", symbol: "NVDA", name: "Nvidia", cik: 1045810, model: "no_financiera" },
  { cedear: "ORCL", symbol: "ORCL", name: "Oracle", cik: 1341439, model: "no_financiera" },
  { cedear: "PEP", symbol: "PEP", name: "PepsiCo", cik: 77476, model: "no_financiera" },
  { cedear: "PFE", symbol: "PFE", name: "Pfizer", cik: 78003, model: "no_financiera", note: NO_OPERATING_INCOME },
  { cedear: "PG", symbol: "PG", name: "Procter & Gamble", cik: 80424, model: "no_financiera" },
  { cedear: "TSLA", symbol: "TSLA", name: "Tesla", cik: 1318605, model: "no_financiera" },
  { cedear: "UBER", symbol: "UBER", name: "Uber", cik: 1543151, model: "no_financiera" },
  { cedear: "WMT", symbol: "WMT", name: "Walmart", cik: 104169, model: "no_financiera" },
];
