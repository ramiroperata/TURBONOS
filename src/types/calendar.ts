/** Calendario financiero: qué pasa, cuándo y qué cambia para operar. */

export type CalendarCategory =
  | "MERCADO"
  | "TESORO"
  | "MACRO"
  | "PAGOS"
  | "DERIVADOS"
  | "REGULACION"
  | "INTERNACIONAL"
  | "CORPORATIVO";

/**
 * Qué tan firme es la fecha.
 * - CONFIRMADO: la publicó el organismo que la define.
 * - TENTATIVO: el organismo la da como provisoria, o solo la conocemos por la prensa.
 * - ESTIMADO: sale de aplicar una regla publicada; nadie anunció el día.
 * - CANCELADO: la fuente la sacó.
 */
export type Confirmation = "CONFIRMADO" | "TENTATIVO" | "ESTIMADO" | "CANCELADO";

export type ImpactLevel = "BAJO" | "MEDIO" | "ALTO" | "CRITICO";

/** Puntos de 0 a 3. La relevancia no es un pronóstico: ordena qué mirar primero. */
export interface ImpactScores {
  /** Cambia si se puede operar, liquidar o cobrar. */
  operativa: number;
  macro: number;
  liquidez: number;
  volatilidad: number;
  /** Obliga a decidir algo sobre las posiciones. */
  posiciones: number;
}

export interface ImpactAssessment {
  level: ImpactLevel;
  /** Suma de los seis criterios, de 0 a 18. */
  total: number;
  scores: ImpactScores & { alcance: number };
}

export type InstrumentTag =
  | "Tasa fija"
  | "CER"
  | "TAMAR"
  | "Duales"
  | "Dólar linked"
  | "Soberanos en dólares"
  | "BOPREAL"
  | "ONs"
  | "Acciones"
  | "CEDEARs"
  | "Cauciones"
  | "Opciones"
  | "Futuros de dólar"
  | "Futuros de índice"
  | "Futuros de tasa y bonos"
  | "Agro";

export type MarketTag = "BYMA" | "A3" | "Bancos" | "Caja de Valores" | "Cable" | "Mercado primario" | "EE.UU.";

/** Un cambio de fecha o de hora, o una baja. */
export interface CalendarChange {
  kind: "FECHA" | "HORA" | "BAJA" | "ALTA";
  from: string | null;
  to: string | null;
  /** Cuándo lo vio la app o, si se cargó a mano, cuándo lo anunció el organismo. ISO. */
  seenAt: string;
  sourceUrl?: string;
}

export interface CalendarSource {
  name: string;
  url: string | null;
}

export interface CalendarEvent {
  /** Estable: no depende de la fecha, así un cambio de día se reconoce como el mismo acontecimiento. */
  id: string;
  title: string;
  description: string;
  category: CalendarCategory;
  subcategory: string;
  org: string;
  /** YYYY-MM-DD, en Buenos Aires. */
  date: string;
  /** Último día, si dura más de uno. */
  endDate?: string;
  /** Hora de Buenos Aires, "16:00". null si la fuente no la dice. */
  time: string | null;
  /** La hora como la publica la fuente, si es de otro huso: "8:30 ET". */
  sourceTime?: string;
  instruments: InstrumentTag[];
  /** Especies puntuales, para buscar por ticker. */
  tickers?: string[];
  markets: MarketTag[];
  /** Qué cambia para operar, liquidar o cobrar. null si no cambia nada. */
  operational: string | null;
  /** Por qué puede mover precios. Es un canal posible, no un pronóstico. */
  relevance: string | null;
  impact: ImpactAssessment;
  confirmation: Confirmation;
  /** Por qué no está confirmada, o qué falta saber. */
  confirmationNote?: string;
  /** Datos sueltos de la ficha: montos, liquidación, fecha de registro. */
  facts?: Array<{ label: string; value: string }>;
  source: CalendarSource;
  /** Cuándo se leyó la fuente. ISO con hora si fue en vivo; solo fecha si se cargó a mano. */
  checkedAt: string;
  history: CalendarChange[];
}

/** De dónde salió cada parte y si hoy se pudo leer. */
export interface SourceStatus {
  id: string;
  name: string;
  url: string;
  /** automatica: la app la lee sola. manual: alguien la carga y la revisa. regla: se calcula. */
  mode: "automatica" | "manual" | "regla";
  /** null si no hay nada que consultar. */
  ok: boolean | null;
  checkedAt: string;
  /** Hasta qué fecha tiene datos. null si no aplica. */
  until: string | null;
  note: string;
}

/** Feriado que informa argentina.gob.ar. */
export interface OfficialHoliday {
  date: string;
  type: "inamovible" | "trasladable" | "turistico" | "no_laborable" | "especial";
  name: string;
}

export interface CalendarResponse {
  updatedAt: string;
  todayISO: string;
  events: CalendarEvent[];
  holidays: { years: number[]; days: OfficialHoliday[] };
  sources: SourceStatus[];
  /** false si no se pudo leer o guardar la versión anterior: ahí no se detectan cambios. */
  tracking: boolean;
}

// ---------------------------------------------------------------------------
// Estados operativos
// ---------------------------------------------------------------------------

export type Venue = "BYMA_RUEDA" | "BYMA_LIQUIDACION" | "CAJA" | "BANCOS" | "A3" | "CABLE";
export type VenueState = "ABIERTO" | "REDUCIDO" | "CERRADO" | "PENDIENTE";

export interface VenueStatus {
  venue: Venue;
  state: VenueState;
  confirmation: Confirmation;
  /** Horario si no es el de siempre. */
  hours: string | null;
  note: string | null;
  source: CalendarSource;
}

export type DayStatusKind =
  | "SIN_RUEDA"
  | "RUEDA_SIN_LIQUIDACION"
  | "NORMAL"
  | "HORARIO_ESPECIAL"
  | "PENDIENTE"
  | "FIN_DE_SEMANA";

export interface DayStatus {
  date: string;
  kind: DayStatusKind;
  /** Nombre del feriado o del motivo. null en un día común. */
  reason: string | null;
  confirmation: Confirmation;
  venues: Record<Venue, VenueStatus>;
  /** null: todavía no se sabe. */
  canTrade: boolean | null;
  canSettle: boolean | null;
  /** Restricción horaria de la rueda, "hasta las 15:00". */
  restrictedHours: string | null;
  /** Cuándo liquida lo que se concierta ese día. null si no hay rueda o no se sabe. */
  settlement: { ci: string | null; h24: string | null } | null;
  /** Operaciones a 24 hs de ruedas previas que por este día liquidan más tarde. */
  delayed: Array<{ tradeDate: string; settles: string }>;
}
