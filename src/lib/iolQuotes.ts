import bondsCatalogData from "@/data/bonds_catalog.json";
import corporateBondsCatalogData from "@/data/corporate_bonds_catalog.json";
import provincialesCatalogData from "@/data/provinciales_catalog.json";
import { fetchIol } from "@/lib/iolClient";
import { formatPrimarySymbol } from "@/lib/primaryConnector";
import type { ProviderFetchResult } from "@/lib/priceFeedResilience";
import { computeStaleness, toFiniteNumberOrNull, toPositiveNumberOrNull } from "@/lib/priceProviders";
import { getEquitySessionAR, getMarketSessionAR, type MarketSessionAR } from "@/lib/calendarAR";
import { computeQuoteMid } from "@/lib/quoteMid";
import type { MarketQuote, OrderBookLevel, PrimaryOrderBook } from "@/types/turbonos";

/**
 * Públicos = bonos y letras (/api/prices). Corporativos = ONs (/api/market-extra). `stock` y `cedear`,
 * las acciones locales y los CEDEARs (lib/equity/quotes.ts).
 */
export type IolGroup = "public" | "corporate" | "stock" | "cedear";

interface IolPanel {
  assetType: string;
  panel: string;
  group: IolGroup;
}

const QUOTES_TTL_MS = 10_000;
/** Acciones y CEDEARs suman paneles al mismo tope por minuto: se piden con menos frecuencia. */
const EQUITY_QUOTES_TTL_MS = 30_000;
const DEPTH_TTL_MS = 4_000;
/** Tipos y paneles casi no cambian. */
const REFERENCE_TTL_MS = 12 * 60 * 60_000;
/** IOL no publica su límite de consultas: tope de paneles por refresco. */
const MAX_PANELS = 12;

const CORPORATE_RE = /\bons?\b|obligacion|negociable|corporativ/;
const PUBLIC_RE = /\bbonos?\b|\bletras?\b|publico/;
/** IOL tiene los CEDEARs de ETF en un tipo aparte. */
const CEDEAR_RE = /\bcedears?\b|\betfs?\b/;
const STOCK_RE = /\baccion(es)?\b/;
/** Derivados y fondos que nombran a las acciones o a los CEDEARs sin serlo. */
const NOT_EQUITY_RE = /opcion|futuro|indice|\bfondos?\b|\bfci\b/;
const ALL_RE = /^(todos|todas|todo|all)\b/;

const TERM = { CI: "T0", "24hs": "T1" } as const;

/** Especies del catálogo: las únicas por las que se consulta el libro. */
const BOOK_TICKERS = new Set(
  (
    [
      ...bondsCatalogData.bonds,
      ...corporateBondsCatalogData.bonds,
      ...provincialesCatalogData,
    ] as Array<{ ticker: string; tickerMEP?: string; tickerCCL?: string }>
  ).flatMap((b) => [b.ticker, b.tickerMEP, b.tickerCCL])
);

interface IdName {
  id: string;
  /** id y nombre en minúsculas, sin acentos ni guiones, para reconocerlos. */
  text: string;
  name: string;
}

function plain(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .trim();
}

function parseIdNames(data: unknown): IdName[] {
  if (!Array.isArray(data)) return [];
  const out: IdName[] = [];
  for (const row of data as Array<{ id?: unknown; name?: unknown } | null>) {
    if (typeof row?.id !== "string" || !row.id) continue;
    const name = plain(typeof row.name === "string" ? row.name : "");
    out.push({ id: row.id, name, text: `${plain(row.id)} ${name}` });
  }
  return out;
}

const isEquityGroup = (group: IolGroup) => group === "stock" || group === "cedear";
const isFixedIncomeType = (text: string) => CORPORATE_RE.test(text) || PUBLIC_RE.test(text);
const isEquityType = (text: string) =>
  !isFixedIncomeType(text) && !NOT_EQUITY_RE.test(text) && (CEDEAR_RE.test(text) || STOCK_RE.test(text));

