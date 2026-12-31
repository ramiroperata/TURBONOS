import type { CompanyEvent } from "./equity";
import type { InsiderTrade } from "./insiders";

/** Una presentación reciente ante la SEC (EDGAR) relevante para quien tiene el CEDEAR o una ON del emisor. */
export interface SecFilingItem {
  accession: string;
  form: string;
  /** Fecha de presentación en ISO (YYYY-MM-DD). */
  filedDate: string;
  /** Fecha de cierre/período informado, si la SEC la publica. */
  reportDate: string | null;
  /** Códigos de ítem del 8-K (ej. ["2.02", "9.01"]). Vacío en otros formularios. */
  items: string[];
  /** Descripción legible en español del formulario o de los ítems del 8-K. */
  summary: string;
  /** Enlace directo al documento principal o al índice de la presentación en sec.gov. */
  url: string;
}

export type CorporateUpcomingKind = "balance" | "dividend_ex" | "dividend_payment";

/** Un próximo balance (CNV o SEC) o dividendo local verificado asociado a emisores en cartera. */
export interface CorporateUpcomingItem {
  id: string;
  kind: CorporateUpcomingKind;
  /** Plazo de presentación del balance o fecha ex / de pago del dividendo (ISO YYYY-MM-DD). */
  date: string;
  /** Cierre contable que corresponde presentar (solo balances). */
  closeISO: string | null;
  issuerName: string;
  /** Símbolos de la cartera que pertenecen a este emisor (ej. ["YPFD", "YMCIO"]). */
  symbols: string[];
  source: "CNV" | "SEC";
  isLate: boolean;
  isEstimated: boolean;
  detail: string | null;
  url: string | null;
}

export interface CorporateCnvIssuerFeed {
  cuit: string;
  issuerName: string;
  symbols: string[];
  sinceISO: string;
  readAt: string;
  isStored: boolean;
  url: string;
  events: CompanyEvent[];
}

export interface CorporateSecIssuerFeed {
  cik: number;
  issuerName: string;
  underlying: string;
  symbols: string[];
  readAt: string;
  isStored: boolean;
  url: string;
  filings: SecFilingItem[];
}

export interface CorporateInsidersFeed {
  generatedAt: string;
  windowStart: string;
  windowEnd: string;
  isStored: boolean;
  trades: InsiderTrade[];
  /** Mapa código en Nueva York -> símbolos de la cartera (acciones, CEDEARs u ONs). */
  symbolsByCode: Record<string, string[]>;
}

export type CorporateSourceStatus = "ok" | "stored" | "partial" | "error" | "skipped";

export interface CorporateRadarSourceState {
  status: CorporateSourceStatus;
  /** Nombres de emisores que fallaron al consultar esta fuente. */
  failed: string[];
}

/** `GET /api/portfolio/corporate-radar?stocks=...&cedears=...&ons=...`. */
export interface CorporateRadarResponse {
  todayISO: string;
  readAt: string;
  requestedIssuers: number;
  /** Símbolos que quedaron fuera de consultas en vivo por tope por pedido. */
  truncatedSymbols: string[];
  /** Símbolos pedidos sin CUIT, CIK, Form 4 ni dividendos cargados. */
  uncoveredSymbols: string[];
  upcoming: CorporateUpcomingItem[];
  cnv: CorporateCnvIssuerFeed[];
  sec: CorporateSecIssuerFeed[];
  insiders: CorporateInsidersFeed | null;
  sources: {
    cnv: CorporateRadarSourceState;
    sec: CorporateRadarSourceState;
    insiders: CorporateRadarSourceState;
  };
}
