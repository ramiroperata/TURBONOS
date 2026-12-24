import outstandingArs from "@/data/outstanding_ars.json";
import outstandingUsd from "@/data/outstanding_usd.json";

/** Valor nominal en circulación de cada título, en millones de su moneda. */
export const OUTSTANDING_VNO_M: Readonly<Record<string, number>> = {
  ...outstandingUsd.vnoUsdM,
  ...Object.fromEntries(Object.entries(outstandingArs.stocks).map(([ticker, { vnoM }]) => [ticker, vnoM])),
};
