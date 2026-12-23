import type { MacroSeriesId } from "@/data/macro/catalog";

/** Fecha del dato (YYYY-MM-DD) y valor, con signo. En las mensuales la fecha es el último día del mes. */
export type MacroPoint = [date: string, value: number];

export type MacroSourceId = "bcra" | "argentinadatos";

export type MacroUnit =
  | "USD_M"
  | "ARS_M"
  | "ARS_PER_USD"
  | "TNA_PCT"
  | "PCT"
  | "BPS";

export type MacroGroup = "Dólar" | "Reservas" | "Pesos" | "Tasas" | "Bancos" | "Riesgo" | "Precios";

export interface MacroSeriesDef {
  id: string;
  source: MacroSourceId;
  /** Número de variable en la API del BCRA, o el índice en ArgentinaDatos. */
  sourceKey: string;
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
  /** Última vez que la fuente confirmó estos puntos. */
  checkedAt: string | null;
  /** Por qué no es vivo. */
  error: string | null;
  /** Cuándo vio TURBONOS por primera vez el último dato. null si ya estaba al empezar a guardar. */
  latestSeenAt: string | null;
  corrections: MacroCorrection[];
}

export interface MacroBoardResponse {
  updatedAt: string;
  /** false si alguna serie salió del guardado o quedó sin datos. */
  complete: boolean;
  series: Record<MacroSeriesId, MacroSeriesPayload>;
}
