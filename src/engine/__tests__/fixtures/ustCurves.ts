import type { UstCurvePoint } from "@/types/turbonos";

/** Curva fija que usó la app hasta el PR #33 (sin fecha de mercado). */
export const OLD_STATIC_UST: UstCurvePoint[] = [
  { years: 0.5, label: "6M", yieldPct: 4.18 },
  { years: 1, label: "1Y", yieldPct: 4.12 },
  { years: 2, label: "2Y", yieldPct: 4.15 },
  { years: 3, label: "3Y", yieldPct: 4.2 },
  { years: 5, label: "5Y", yieldPct: 4.31 },
  { years: 7, label: "7Y", yieldPct: 4.42 },
  { years: 10, label: "10Y", yieldPct: 4.52 },
  { years: 20, label: "20Y", yieldPct: 4.79 },
  { years: 30, label: "30Y", yieldPct: 4.74 },
];

/** Primeras filas reales del CSV del Tesoro de EE.UU., bajado el 21/12/2026. */
export const TREASURY_CSV = `Date,"1 Mo","1.5 Month","2 Mo","3 Mo","4 Mo","6 Mo","1 Yr","2 Yr","3 Yr","5 Yr","7 Yr","10 Yr","20 Yr","30 Yr"
12/21/2026,4.31,4.38,4.45,4.45,4.54,4.65,4.76,4.86,4.86,4.86,4.93,5.02,5.44,5.41
12/18/2026,4.31,4.35,4.44,4.42,4.52,4.61,4.74,4.81,4.82,4.82,4.88,4.98,5.41,5.37
12/17/2026,4.31,4.34,4.44,4.40,4.52,4.60,4.73,4.81,4.81,4.82,4.89,4.99,5.41,5.38`;
