import type { ImpliedFxRead } from "@/engine/equity/impliedFx";
import type { SpeciesQuote } from "@/engine/equity/cedearSpecies";
import type { FeedKey, PortfolioHistoryResponse } from "./portfolio";

/** Las dos listas de la vista Acciones. Cada una comparte la tabla, la ficha y las cuentas. */
export type EquityList = "stocks" | "cedears";

/** `history`: no contestó ninguna fuente en vivo y el precio es el último cierre guardado. */
export type EquitySource = "iol" | "data912" | "bymadata" | "history";

/** Cotización de la especie en pesos. */
export interface EquityQuote {
  symbol: string;
  last: number | null;
  bid: number | null;
  ask: number | null;
  bidSize: number | null;
  askSize: number | null;
  /** Variación de la rueda en pesos, en %, contra el cierre oficial anterior. null: no operó. */
  pctChange: number | null;
  /** Nominales operados en la rueda. null: la fuente ya los borró, como hace con el mercado cerrado. 0: no operó. */
  volume: number | null;
  /** Operaciones. Con `volume` en null son las de la última rueda que operó, que puede no ser la última. */
  operations: number | null;
  source: EquitySource;
}

/** Un ADR, o la acción de un CEDEAR, en Nueva York y en dólares. */
export interface NewYorkQuote {
  symbol: string;
  last: number | null;
  pctChange: number | null;
}

/** `GET /api/equity/panel?list=stocks|cedears`. Precios en vivo. */
export interface EquityPanelResponse {
  list: EquityList;
  /** Cuándo contestaron las fuentes. En `isStored`, de cuándo son los precios. */
  updatedAt: string;
  /** Por especie en pesos, sin las especies D y C. */
  quotes: Record<string, EquityQuote>;
  /** Por símbolo en Nueva York: el ADR de una acción (YPF, no YPFD) o la acción de un CEDEAR (TS, no TEN). */
  newYork: Record<string, NewYorkQuote>;
  /** Especies D y C de los CEDEARs que operan en dólares, por especie en pesos. Los que casi no operan no están. */
  dollarSpecies: Record<string, { mep: SpeciesQuote | null; ccl: SpeciesQuote | null }>;
  sources: EquitySource[];
  /** Qué fuente falla, para avisarlo en la pantalla. */
  issue: string | null;
  /** Nada contestó en vivo: son los últimos precios guardados. */
  isStored: boolean;
}

/** Lo que un papel opera en una rueda normal. */
export interface NormalTurnover {
  /** Mediana de lo operado en pesos por rueda, contando en cero las que no operó. */
  medianArs: number;
  /** Ruedas que entran en la mediana. */
  sessions: number;
  /** En cuántas de esas ruedas operó. */
  traded: number;
}

/**
 * `GET /api/equity/history?list=stocks`, `?list=cedears&part=0` o `?key=stocks:GGAL`. Es la misma historia
 * de Cartera, con la liquidez. Las listas traen algo más de un año; un papel solo, desde 2019.
 */
export interface EquityHistoryResponse extends PortfolioHistoryResponse {
  /** La rueda en curso o la última: la historia puede terminar en la anterior. */
  today: { date: string; cer: number | null; official: number | null };
  normal: Record<string, NormalTurnover>;
  /** Operado en cada rueda, en pesos, alineado con `dates`. null: no operó. Solo con `key`. */
  turnover: Record<string, Array<number | null>>;
  /** En cuántas partes viene la lista. */
  parts: number;
  /** Alguna fuente no contestó: conviene volver a pedir pronto. */
  isPartial: boolean;
}

/** `GET /api/equity/reference?keys=stocks:GGAL,stocks:YPFD`: un papel o una canasta de partes iguales, en pesos. */
export interface EquityReferenceResponse {
  keys: FeedKey[];
  updatedAt: string;
  dates: string[];
  /** Precio del papel, o índice de la canasta, sin dividendos. */
  price: Array<number | null>;
  /** Con los dividendos reinvertidos. null: faltan los de alguno. */
  total: Array<number | null> | null;
  /** Fechas de los pagos que no se pudieron sumar. */
  leftOut: string[];
  isPartial: boolean;
}

export type EquityPeriod = "DAY" | "W1" | "M1" | "YTD" | "Y1";

export interface PeriodReturn {
  /** En %, en la moneda elegida. */
  pct: number | null;
  /** Cierre contra el que se mide. */
  baseDate: string | null;
  /** Por qué no hay número. */
  missing: "noHistory" | "late" | "gaps" | "notTraded" | "noFx" | null;
}

export type EquityReturns = Record<EquityPeriod, PeriodReturn>;

/** Un renglón de la tabla. Todo lo que no se sabe va en null: la pantalla dice "sin dato". */
export interface EquityRow {
  key: FeedKey;
  list: EquityList;
  symbol: string;
  name: string;
  sector: string | null;
  /** Está en el índice MSCI Merval vigente. En CEDEARs, false. */
  isLeader: boolean;
  isEtf: boolean;
  last: number | null;
  /** Rueda del precio. null: la fuente no la informa. */
  priceDate: string | null;
  source: EquitySource;
  bid: number | null;
  ask: number | null;
  /** Diferencia entre puntas sobre el punto medio, en %. null con la rueda cerrada o sin las dos puntas. */
  spreadPct: number | null;
  returns: EquityReturns;
  /** Operado en la rueda de `sessionISO`. 0: no operó. */
  turnoverArs: number | null;
  /** Al CCL. */
  turnoverUsd: number | null;
  normalUsd: number | null;
  /** Operado sobre lo normal a esta altura de la rueda. 1 es lo de siempre. */
  volumeRatio: number | null;
  operations: number | null;
  /** Opera poco: el precio puede ser viejo y salir cuesta. */
  isThin: boolean;
  /** Solo acciones con ADR y CEDEARs de algo que cotiza en Nueva York. */
  implied: ImpliedFxRead | null;
}

/** `fact`: hecho relevante. `dividend`: aviso de pago. `meeting`: convocatoria a asamblea. */
export type CompanyEventKind = "fact" | "dividend" | "meeting";

/** Algo que la empresa presentó en la CNV. */
export interface CompanyEvent {
  /** Número de documento de la CNV. */
  id: string;
  kind: CompanyEventKind;
  /** Día en que se presentó. */
  date: string;
  /** HH:MM. */
  time: string | null;
  /** En un hecho relevante, el título oficial tal como lo cargó la empresa. null: lo presentó sin título. */
  title: string | null;
  /** Clasificación de la CNV. */
  category: string | null;
  url: string;
}

/** `GET /api/equity/events?symbol=GGAL`. */
export interface CompanyEventsResponse {
  symbol: string;
  /** Se buscó desde este día. */
  sinceISO: string;
  readAt: string;
  /** La CNV no contestó y va la última lectura buena. */
  isStored: boolean;
  /** Página de la empresa en la CNV. */
  url: string;
  /** De la más nueva a la más vieja. */
  events: CompanyEvent[];
}
