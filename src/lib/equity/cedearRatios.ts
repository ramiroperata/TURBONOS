/**
 * Ratios de los CEDEARs: cuántos certificados hacen una acción de afuera. Salen de la lista que publica el
 * emisor del programa (Banco Comafi o Caja de Valores) y nunca del precio: un ratio deducido de la cotización
 * siempre da un dólar implícito razonable, también cuando está mal.
 *
 * Módulo puro: los datos de `src/data/equity/cedear_ratios.json` llegan por parámetro y los lee `equity/cedears.ts`.
 * Un papel sin ratio publicado no va en el archivo.
 */
import { DATA912_TICKER } from "@/lib/data912History";
import { isValidIsoDate } from "@/lib/isoDate";
import type { CedearRatio, DataSource } from "@/types/equityData";

export type CedearIssuer = "comafi" | "caja";

/** Un ratio y desde cuándo rige. */
export interface CedearRatioTerm extends CedearRatio {
  /** Primera rueda con este ratio. null: rige desde antes de `checkedISO` y no se sabe desde cuándo. */
  from: string | null;
  /** El programa lo cambió para compensar un split de afuera: el precio local no saltó. */
  offsetsSplit?: boolean;
  source: DataSource;
  /** Documento más viejo en que se vio este ratio: desde ahí está verificado. */
  checkedISO: string;
  note?: string;
}

export interface CedearProgram {
  name: string;
  /** Símbolo de la acción en su mercado. */
  underlying: string;
  market: string;
  issuer: CedearIssuer;
  kind: "accion" | "etf";
  /** Del más viejo al más nuevo. Solo el primero puede tener `from` en null. */
  ratios: CedearRatioTerm[];
}

export interface CedearRatiosFile {
  _metadata: {
    description: string;
    /** `listISO` es la fecha de la lista y `checkedISO`, el día en que se leyó. */
    sources: Array<{ issuer: CedearIssuer; url: string; listISO: string; checkedISO: string }>;
  };
  /** Por especie en pesos. */
  programs: Record<string, CedearProgram>;
}

/** Como está guardado: cada ratio nombra su documento, que se escribe una sola vez. */
export interface CedearRatiosJson {
  _metadata: CedearRatiosFile["_metadata"] & { rules: string[]; documents: Record<string, DataSource> };
  programs: Record<string, Omit<CedearProgram, "ratios"> & { ratios: Array<Omit<CedearRatioTerm, "source"> & { source: string }> }>;
}

/** Un documento que no está en la lista queda sin fuente, y `validateCedearRatios` lo marca. */
export function readCedearRatios({ _metadata, programs }: CedearRatiosJson): CedearRatiosFile {
  const { description, sources, documents } = _metadata;
  return {
    _metadata: { description, sources },
    programs: Object.fromEntries(
      Object.entries(programs).map(([symbol, program]) => [
        symbol,
        { ...program, ratios: program.ratios.map((term) => ({ ...term, source: documents[term.source] })) },
      ])
    ),
  };
}

export interface CedearRatioAt extends CedearRatio {
  /** CEDEARs por acción: dólar implícito = precio local × ratio / precio afuera. */
  ratio: number;
  from: string | null;
  source: DataSource;
  /** false: la fecha es anterior a la lista leída y no se sabe si el ratio ya era este. */
  isVerified: boolean;
}

export const sameRatio = (a: CedearRatio, b: CedearRatio): boolean => a.cedears * b.shares === b.cedears * a.shares;

export const cedearProgram = (file: CedearRatiosFile, symbol: string): CedearProgram | null => file.programs[symbol] ?? null;

/**
 * Ratio que regía en esa fecha. null: el papel no está en las listas o la fecha es anterior al primer ratio conocido.
 * Va con el precio tal como se operó ese día. Los cierres de la historia ya están llevados al ratio de hoy: con
 * esos corresponde el vigente, no el de la fecha.
 */
export function cedearRatioAt(file: CedearRatiosFile, symbol: string, dateISO: string): CedearRatioAt | null {
  const term = cedearProgram(file, symbol)?.ratios.filter(({ from }) => from === null || from <= dateISO).at(-1);
  if (!term) return null;
  const { cedears, shares, from, source, checkedISO } = term;
  return { ratio: cedears / shares, cedears, shares, from, source, isVerified: from !== null || dateISO >= checkedISO };
}

