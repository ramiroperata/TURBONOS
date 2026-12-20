import type {
  MarketQuote,
  OrderBookLevel,
  PrimaryOrderBook,
} from "@/types/turbonos";

/**
 * Ticker de BYMA válido para consultar (AL30, AL30D, S16A7, TY30P…). Las rutas
 * públicas rechazan lo demás antes de golpear a Primary/BYMA/Data912.
 */
export function normalizeTickerParam(raw: string | null | undefined): string | null {
  const t = (raw ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{2,12}$/.test(t) ? t : null;
}

export function formatPrimarySymbol(
  ticker: string,
  settlement: "CI" | "24hs"
): string {
  return `MERV - XMEV - ${ticker.trim().toUpperCase()} - ${settlement}`;
}

interface RawPrimaryLevel {
  price?: number | string;
  size?: number | string;
}

interface RawPrimaryMarketData {
  BI?: RawPrimaryLevel[];
  OF?: RawPrimaryLevel[];
  LA?: { price?: number | string } | null;
}

export interface RawPrimaryBookResponse {
  marketData?: RawPrimaryMarketData;
}

function normalizeLevels(raw: RawPrimaryLevel[] | undefined): OrderBookLevel[] {
  if (!Array.isArray(raw)) return [];
  const levels: OrderBookLevel[] = [];
  for (const row of raw.slice(0, 5)) {
    const price = Number(row?.price);
    const size = Number(row?.size);
    if (Number.isFinite(price) && price > 0 && Number.isFinite(size) && size >= 0) {
      levels.push({ price, size });
    }
  }
  return levels;
}

export function normalizePrimaryRestBook(
  ticker: string,
  settlement: "CI" | "24hs",
  raw: RawPrimaryBookResponse
): PrimaryOrderBook {
  const md = raw?.marketData;
  const bids = normalizeLevels(md?.BI);
  const asks = normalizeLevels(md?.OF);
  const lastNum = Number(md?.LA?.price);
  const last = Number.isFinite(lastNum) && lastNum > 0 ? lastNum : null;

  return {
    ticker: ticker.toUpperCase(),
    primarySymbol: formatPrimarySymbol(ticker, settlement),
    settlement,
    requestedSettlement: settlement,
    source: "primary_live",
    updatedAt: new Date().toISOString(),
    last,
    bids,
    asks,
    note: `Profundidad de hasta 5 puntas vía Primary (${settlement}).`,
  };
}

/**
 * Libro L1 de respaldo con Data912. Data912 publica solo la rueda de 24 hs: si se
 * pidió CI, el libro se rotula como 24hs (requestedSettlement = CI) para que la UI
 * no presente puntas de 24 hs como si fueran de contado inmediato.
 */
export function buildData912FallbackBook(
  ticker: string,
  requestedSettlement: "CI" | "24hs",
  quote: MarketQuote | null
): PrimaryOrderBook {
  const settlement = "24hs" as const;
  const bids: OrderBookLevel[] =
    quote?.bid !== null && quote?.bid !== undefined && quote.bid > 0
      ? [{ price: quote.bid, size: quote.bidSize ?? 0 }]
      : [];
  const asks: OrderBookLevel[] =
    quote?.ask !== null && quote?.ask !== undefined && quote.ask > 0
      ? [{ price: quote.ask, size: quote.askSize ?? 0 }]
      : [];

  return {
    ticker: ticker.toUpperCase(),
    primarySymbol: formatPrimarySymbol(ticker, settlement),
    settlement,
    requestedSettlement,
    source: "data912_l1",
    updatedAt: new Date().toISOString(),
    last: quote?.last ?? null,
    bids,
    asks,
    note:
      requestedSettlement === "CI"
        ? "Data912 solo publica la rueda de 24 hs: no hay puntas CI sin Primary. Configurá PRIMARY_API_URL / PRIMARY_USERNAME / PRIMARY_PASSWORD o un bridge pyRofex."
        : "Mostrando punta L1 (24 hs) desde Data912. Configurá PRIMARY_API_URL / PRIMARY_USERNAME / PRIMARY_PASSWORD o un bridge pyRofex para habilitar 5 puntas.",
  };
}

export function generatePyRofexBridgeSnippet(
  tickers: string[],
  settlement: "CI" | "24hs"
): string {
  const clean = tickers.length > 0 ? tickers : ["AL30D", "GD30D", "S16A7"];
  const symbols = clean.map((t) => `"${formatPrimarySymbol(t, settlement)}"`).join(", ");
  return `import asyncio, json, os, pyRofex, websockets

pyRofex.initialize(
    user=os.environ["PRIMARY_USER"],
    password=os.environ["PRIMARY_PASS"],
    account=os.environ["PRIMARY_ACCOUNT"],
    environment=pyRofex.Environment.REMARKET,  # o LIVE
)

SYMBOLS = [${symbols}]
ENTRIES = [pyRofex.MarketDataEntry.BIDS, pyRofex.MarketDataEntry.OFFERS, pyRofex.MarketDataEntry.LAST]

async def stream(ws):
    def on_md(msg):
        asyncio.create_task(ws.send(json.dumps(msg)))
    pyRofex.init_websocket_connection(market_data_handler=on_md)
    pyRofex.market_data_subscription(tickers=SYMBOLS, entries=ENTRIES, depth=5)
    await ws.wait_closed()

async def main():
    async with websockets.serve(stream, "127.0.0.1", 8765):
        await asyncio.Future()

asyncio.run(main())`;
}