/** El panel manda sobre el tipo: IOL puede listar los CEDEARs como un panel de las acciones. */
function groupOf(type: IdName, panel: IdName, isEquity: boolean): IolGroup {
  const [only, rest, re] = isEquity ? (["cedear", "stock", CEDEAR_RE] as const) : (["corporate", "public", CORPORATE_RE] as const);
  return re.test(type.text) || re.test(panel.text) ? only : rest;
}

/**
 * Paneles argentinos de un mercado. Se descubren desde IOL porque la documentación no lista
 * los ids. Si un tipo tiene un panel "Todos", alcanza con ese.
 */
async function discoverPanels(isEquity: boolean): Promise<IolPanel[]> {
  const types = parseIdNames(
    await fetchIol("/broker/assets/types", { country: "AR" }, REFERENCE_TTL_MS)
  ).filter((t) => (isEquity ? isEquityType(t.text) : isFixedIncomeType(t.text)));
  const perType = await Promise.all(
    types.map(async (type): Promise<IolPanel[]> => {
      const panels = parseIdNames(
        await fetchIol(
          "/broker/assets/panels",
          { country: "AR", asset_type: type.id },
          REFERENCE_TTL_MS
        )
      );
      const all = panels.find((p) => ALL_RE.test(p.name));
      return (all ? [all] : panels).map((p) => ({ assetType: type.id, panel: p.id, group: groupOf(type, p, isEquity) }));
    })
  );
  return perType.flat();
}

/** Fila del screener → MarketQuote. */
export function normalizeIolRow(raw: unknown, session: MarketSessionAR): MarketQuote | null {
  const row = raw as {
    instrument?: { symbol?: unknown; market?: unknown };
    quotes?: { last?: unknown; change_percent?: unknown };
    book?: Record<"bid" | "ask", { price?: unknown; size?: unknown } | undefined>;
  } | null;
  const symbol = row?.instrument?.symbol;
  if (typeof symbol !== "string" || !symbol.trim()) return null;
  const bid = toPositiveNumberOrNull(row?.book?.bid?.price);
  const ask = toPositiveNumberOrNull(row?.book?.ask?.price);
  const last = toPositiveNumberOrNull(row?.quotes?.last);
  if (bid === null && ask === null && last === null) return null;
  return {
    ticker: symbol.trim().toUpperCase(),
    bid,
    ask,
    last,
    mid: computeQuoteMid(bid, ask, last, session),
    bidSize: toPositiveNumberOrNull(row?.book?.bid?.size),
    askSize: toPositiveNumberOrNull(row?.book?.ask?.size),
    // El screener no aclara si el volumen es nominal o monto: lo completa data912.
    volume: null,
    pctChange: toFiniteNumberOrNull(row?.quotes?.change_percent),
    operationsCount: null,
    quoteSource: "iol",
    ...computeStaleness(bid, ask, null, null),
  };
}

/**
 * El screener no trae la hora de cada precio, así que un feed congelado llega como si fuera
 * actual. Se detecta por panel: con la rueda abierta, un listado entero sin un solo cambio de
 * punta, tamaño o volumen durante este tiempo no es un mercado quieto. Por especie no se
 * puede: un bono poco operado mantiene las mismas órdenes, vigentes, durante horas.
 */
export const IOL_FROZEN_AFTER_MS = 5 * 60_000;

const panelWatch = new Map<string, { content: string; changedAt: number; seenAt: number }>();

/** Lanza si el panel lleva `IOL_FROZEN_AFTER_MS` sin cambios: la fusión pasa a la fuente siguiente. */
function assertPanelMoving(panel: string, rows: unknown[], nowMs: number): void {
  const content = JSON.stringify(rows);
  const prev = panelWatch.get(panel);
  // Un hueco largo sin mirar (instancia inactiva u otra rueda) no prueba que esté congelado.
  const watched = prev !== undefined && nowMs - prev.seenAt < IOL_FROZEN_AFTER_MS;
  const changedAt = watched && prev.content === content ? prev.changedAt : nowMs;
  panelWatch.set(panel, { content, changedAt, seenAt: nowMs });
  const stillMs = nowMs - changedAt;
  if (stillMs >= IOL_FROZEN_AFTER_MS) {
    throw new Error(`precios congelados hace ${Math.floor(stillMs / 60_000)} min`);
  }
}

