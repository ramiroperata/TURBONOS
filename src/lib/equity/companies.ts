/**
 * Una empresa puede cotizar, tener ONs o las dos cosas: el CUIT une la acción (universe.json) con el emisor
 * (credit/issuers.ts). Módulo puro y liviano, sin los balances: lo pueden importar las pantallas.
 */
import { COMPANIES, CREDIT_ISSUERS } from "@/data/credit/issuers";
import { FOREIGN_COMPANIES, type ForeignCompany } from "@/data/equity/foreign_companies";
import { US_COMPANIES, type UsCompany } from "@/data/equity/us_companies";
import type { CreditIssuer } from "@/engine/issuerCredit";
import type { EquityList } from "@/types/equity";
import { STOCK_LISTINGS, stockListing } from "./catalog";

/** El emisor detrás de un papel. null: la empresa no tiene balances cargados. */
export function issuerOf(list: EquityList, symbol: string): CreditIssuer | null {
  if (list === "cedears") return COMPANIES.find((c) => c.cedear === symbol) ?? null;
  const cuit = stockListing(symbol)?.cuit;
  return (cuit && COMPANIES.find((c) => c.cuit === cuit)) || null;
}

/** La empresa de afuera de EE.UU. detrás de un CEDEAR: sus números salen de Yahoo. null: no es una, o no está cargada. */
export const foreignCompanyOf = (list: EquityList, symbol: string): ForeignCompany | null =>
  (list === "cedears" && FOREIGN_COMPANIES.find((c) => c.cedear === symbol)) || null;

/** La empresa detrás de un CEDEAR, sea o no de EE.UU. null: sus balances no están cargados. */
export const usCompanyOf = (list: EquityList, symbol: string): UsCompany | null =>
  (list === "cedears" && US_COMPANIES.find((c) => c.cedear === symbol)) || foreignCompanyOf(list, symbol);

/** El papel que cotiza de un emisor de ONs. null: no cotiza en Buenos Aires. */
export function paperOfIssuer(issuerName: string): { list: EquityList; symbol: string } | null {
  const issuer = COMPANIES.find((c) => c.name === issuerName);
  const stock = issuer && STOCK_LISTINGS.find((s) => s.cuit === issuer.cuit);
  if (stock) return { list: "stocks", symbol: stock.ticker };
  return issuer?.cedear ? { list: "cedears", symbol: issuer.cedear } : null;
}

/** Si tiene ficha de emisor: las que cotizan y no emitieron ONs del catálogo, no. */
export const hasIssuerSheet = (issuerName: string): boolean => CREDIT_ISSUERS.some((c) => c.name === issuerName);

/** CEDEARs de empresas argentinas que figuran en la lectura de insiders, con su código en Nueva York. */
const CEDEAR_INSIDERS: Readonly<Record<string, string>> = { VIST: "VIST", MELI: "MELI", GLOB: "GLOB", BIOX: "BIOX", CAAP: "CAAP", ADGO: "AGRO" };

/**
 * Código con que figura la empresa en los formularios de la SEC. null: no presenta. No es el de Buenos Aires:
 * acá AGRO es Agrometal y en Nueva York, Adecoagro.
 */
export const insiderCodeOf = (list: EquityList, symbol: string): string | null =>
  (list === "stocks" ? stockListing(symbol)?.adr?.symbol : CEDEAR_INSIDERS[symbol]) ?? null;

/** CEDEARs de empresas que emiten ONs acá. */
export const PAPERS_OF_CEDEAR_ISSUERS: ReadonlyArray<{ list: EquityList; symbol: string }> = COMPANIES.flatMap(({ cedear }) =>
  cedear ? [{ list: "cedears", symbol: cedear }] : []
);

/** Si hay balances de la empresa: los pide la ficha de cualquier acción local y la de esos CEDEARs. */
export const hasCompanyData = (list: EquityList, symbol: string): boolean =>
  list === "stocks" || issuerOf(list, symbol) !== null || usCompanyOf(list, symbol) !== null;

/** Si están los balances como se fueron presentando. De las de afuera de EE.UU. hay uno por año: no alcanza para medir cada rueda. */
export const hasValuationHistory = (list: EquityList, symbol: string): boolean => isCovered(list, symbol) && foreignCompanyOf(list, symbol) === null;

/** Si el papel tiene lo que hace falta para valuar a la empresa: balances y cantidad de acciones. */
export const isCovered = (list: EquityList, symbol: string): boolean =>
  usCompanyOf(list, symbol) !== null || (list === "stocks" && stockListing(symbol)?.nominalValue != null && issuerOf(list, symbol) !== null);
