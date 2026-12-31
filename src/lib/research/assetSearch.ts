/**
 * Opciones y búsqueda local para el selector de activos de Investigación.
 * Junta presets en dólares, bonos/ONs del catálogo, ADRs, acciones locales BYMA y CEDEARs,
 * priorizando series Total Return en dólares y evitando sugerir Yahoo para tickers locales.
 */
import { RESEARCH_ASSETS, RESEARCH_CATEGORIES } from "@/data/research/presets";
import { STOCK_LISTINGS } from "@/lib/equity/catalog";
import { CEDEAR_RATIOS, newYorkSymbol, yahooSymbol } from "@/lib/equity/cedears";
import { YAHOO_SYMBOL_RE, type ResearchAssetId } from "@/types/research";
import type { BondValuation } from "@/types/turbonos";

export interface ResearchAssetOption {
  id: ResearchAssetId;
  symbol: string;
  name: string;
  group: string;
  /** Alias exactos de ticker (ej. YPFD en yahoo:YPF, DISN en yahoo:DIS). */
  aliases: readonly string[];
  /** Etiquetas descriptivas para búsqueda libre (ej. byma, adr, cedear, argentina). */
  keywords: readonly string[];
  /** Menor número = mayor prioridad en empates (presets y Total Return USD ganan a Price Return BYMA). */
  priority: number;
}

const CATEGORY_LABEL = new Map<string, string>(RESEARCH_CATEGORIES.map((c) => [c.id, c.label]));

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function mergeUnique(list: string[], value: string) {
  const clean = value.trim();
  if (!clean) return;
  const lower = clean.toLowerCase();
  if (!list.some((k) => k.toLowerCase() === lower)) list.push(clean);
}

function buildBaseOptions(): ResearchAssetOption[] {
  const byId = new Map<string, { option: ResearchAssetOption; aliases: string[]; keywords: string[] }>();
  const addOrEnrich = (
    option: Omit<ResearchAssetOption, "aliases" | "keywords">,
    aliases: readonly string[],
    keywords: readonly string[]
  ) => {
    const existing = byId.get(option.id);
    if (existing) {
      for (const alias of aliases) mergeUnique(existing.aliases, alias);
      for (const kw of keywords) mergeUnique(existing.keywords, kw);
      if (option.priority < existing.option.priority) existing.option.priority = option.priority;
      return;
    }
    const aliasList: string[] = [];
    const keywordList: string[] = [];
    for (const alias of aliases) mergeUnique(aliasList, alias);
    for (const kw of keywords) mergeUnique(keywordList, kw);
    byId.set(option.id, {
      option: { ...option, aliases: aliasList, keywords: keywordList },
      aliases: aliasList,
      keywords: keywordList,
    });
  };

  // 0. Presets curados de Investigación
  for (const a of RESEARCH_ASSETS) {
    addOrEnrich(
      {
        id: a.id,
        symbol: a.symbol,
        name: a.name,
        group: CATEGORY_LABEL.get(a.category) ?? "Referencia",
        priority: 0,
      },
      [],
      []
    );
  }

  // 1. ADRs argentinos en EE.UU. (Total Return USD) + 2. Acciones BYMA locales (USD MEP, sin div.)
  for (const stock of STOCK_LISTINGS) {
    if (stock.adr) {
      const adrYahoo = yahooSymbol(stock.adr.symbol) ?? stock.adr.symbol;
      addOrEnrich(
        {
          id: `yahoo:${adrYahoo}`,
          symbol: adrYahoo,
          name: `${stock.company} (ADR · ${stock.ticker})`,
          group: "ADR argentino (USD · con div.)",
          priority: 1,
        },
        [stock.ticker],
        ["adr", "argentina"]
      );
    }
    addOrEnrich(
      {
        id: `turbonos:stocks:${stock.ticker}`,
        symbol: stock.ticker,
        name: stock.company,
        group: "Acciones BYMA (USD MEP · sin div.)",
        priority: 2,
      },
      stock.adr ? [stock.adr.symbol] : [],
      ["byma", "local"]
    );
  }

  // 1. Subyacentes EE.UU. de CEDEARs (Total Return USD) + 3. CEDEARs locales BYMA (USD MEP, sin div.)
  for (const [cedearTicker, program] of Object.entries(CEDEAR_RATIOS.programs)) {
    const usRaw = newYorkSymbol(cedearTicker);
    const usYahoo = yahooSymbol(usRaw);
    if (usYahoo && YAHOO_SYMBOL_RE.test(usYahoo)) {
      addOrEnrich(
        {
          id: `yahoo:${usYahoo}`,
          symbol: usYahoo,
          name: `${program.name} (CEDEAR ${cedearTicker})`,
          group: "EE.UU. / CEDEAR (USD · con div.)",
          priority: 1,
        },
        [cedearTicker],
        ["cedear"]
      );
    }
    addOrEnrich(
      {
        id: `turbonos:cedears:${cedearTicker}`,
        symbol: cedearTicker,
        name: program.name,
        group: "CEDEARs BYMA (USD MEP · sin div.)",
        priority: 3,
      },
      usYahoo ? [usYahoo] : [],
      ["cedear", "byma", "mep"]
    );
  }

  return [...byId.values()].map((entry) => entry.option);
}

