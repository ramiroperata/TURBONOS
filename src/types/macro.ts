import type { MacroSeriesId } from "@/data/macro/catalog";
import type { BondType } from "@/types/turbonos";

/** Fecha del dato (YYYY-MM-DD) y valor, con signo. En las mensuales la fecha es el último día del mes. */
export type MacroPoint = [date: string, value: number];

/** Archivos con varias series adentro. Se bajan enteros, y sólo si cambiaron. */
export type MacroFileId =
  | "indec-ipc"
  | "indec-aperturas"
  | "indec-emae"
  | "indec-emae-sectores"
  | "indec-ica"
  | "indec-precios-comercio"
  | "bcra-rem"
  | "bcra-planilla"
  | "bcra-itcrm"
  | "bcra-ipmp"
  | "bcra-cambios"
  | "us-treasury"
  | "hacienda-imig";

/** bcra: estadísticas monetarias. bcra-cambio: cotizaciones de monedas. */
export type MacroSourceId = "bcra" | "bcra-cambio" | "argentinadatos" | MacroFileId;

export type MacroUnit =
  | "USD_M"
  | "ARS_M"
  | "ARS_PER_USD"
  | "CNY_PER_USD"
  | "BRL_PER_USD"
  | "TNA_PCT"
  | "PCT"
  | "BPS"
  | "INDEX";

export type MacroGroup =
  | "Dólar"
  | "Reservas"
  | "Pesos"
  | "Tasas"
  | "Bancos"
  | "Riesgo"
  | "Inflación"
  | "Comercio"
  | "Actividad"
  | "Fiscal"
  | "Contexto global"
  | "REM";

/** Publicaciones con fecha anunciada. */
export type ReleaseId =
  | "ipc"
  | "ica"
  | "emae"
  | "pbi"
  | "desempleo"
  | "salarios"
  | "mayoristas"
  | "industria"
  | "construccion"
  | "balanza-pagos"
  | "pobreza"
  | "rem"
  | "cambios"
  | "planilla-reservas"
  | "fiscal";

export interface MacroSeriesDef {
  id: string;
  source: MacroSourceId;
  /** Número de variable en la API del BCRA, moneda, índice en ArgentinaDatos o serie adentro del archivo. */
  sourceKey: string;
  /** Otra fuente del mismo dato: completa lo que la principal no trae y la reemplaza si se cae. */
  backup?: { source: "bcra"; sourceKey: string };
  label: string;
  group: MacroGroup;
  unit: MacroUnit;
  frequency: "D" | "M";
  /**
   * Cuánto tarda normalmente en publicarse: días hábiles en las diarias, días corridos desde
   * el fin de mes en las mensuales. Sirve para marcar demora.
   */
  normalLag: number;
  /** Puede valer cero o menos (compras, REPO). En las demás un cero es un error de carga. */
  allowsNonPositive: boolean;
  /** Se publica por adelantado: la serie llega más allá de hoy (bandas). */
  publishedAhead: boolean;
  /**
   * Es un pronóstico que llega esta cantidad de meses más allá del último mes relevado. Que cambie
   * no es una corrección: es una encuesta nueva.
   */
  forecastMonths?: number;
  /** Publicación que la actualiza: con la fecha anunciada, la demora se mide contra ella. */
  release?: ReleaseId;
  /** Meses de historia en el tablero, si no alcanzan los de su frecuencia. */
  boardMonths?: number;
  /** Viaja con su historia al tablero. Las demás muestran el último dato y se bajan aparte. */
  onBoard: boolean;
  /** Qué mide, en una oración. */
  definition: string;
}

/** El BCRA cambió un dato que ya había publicado. */
export interface MacroCorrection {
  date: string;
  from: number;
  to: number;
  /** Cuándo vio TURBONOS el valor nuevo. */
  seenAt: string;
}

export interface MacroSeriesPayload {
  /** Ascendente por fecha. Vacío si nunca se pudo leer. */
  points: MacroPoint[];
  /** vivo: lo confirmó la fuente en la última consulta. guardado: último dato bueno. */
  origin: "vivo" | "guardado" | "sin datos";
  /** Última vez que la fuente confirmó estos puntos. null si nunca, aunque haya datos cargados en el repositorio. */
  checkedAt: string | null;
  /** Por qué no es vivo. */
  error: string | null;
  /** Cuándo vio TURBONOS por primera vez el último dato. null si ya estaba al empezar a guardar. */
  latestSeenAt: string | null;
  corrections: MacroCorrection[];
}

/** Una publicación anunciada. */
export interface ReleaseEvent {
  release: ReleaseId;
  /** YYYY-MM-DD */
  date: string;
  /** Hora de Buenos Aires, "16:00". null si la fuente no la dice. */
  time: string | null;
  /** Mes del dato, o último mes del trimestre o semestre. YYYY-MM */
  period: string;
}

/** Un instrumento que ofrece el Tesoro en un llamado. */
export interface AuctionInstrument {
  /** null si es nuevo: el llamado no le pone nombre hasta que se adjudica. */
  ticker: string | null;
  family: BondType;
  maturity: string;
}

/** Una licitación del Tesoro con fecha oficial. */
export interface TreasuryAuction {
  date: string;
  /** Hora en que cierran las ofertas, "15:00". null hasta el llamado. */
  closes: string | null;
  settlement: string;
  /** Lo que ofrece. Vacío hasta el llamado. */
  instruments: AuctionInstrument[];
  /** El llamado o, antes, el cronograma del año. */
  url: string;
}

export interface MacroCalendar {
  events: ReleaseEvent[];
  auctions: {
    /** De hoy en adelante. */
    events: TreasuryAuction[];
    /** Hasta cuándo llega el cronograma oficial. Después, solo se conocen las que ya se llamaron. */
    until: string;
    /** false si no se pudo consultar si hay un llamado nuevo. */
    live: boolean;
  };
  /** Hasta qué fecha tiene fechas cada organismo. */
  coverage: { indec: string | null; bcra: string | null; hacienda: string | null };
  /** false si se usan las fechas guardadas en el repositorio porque la página no respondió. */
  live: boolean;
  /** Lo mismo, por organismo. */
  liveOrgs?: { indec: boolean; bcra: boolean; hacienda: boolean };
  /** Cuándo se cargaron las fechas guardadas. */
  savedOn: string;
}

export interface MacroBoardResponse {
  updatedAt: string;
  /** Cada cuántos segundos conviene volver a preguntar: menos cuando está por salir un dato. */
  refreshSec: number;
  calendar: MacroCalendar;
  /** false si alguna serie salió del guardado o quedó sin datos. */
  complete: boolean;
  series: Record<MacroSeriesId, MacroSeriesPayload>;
}
