/** Los programas de CEDEARs que se negocian en BYMA, con su ratio publicado. */
import cedearRatiosData from "@/data/equity/cedear_ratios.json";
import { corporateActionsOf } from "@/lib/equity/catalog";
import { cedearProgram, cedearRatioAt, readCedearRatios, type CedearRatioAt, type CedearRatiosJson, type CedearRatioTerm } from "@/lib/equity/cedearRatios";
import type { CorporateAction } from "@/types/equityData";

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

/** Símbolo con que Yahoo conoce a una acción de EE.UU.: la clase va con guion. */
export const yahooSymbol = (symbol: string | null): string | null => symbol?.replace(/[./ ]/g, "-") ?? null;

/**
 * Por cuánto se multiplicaron las acciones de la empresa entre dos fechas. Un split de afuera se ve en el precio del
 * CEDEAR o, si el programa lo compensó, en su ratio.
 */
export function splitFactor(actions: readonly CorporateAction[], ratios: readonly CedearRatioTerm[], afterISO: string, untilISO: string): number {
  const isInside = (date: string | null) => date !== null && date > afterISO && date <= untilISO;
  const inPrice = actions.filter((a) => a.kind === "split" && a.factor !== null && isInside(a.date)).map((a) => 1 / a.factor!);
  const inRatio = ratios.flatMap((r, i) => (r.offsetsSplit && isInside(r.from) ? [(ratios[i - 1].cedears * r.shares) / (ratios[i - 1].shares * r.cedears)] : []));
  return [...inPrice, ...inRatio].reduce((product, factor) => product * factor, 1);
}

export const sharesFactor = (symbol: string, afterISO: string, untilISO: string): number =>
  splitFactor(corporateActionsOf(`cedears:${symbol}`), cedearOf(symbol)?.ratios ?? [], afterISO, untilISO);

/** Ratio de un CEDEAR en una rueda. null: sin ratio publicado. */
export const cedearRatio = (symbol: string, dateISO: string): CedearRatioAt | null => cedearRatioAt(CEDEAR_RATIOS, symbol, dateISO);