/** Reset del estado del módulo (tests). */
export function __resetIolPanelWatch(): void {
  panelWatch.clear();
}

const GROUP_LABEL: Record<IolGroup, string> = { public: "renta fija", corporate: "renta fija", stock: "acciones", cedear: "CEDEARs" };

/** Puntas y último de 24 hs de todos los paneles del grupo. */
export async function fetchIolQuotes(group: IolGroup): Promise<ProviderFetchResult> {
  const isEquity = isEquityGroup(group);
  const panels = (await discoverPanels(isEquity)).filter((p) => p.group === group);
  if (panels.length === 0) throw new Error(`sin paneles de ${GROUP_LABEL[group]}`);
  if (panels.length > MAX_PANELS) {
    console.warn(`[iol] ${panels.length} paneles: se consultan los primeros ${MAX_PANELS}`);
  }
  const used = panels.slice(0, MAX_PANELS);
  const results = await Promise.allSettled(
    used.map(async (p) => {
      const data = await fetchIol(
        "/broker/market-data/screener",
        { country: "AR", asset_type: p.assetType, panel: p.panel, term: TERM["24hs"] },
        isEquity ? EQUITY_QUOTES_TTL_MS : QUOTES_TTL_MS
      );
      const rows: unknown[] = Array.isArray(data) ? data : [];
      // Dos tipos pueden llamar igual a su panel ("todos").
      if (rows.length > 0) assertPanelMoving(`${p.assetType}/${p.panel}`, rows, Date.now());
      return rows;
    })
  );
  const now = new Date();
  const session = isEquity ? getEquitySessionAR(now) : getMarketSessionAR(now);
  const quotes: Record<string, MarketQuote> = {};
  const partialErrors: string[] = [];
  results.forEach((res, i) => {
    if (res.status === "rejected") {
      partialErrors.push(`${used[i].panel}: ${res.reason instanceof Error ? res.reason.message : res.reason}`);
      return;
    }
    for (const raw of res.value) {
      const q = normalizeIolRow(raw, session);
      if (q) quotes[q.ticker] = q;
    }
  });
  if (partialErrors.length === used.length) throw new Error(partialErrors[0]);
  return { quotes, partialErrors };
}

function parseLevels(raw: unknown, best: "highest" | "lowest"): OrderBookLevel[] {
  if (!Array.isArray(raw)) return [];
  const levels: OrderBookLevel[] = [];
  for (const row of raw as Array<{ price?: unknown; size?: unknown } | null>) {
    const price = toPositiveNumberOrNull(row?.price);
    const size = toPositiveNumberOrNull(row?.size);
    if (price !== null && size !== null) levels.push({ price, size });
  }
  levels.sort((a, b) => (best === "highest" ? b.price - a.price : a.price - b.price));
  return levels.slice(0, 5);
}

/** Libro de hasta 5 puntas. null si la especie no es del catálogo o no tiene puntas en ese plazo. */
export async function fetchIolBook(
  ticker: string,
  settlement: "CI" | "24hs"
): Promise<PrimaryOrderBook | null> {
  if (!BOOK_TICKERS.has(ticker)) return null;
  const data = (await fetchIol(
    `/broker/market-data/${ticker}/depth`,
    { market: "BCBA", term: TERM[settlement] },
    DEPTH_TTL_MS
  )) as { bids?: unknown; asks?: unknown; last_updated?: unknown } | null;
  const bids = parseLevels(data?.bids, "highest");
  const asks = parseLevels(data?.asks, "lowest");
  if (bids.length === 0 && asks.length === 0) return null;
  return {
    ticker,
    primarySymbol: formatPrimarySymbol(ticker, settlement),
    settlement,
    requestedSettlement: settlement,
    source: "iol_live",
    updatedAt:
      typeof data?.last_updated === "string" && data.last_updated
        ? data.last_updated
        : new Date().toISOString(),
    last: null,
    bids,
    asks,
    note: `Profundidad de hasta 5 puntas vía IOL (${settlement}).`,
  };
}