const BASE_OPTIONS = buildBaseOptions();

export function buildResearchAssetOptions(valuations: readonly Pick<BondValuation, "bond">[]): ResearchAssetOption[] {
  const known = new Set<string>(BASE_OPTIONS.map((o) => o.id));
  const localBonds: ResearchAssetOption[] = [];
  for (const { bond } of valuations) {
    const symbol = bond.tickerMEP ?? bond.ticker;
    const id: ResearchAssetId = `turbonos:bonds:${symbol}`;
    if (known.has(id)) continue;
    known.add(id);
    localBonds.push({
      id,
      symbol,
      name: bond.name,
      group: "Bonos y ONs argentinos",
      aliases: bond.tickerMEP && bond.tickerMEP !== bond.ticker ? [bond.ticker] : [],
      keywords: [],
      priority: 1,
    });
  }
  return [...BASE_OPTIONS, ...localBonds];
}

function matchRank(option: ResearchAssetOption, typedPlain: string): number {
  if (!typedPlain) return 0;
  const sym = plain(option.symbol);
  if (sym === typedPlain || option.aliases.some((a) => plain(a) === typedPlain)) return 0;
  if (sym.startsWith(typedPlain)) return 1;
  if (option.aliases.some((a) => plain(a).startsWith(typedPlain))) return 2;
  return 3;
}

export function filterResearchAssetOptions(
  options: readonly ResearchAssetOption[],
  query: string,
  taken: ReadonlySet<string>,
  limit = 10
): ResearchAssetOption[] {
  const typed = query.trim();
  const typedPlain = plain(typed);
  const words = typedPlain.split(/\s+/).filter(Boolean);

  const matched = options
    .filter((o) => !taken.has(o.id) && words.every((w) => plain(`${o.symbol} ${o.name} ${o.group} ${o.aliases.join(" ")} ${o.keywords.join(" ")}`).includes(w)))
    .sort((a, b) => {
      const rankDiff = matchRank(a, typedPlain) - matchRank(b, typedPlain);
      if (rankDiff !== 0) return rankDiff;
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.symbol.localeCompare(b.symbol);
    })
    .slice(0, limit);

  const symbol = typed.toUpperCase();
  const freeId: ResearchAssetId = `yahoo:${symbol}`;
  const isKnownLocalOrUs = options.some(
    (o) => o.id === freeId || o.symbol.toUpperCase() === symbol || o.aliases.some((a) => a.toUpperCase() === symbol)
  );
  const shouldOfferYahoo = YAHOO_SYMBOL_RE.test(symbol) && !taken.has(freeId) && !isKnownLocalOrUs;

  return shouldOfferYahoo
    ? [...matched, { id: freeId, symbol, name: "Buscar este símbolo en dólares", group: "Yahoo Finance", aliases: [], keywords: [], priority: 9 }]
    : matched;
}
