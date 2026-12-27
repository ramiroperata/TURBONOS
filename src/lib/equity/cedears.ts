/** Los programas de CEDEARs que se negocian en BYMA, con su ratio publicado. */
import cedearRatiosData from "@/data/equity/cedear_ratios.json";
import { cedearProgram, cedearRatioAt, readCedearRatios, type CedearRatioAt, type CedearRatiosJson } from "@/lib/equity/cedearRatios";

export const CEDEAR_RATIOS = readCedearRatios(cedearRatiosData as CedearRatiosJson);

/** null: no está en la lista de BYMA. */
export const cedearOf = (symbol: string) => cedearProgram(CEDEAR_RATIOS, symbol);

/** B3 y las bolsas europeas cotizan en otra moneda, y sus códigos se repiten con los de otras empresas en Nueva York. */
const TRADES_IN_US = /^(NYSE|NASDAQ|CBOE|OTC)/;

/** Símbolo en EE.UU. de lo que representa un CEDEAR. null: no cotiza ahí o no está en la lista. */
export function newYorkSymbol(symbol: string): string | null {
  const program = cedearOf(symbol);
  return program && TRADES_IN_US.test(program.market) ? program.underlying : null;
}

/** Ratio de un CEDEAR en una rueda. null: sin ratio publicado. */
export const cedearRatio = (symbol: string, dateISO: string): CedearRatioAt | null => cedearRatioAt(CEDEAR_RATIOS, symbol, dateISO);
