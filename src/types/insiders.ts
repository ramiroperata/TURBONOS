export type InsiderSide = "COMPRA" | "VENTA";
/** ADR (o ADS) o acción. Tienen precios y cantidades que no se comparan entre sí. */
export type InsiderSecurityKind = "ADR" | "ACCION";

/** Una compra o venta informada en un Form 4 de la SEC. */
export interface InsiderTrade {
  id: string;
  ticker: string;
  company: string;
  personId: string;
  person: string;
  /** Cargos ya en castellano, salvo el título que el ejecutivo informó en inglés. */
  roles: string[];
  side: InsiderSide;
  /** Fecha de la operación. */
  tradeDate: string;
  /** Fecha en que se presentó el formulario. */
  filingDate: string;
  securityKind: InsiderSecurityKind;
  /** Nombre del papel tal como figura en el formulario. */
  securityTitle: string;
  shares: number;
  price: number;
  priceCurrency: "USD" | "ARS";
  /** null si el precio está en pesos o el formulario parece mal cargado: no entra en los totales. */
  valueUsd: number | null;
  /** Precio imposible: se muestra como se presentó y no suma. */
  isSuspect: boolean;
  /** El formulario corrige a uno anterior (4/A). */
  isAmended: boolean;
  /** Hecha con un plan automático (10b5-1), definido antes. */
  isPlanned: boolean;
  secUrl: string;
}

export interface InsiderIssuer {
  ticker: string;
  company: string;
  /** Form 4 presentados en el período, con o sin compras y ventas. */
  filings: number;
}

export interface InsidersApiResponse {
  /** "guardado": la fuente no respondió bien y va la última lectura buena. */
  source: "vivo" | "guardado";
  /** Cuándo se leyó EDGAR. */
  generatedAt: string;
  windowStart: string;
  windowEnd: string;
  issuers: InsiderIssuer[];
  trades: InsiderTrade[];
  /** Compras o ventas que vinieron incompletas y no se muestran. */
  discarded: number;
}
