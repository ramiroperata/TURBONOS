export type MacroRegion = "us" | "ar";

export type MacroRegimeId =
  | "recuperacion"
  | "sobrecalentamiento"
  | "estanflacion"
  | "desaceleracion";

export interface MacroRegimeMonth {
  /** Mes en formato YYYY-MM. */
  month: string;
  /** Variación interanual de actividad en puntos porcentuales (ej. 2.4 = 2,4%). */
  growthYoY: number;
  /** Variación interanual de inflación en puntos porcentuales. */
  inflationYoY: number;
  /** Media móvil de 3 meses de la actividad interanual. */
  growthMa3: number;
  /** Media móvil de 3 meses de la inflación interanual. */
  inflationMa3: number;
  /** Aceleración de actividad: MA3(t) − MA3(t−3), en pp. */
  growthDelta: number;
  /** Aceleración de inflación: MA3(t) − MA3(t−3), en pp. */
  inflationDelta: number;
  regime: MacroRegimeId;
}

export interface YieldCurveContext {
  asOfDate: string;
  y10Pct: number;
  y2Pct: number;
  /** Spread 10Y − 2Y en puntos básicos. */
  spreadBps: number;
}

export interface MacroRegimeRegionPayload {
  region: MacroRegion;
  label: string;
  growthLabel: string;
  inflationLabel: string;
  sources: Array<{ name: string; url: string | null }>;
  /** Meses clasificados, ordenados del más viejo al más nuevo. */
  months: MacroRegimeMonth[];
  current: MacroRegimeMonth | null;
  previous: MacroRegimeMonth | null;
  /** Meses consecutivos al final de la serie en el mismo régimen. */
  streakMonths: number;
  latestGrowthMonth: string | null;
  latestInflationMonth: string | null;
  counts: Record<MacroRegimeId, number>;
  /** Curva UST 10Y–2Y para EE.UU.; null en Argentina o si la fuente no respondió. */
  yieldCurve: YieldCurveContext | null;
  isStored: boolean;
  error: string | null;
}

/** `GET /api/research/regimes`. */
export interface MacroRegimesApiResponse {
  updatedAt: string;
  us: MacroRegimeRegionPayload;
  ar: MacroRegimeRegionPayload;
}
