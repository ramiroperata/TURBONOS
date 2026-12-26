/** Formas de los archivos comunes de `src/data/equity/`. Los lee `src/lib/equity/catalog.ts`. */
import type { FeedKey } from "@/types/portfolio";

export interface DataSource {
  name: string;
  /** null: el documento existe y no tiene enlace público. */
  url: string | null;
  /** Fecha del documento, o en que se consultó la página. */
  asOf?: string;
}

/**
 * Qué vara corresponde: a un banco no se le mide EV/EBITDA, en una inmobiliaria el resultado incluye revalúos y la
 * caja de un mercado incluye fondos de sus participantes.
 */
export type EquityModel = "no_financiera" | "banco" | "inmobiliaria" | "mercado";

export interface AdrLink {
  /** Especie en Nueva York: YPF para YPFD. */
  symbol: string;
  /** Acciones locales que representa un ADR. */
  ratio: number;
  /** Primera rueda con ese ratio, si cambió desde 2019. null: es el de siempre en la historia que usa la app. */
  since: string | null;
  source: DataSource | null;
}

/**
 * Una acción local, por su especie en pesos. El nombre comercial y el sector están en
 * `data/portfolio/asset_info.json`; la moneda funcional y el cierre de ejercicio, en `data/credit/issuers.ts`.
 */
export interface StockListing {
  ticker: string;
  /** Razón social. */
  company: string;
  /** Once dígitos, sin guiones. null: sin verificar. */
  cuit: string | null;
  /** Identificador en la SEC, diez dígitos. null: no presenta o sin verificar. */
  cik: string | null;
  model: EquityModel;
  /** Clase que cotiza: "D" en YPFD. null si hay una sola o no está verificada. */
  listedClass: string | null;
  /** Valor nominal vigente de una acción, en pesos: capital sobre esto da la cantidad de acciones. null: sin verificar. */
  nominalValue: number | null;
  nominalValueSource: DataSource | null;
  adr: AdrLink | null;
}

/** Composición de un índice entre dos fechas. */
export interface IndexPeriod {
  /** Primera rueda con esta composición. */
  from: string;
  /** Última rueda. null: vigente. */
  to: string | null;
  members: string[];
  source: DataSource;
}

export interface EquityIndex {
  id: string;
  name: string;
  periods: IndexPeriod[];
}

/** Cuántos CEDEARs equivalen a cuántas acciones: 20 y 1 en un 20 a 1; 1 y 3 si uno entrega tres acciones. */
export interface CedearRatio {
  cedears: number;
  shares: number;
}

/**
 * Lo que hace saltar un precio sin que cambie el valor. Un cambio de ratio que compensa un split de afuera no
 * mueve el precio local: ese no va acá, va solo en `cedear_ratios.json`.
 */
export interface CorporateAction {
  key: FeedKey;
  /** Primera rueda con el precio nuevo. Puede ser futura si ya se anunció. */
  date: string;
  /** `unknown`: el precio dice que hubo uno y no se encontró cuál. */
  kind: "split" | "ratio" | "stock_dividend" | "unknown";
  /**
   * Por cuánto se multiplican los precios anteriores: 0,1 en un split 10 a 1. La cantidad de acciones va al
   * revés, dividida por esto. null: no se sabe, y la historia arranca en `date`.
   */
  factor: number | null;
  /** Solo en un cambio de ratio de CEDEAR. */
  ratio?: { before: CedearRatio; after: CedearRatio };
  announcedISO?: string;
  /** null: se dedujo del precio y todavía no tiene documento. */
  source: DataSource | null;
  note?: string;
}

/** Columnas de cada fila de una muestra guardada. */
export type EquitySampleColumn = "last" | "volume" | "operations" | "bid" | "bidSize" | "ask" | "askSize";

/** Una lista entera (acciones o CEDEARs, con sus especies D y C) tal como estaba en un momento. */
export interface EquitySample {
  /** Rueda a la que corresponde. */
  date: string;
  at: string;
  /** Con la rueda abierta las puntas eran operables; después del cierre quedan sueltas. */
  session: "OPEN" | "CLOSED";
  /** Cuántas especies aportó cada fuente. */
  sources: Record<string, number>;
  columns: EquitySampleColumn[];
  /** Por símbolo de BYMA. Lo que falta al final de la fila no lo informó la fuente. */
  rows: Record<string, Array<number | null>>;
}

export interface EquityBook {
  at: string;
  bid: number | null;
  bidSize: number | null;
  ask: number | null;
  askSize: number | null;
}

/** Lo que quedó guardado de una especie en una rueda. */
export interface EquityDayQuote {
  symbol: string;
  /** Último operado en esa rueda. null: no operó, o no hay cómo saber que ese precio sea de ese día. */
  close: number | null;
  /** Nominales. 0: no operó. null: ninguna muestra trajo el volumen. */
  volume: number | null;
  operations: number | null;
  /** Puntas con la rueda abierta, de la más temprana a la más tarde. */
  books: EquityBook[];
}

export interface EquityPaperDay {
  ars: EquityDayQuote;
  mep: EquityDayQuote | null;
  ccl: EquityDayQuote | null;
}

export interface EquityDay {
  date: string;
  /** Hay una muestra posterior al cierre. Si no, el cierre y el volumen son parciales. */
  isFinal: boolean;
  papers: Record<string, EquityPaperDay>;
}
