import type { EquityModel } from "@/types/equityData";
import { sharesOutstandingM, type FundamentalBase, type Fundamentals } from "./fundamentals";
import { computeMultiples, marketCapIn, type Multiples } from "./multiples";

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
  priceISO: string | null;
  sharesM: number | null;
  marketCap: number | null;
  debt: number | null;
  liquidity: number | null;
  /** La misma deuda neta de la ficha de ONs. */
  netDebt: number | null;
  /** Parte de otros accionistas en las controladas, a valor de libros. */
  minorityInterest: number | null;
  enterpriseValue: number | null;
  /** Deuda neta sobre valor empresa, en %. Negativa si tiene más caja que deuda. */
  netDebtToEvPct: number | null;
  multiples: Multiples;
}

export function buildCapitalStructure(
  { latest, ipcMonth }: Fundamentals,
  { model, nominalValue }: { model: EquityModel; nominalValue: number },
  { priceArs, priceISO, ccl }: EquityQuote
): CapitalStructure | null {
  if (!latest) return null;
  const sharesM = sharesOutstandingM(latest.capital, nominalValue);
  const marketCap = marketCapIn(latest.base, { priceArs, sharesM, ccl });
  const multiples = computeMultiples({ ...latest, model, marketCap });
  const { enterpriseValue } = multiples;
  return {
    base: latest.base,
    ipcMonth: latest.base === "ARS" ? ipcMonth : null,
    closeISO: latest.closeISO,
    filingUrl: latest.filing.url,
    priceISO,
    sharesM,
    marketCap,
    debt: latest.debt,
    liquidity: latest.liquidity,
    netDebt: latest.netDebt,
    minorityInterest: latest.minorityInterest,
    enterpriseValue,
    netDebtToEvPct: enterpriseValue === null || enterpriseValue <= 0 || latest.netDebt === null ? null : (latest.netDebt / enterpriseValue) * 100,
    multiples,
  };
}
