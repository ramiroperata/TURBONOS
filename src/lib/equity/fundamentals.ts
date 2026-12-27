/**
 * Fundamentales de cada acción por su especie: une el papel (universe.json), la empresa (credit/issuers.ts) y sus
 * balances. Los de un emisor de ONs salen del mismo archivo que usa su ficha crediticia. Módulo puro, sin red.
 */
import creditData from "@/data/credit/issuer_financials.json";
import { COMPANIES } from "@/data/credit/issuers";
import equityData from "@/data/equity/equity_financials.json";
import { buildFundamentals, type EquityFiling, type Fundamentals } from "@/engine/equity/fundamentals";
import { buildStatements, type Statements } from "@/engine/equity/statements";
import type { IssuerFinancialsFile, IssuerFiling } from "@/engine/issuerCredit";
import { corporateActionsOf, stockListing } from "./catalog";

export interface EquityFinancialsFile {
  _metadata: IssuerFinancialsFile["_metadata"];
  /** Balances de las empresas que cotizan y no tienen ONs en el catálogo. */
  filings: Record<string, IssuerFiling[]>;
  /** De todas las que cotizan, lo que el balance le agrega a la acción. */
  equity: Record<string, EquityFiling[]>;
}

/** Los balances anteriores a septiembre de 2023, solo de las que cotizan. El IPC empieza en 2018. */
export interface EquityHistoryFile extends EquityFinancialsFile {
  ipc: Record<string, number>;
}

const CREDIT = creditData as unknown as IssuerFinancialsFile;
const EQUITY = equityData as unknown as EquityFinancialsFile;

export const EQUITY_FINANCIALS_METADATA = EQUITY._metadata;

/** Cada empresa está en uno solo de los dos archivos. */
export const companyFilings = (issuerName: string): IssuerFiling[] => EQUITY.filings[issuerName] ?? CREDIT.issuers[issuerName] ?? [];
export const COMPANY_IPC = CREDIT.ipc;

/** Lo que el balance le agrega a la acción, desde septiembre de 2023. */
export const companyExtras = (issuerName: string): EquityFiling[] | undefined => EQUITY.equity[issuerName];
/** Por cuánto multiplicó el capital cada split y cada dividendo en acciones del catálogo. */
export const shareRatiosOf = (ticker: string): number[] =>
  corporateActionsOf(`stocks:${ticker}`).flatMap((a) => (a.kind !== "ratio" && a.factor ? [a.capitalRatio ?? 1 / a.factor] : []));

/** null: el papel no está cubierto. Se muestra "sin cobertura", no un dato vacío. */
export function fundamentalsOf(ticker: string): Fundamentals | null {
  const cuit = stockListing(ticker)?.cuit;
  const issuer = cuit ? COMPANIES.find((c) => c.cuit === cuit) : undefined;
  const extras = issuer && EQUITY.equity[issuer.name];
  if (!issuer || !extras) return null;
  return buildFundamentals(issuer, companyFilings(issuer.name), extras, CREDIT.ipc, shareRatiosOf(ticker));
}

/** Los estados completos. null: el papel no está cubierto o su planilla no trae los rubros. */
export function statementsOf(ticker: string): Statements | null {
  const cuit = stockListing(ticker)?.cuit;
  const issuer = cuit ? COMPANIES.find((c) => c.cuit === cuit) : undefined;
  const extras = issuer && EQUITY.equity[issuer.name];
  return issuer && extras ? buildStatements(issuer, companyFilings(issuer.name), extras, CREDIT.ipc) : null;
}
