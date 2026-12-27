import type { EquityModel } from "@/types/equityData";
import { sharesOutstandingM, type AccountPoint, type FundamentalBase, type Fundamentals } from "./fundamentals";
import { computeMultiples, marketCapIn, type Multiples } from "./multiples";
import type { UsAccounts } from "./usAccounts";

/** Precio de la acción en pesos y CCL, con su fecha. */
export interface EquityQuote {
  priceArs: number | null;
  priceISO: string | null;
  ccl: number | null;
}

/**
 * Cuánto vale la empresa y cuánto de eso es deuda, en millones y en una sola base.
 * El precio es de hoy y el balance, del último trimestre presentado: las dos fechas van siempre a la vista.
 */
export interface CapitalStructure {
  base: FundamentalBase;
  /** En pesos, el mes del IPC al que está llevado el balance. */
  ipcMonth: string | null;
  closeISO: string;
  filingUrl: string;
  /** En pesos el de Buenos Aires, en dólares el de Nueva York. */
  price: number | null;
  priceCurrency: "ARS" | "USD";
  /** null: la fuente no lo dice. */
  priceISO: string | null;
  sharesM: number | null;
  marketCap: number | null;
  debt: number | null;
  liquidity: number | null;
  /** La misma deuda neta de la ficha de ONs. */
  netDebt: number | null;
  /** Parte de otros accionistas en las controladas, a valor de libros. */
  minorityInterest: number | null;
  /** Acciones preferidas, a valor de libros. Solo en empresas de EE.UU. */
  preferredEquity: number;
  enterpriseValue: number | null;
  /** Deuda neta sobre valor empresa, en %. Negativa si tiene más caja que deuda. */
  netDebtToEvPct: number | null;
  multiples: Multiples;
}

interface PricedCompany {
  model: EquityModel;
  sharesM: number | null;
  marketCap: number | null;
  price: Pick<CapitalStructure, "price" | "priceCurrency" | "priceISO">;
}

function structureOf(latest: AccountPoint, ipcMonth: string, { model, sharesM, marketCap, price }: PricedCompany): CapitalStructure {
  const preferredEquity = latest.preferredEquity ?? 0;
  // Las preferidas cobran antes que la acción, como los socios de las controladas: van al valor empresa.
  const ahead = latest.minorityInterest === null ? null : latest.minorityInterest + preferredEquity;
  const multiples = computeMultiples({ ...latest, minorityInterest: ahead, model, marketCap });
  const { enterpriseValue } = multiples;
  return {
    base: latest.base,
    ipcMonth: latest.base === "ARS" ? ipcMonth : null,
    closeISO: latest.closeISO,
    filingUrl: latest.filing.url,
    ...price,
    sharesM,
    marketCap,
    debt: latest.debt,
    liquidity: latest.liquidity,
    netDebt: latest.netDebt,
    minorityInterest: latest.minorityInterest,
    preferredEquity,
    enterpriseValue,
    netDebtToEvPct: enterpriseValue === null || enterpriseValue <= 0 || latest.netDebt === null ? null : (latest.netDebt / enterpriseValue) * 100,
    multiples,
  };
}

export function buildCapitalStructure(
  { latest, ipcMonth }: Fundamentals,
  { model, nominalValue }: { model: EquityModel; nominalValue: number },
  { priceArs, priceISO, ccl }: EquityQuote
): CapitalStructure | null {
  if (!latest) return null;
  const sharesM = sharesOutstandingM(latest.capital, nominalValue);
  const marketCap = marketCapIn(latest.base, { priceArs, sharesM, ccl });
  return structureOf(latest, ipcMonth, { model, sharesM, marketCap, price: { price: priceArs, priceCurrency: "ARS", priceISO } });
}

/**
 * Una empresa de EE.UU., con el precio de su acción en Nueva York: no pasa por el CCL ni por el ratio del CEDEAR.
 * `splitFactor` es por cuánto se multiplicó la cantidad de acciones desde el balance.
 */
export function buildUsCapitalStructure(
  { latest, ipcMonth, sharesM: filed }: UsAccounts,
  { model, priceUsd, splitFactor }: { model: EquityModel; priceUsd: number | null; splitFactor: number }
): CapitalStructure | null {
  if (!latest) return null;
  const sharesM = filed === null ? null : filed * splitFactor;
  const marketCap = priceUsd !== null && priceUsd > 0 && sharesM !== null ? priceUsd * sharesM : null;
  return structureOf(latest, ipcMonth, { model, sharesM, marketCap, price: { price: priceUsd, priceCurrency: "USD", priceISO: null } });
}
