import financials from "@/data/credit/issuer_financials.json";
import { CREDIT_ISSUERS } from "@/data/credit/issuers";
import { buildIssuerCredit, medianOf, type IssuerCredit, type IssuerFinancialsFile } from "@/engine/issuerCredit";
import type { IndicatorKey } from "./indicators";

export * from "./indicators";

const FILE = financials as unknown as IssuerFinancialsFile;

export const CREDIT_METADATA = FILE._metadata;

/** Se calcula una vez, al bajar el módulo: los balances no cambian mientras la app está abierta. */
export const ISSUER_CREDITS: readonly IssuerCredit[] = CREDIT_ISSUERS.map((issuer) =>
  buildIssuerCredit(issuer, FILE.issuers[issuer.name] ?? [], FILE.ipc)
);

export const findIssuerCredit = (name: string) => ISSUER_CREDITS.find((c) => c.issuer.name === name) ?? null;

const MIN_SECTOR_PEERS = 5;

/** Mediana del último balance de los emisores del mismo sector; null si son pocos para comparar. */
export function sectorMedian(sector: string, key: IndicatorKey): number | null {
  const values = ISSUER_CREDITS.filter((c) => c.issuer.sector === sector).map((c) => c.latest?.[key] ?? null);
  return values.filter((v) => v !== null).length >= MIN_SECTOR_PEERS ? medianOf(values) : null;
}