export interface CedearRatioChange {
  symbol: string;
  /** Primera rueda con el ratio nuevo. */
  date: string;
  before: CedearRatioTerm;
  after: CedearRatioTerm;
}

/** Cambios de ratio de todos los programas. El primer tramo de cada uno no es un cambio. */
export const cedearRatioChanges = ({ programs }: CedearRatiosFile): CedearRatioChange[] =>
  Object.entries(programs).flatMap(([symbol, { ratios }]) =>
    ratios.slice(1).map((after, i) => ({ symbol, date: after.from!, before: ratios[i], after }))
  );

const isHttps = (url: string) => /^https:\/\/\S+$/.test(url);
const isPositiveInteger = (n: number) => Number.isInteger(n) && n > 0;

function ratioErrors(ratios: readonly CedearRatioTerm[]): string[] {
  const errors: string[] = [];
  ratios.forEach((term, i) => {
    const { from, cedears, shares, source, checkedISO } = term;
    const before = ratios[i - 1];
    const at = `ratio ${cedears}:${shares}`;
    if (!isPositiveInteger(cedears) || !isPositiveInteger(shares)) errors.push(`${at}: van enteros positivos.`);
    if (from === null ? i > 0 : !isValidIsoDate(from)) errors.push(`${at}: fecha desde inválida (${from}).`);
    if (!isValidIsoDate(checkedISO)) errors.push(`${at}: falta el día en que se verificó o es inválido (${checkedISO}).`);
    if (!source?.name) errors.push(`${at}: falta la fuente.`);
    else if (source.url !== null && !isHttps(source.url)) errors.push(`${at}: la fuente tiene que ser un enlace https (${source.url}).`);
    if (before && from !== null && before.from !== null && from <= before.from) {
      errors.push(`${at}: rige desde ${from}, que no es posterior al anterior (${before.from}).`);
    }
    if (before && sameRatio(before, term)) errors.push(`${at}: repite el ratio anterior.`);
    if (!before && term.offsetsSplit) errors.push(`${at}: compensa un split y falta el ratio de antes.`);
  });
  return errors;
}

/** Problemas del archivo (vacío = íntegro). */
export function validateCedearRatios({ _metadata, programs }: CedearRatiosFile): string[] {
  const errors: string[] = [];
  for (const { issuer, url, listISO, checkedISO } of _metadata.sources) {
    if (!isHttps(url)) errors.push(`Lista de ${issuer}: la fuente tiene que ser un enlace https (${url}).`);
    if (!isValidIsoDate(listISO) || !isValidIsoDate(checkedISO)) errors.push(`Lista de ${issuer}: fecha inválida (${listISO}, ${checkedISO}).`);
  }
  const issuers = new Set(_metadata.sources.map((s) => s.issuer));
  for (const [symbol, { name, underlying, market, issuer, kind, ratios }] of Object.entries(programs)) {
    if (!DATA912_TICKER.test(symbol)) errors.push(`${symbol}: no tiene el formato de una especie en pesos.`);
    // BAC es la especie cable de Boeing: si apunta a la misma acción que BA, se coló una especie en dólares.
    const pesos = /[DC]$/.test(symbol) ? symbol.slice(0, -1).replace(/\.$/, "") : "";
    if (programs[pesos]?.underlying === underlying) errors.push(`${symbol}: es la especie en dólares de ${pesos}, no otro programa.`);
    if (!name || !underlying || !market) errors.push(`${symbol}: falta el nombre, el símbolo de afuera o el mercado.`);
    if (kind !== "accion" && kind !== "etf") errors.push(`${symbol}: tipo desconocido (${kind}).`);
    if (!issuers.has(issuer)) errors.push(`${symbol}: el emisor ${issuer} no tiene su lista en las fuentes.`);
    if (ratios.length === 0) errors.push(`${symbol}: no tiene ratio. Sin uno publicado, el papel no va en el archivo.`);
    errors.push(...ratioErrors(ratios).map((e) => `${symbol}: ${e}`));
  }
  return errors;
}
