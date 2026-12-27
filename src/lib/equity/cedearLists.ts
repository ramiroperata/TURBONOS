/**
 * Lectura de las dos listas oficiales de CEDEARs con su ratio: el PDF de BYMA, que trae todos los que se
 * negocian, y la planilla de Caja de Valores, que trae los programas que ella emite. Módulo puro.
 */
import type { Grid } from "@/lib/macro/sources/files/xls";
import type { CedearRatio } from "@/types/equityData";

export interface CedearListRow extends CedearRatio {
  symbol: string;
  name: string;
  market: string;
}

const MARKETS = ["NASDAQ GS", "NASDAQ GM", "NASDAQ CM", "NASDAQ", "NYSE Arca", "NYSE", "CBOE", "B3", "OTC", "Xetra", "Frankfurt", "London Stock Exchange"];
const ROW = new RegExp(`(?<= |^)([A-Z][A-Z0-9.]*) (${MARKETS.join("|")}) (\\d+)\\s*:\\s*(\\d+)(?= |$)`, "gi");
const PAGE_HEAD = /^.*?Ratio \(\*\) /;
const PAGE_FOOT = / ?Bolsas y Mercados Argentinos S\.A\..*$/;

/**
 * El PDF de BYMA, una página por elemento. El nombre es lo que queda entre un ratio y el código siguiente, porque
 * los largos y "London Stock Exchange" vienen partidos en dos renglones.
 */
export function parseBymaCedears(pages: readonly string[]): { listISO: string; rows: CedearListRow[] } {
  const texts = pages.map((p) => p.replace(/\s+/g, " ").trim());
  const [, day, month, year] = texts.join(" ").match(/Actualizado (\d{2})\/(\d{2})\/(\d{4})/) ?? [];
  if (!year) throw new Error("La lista de BYMA no dice a qué fecha está actualizada.");

  const rows = texts.flatMap((page) => {
    const body = page.replace(PAGE_HEAD, "").replace(PAGE_FOOT, "");
    let at = 0;
    const found = [...body.matchAll(ROW)].map((m): CedearListRow => {
      const name = body.slice(at, m.index).trim();
      at = m.index + m[0].length;
      const market = MARKETS.find((known) => known.toLowerCase() === m[2].toLowerCase())!;
      return { symbol: m[1], name, market, cedears: Number(m[3]), shares: Number(m[4]) };
    });
    const rest = body.slice(at).trim();
    // Un mercado que no está en la lista deja su renglón pegado al nombre del que sigue.
    const lost = [...found.map((r) => r.name), rest].find((text) => /\d+\s*:\s*\d+/.test(text));
    if (lost) throw new Error(`Renglón sin leer en la lista de BYMA: ${lost}`);
    return found;
  });
  const repeated = rows.find((r, i) => rows.findIndex((other) => other.symbol === r.symbol) !== i);
  if (repeated) throw new Error(`${repeated.symbol} está dos veces en la lista de BYMA.`);
  return { listISO: `${year}-${month}-${day}`, rows };
}

export interface CajaRow extends CedearListRow {
  /** Símbolo de la acción o el ETF en su mercado. */
  underlying: string;
  kind: "accion" | "etf";
}

/** La planilla de Caja de Valores: una tabla de ETF y otra de acciones, con los mismos títulos. */
export function parseCajaCedears(grid: Grid): CajaRow[] {
  const rows: CajaRow[] = [];
  let columns: { symbol: number; underlying: number; market: number; ratio: number; kind: CajaRow["kind"] } | null = null;
  for (const cells of grid) {
    const texts = cells.map((c) => String(c ?? "").trim());
    const find = (title: string) => texts.findIndex((t) => t.toLowerCase().startsWith(title));
    const symbol = find("símbolo byma");
    if (symbol >= 0) {
      columns = {
        symbol,
        underlying: find("ticker en mercado"),
        market: find("mercado de origen"),
        ratio: find("ratio"),
        kind: /etf/i.test(texts[0]) ? "etf" : "accion",
      };
      continue;
    }
    const ratio = columns && texts[columns.ratio]?.match(/^(\d+)\s*:\s*(\d+)$/);
    if (!columns || !ratio) continue;
    rows.push({
      symbol: texts[columns.symbol],
      name: texts[0].replace(/\s+/g, " "),
      underlying: texts[columns.underlying],
      market: texts[columns.market],
      kind: columns.kind,
      cedears: Number(ratio[1]),
      shares: Number(ratio[2]),
    });
  }
  if (rows.length === 0) throw new Error("La planilla de Caja de Valores no trae ningún ratio.");
  return rows;
}
