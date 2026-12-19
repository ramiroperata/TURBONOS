import type {
  MarketQuote,
  OrderBookLevel,
  PrimaryOrderBook,
} from "@/types/turbonos";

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
    source: "primary_live",
    updatedAt: new Date().toISOString(),
    last,
    bids,
    asks,
    note: `Profundidad de hasta 5 puntas vía Primary (${settlement}).`,
  };
}

export function buildData912FallbackBook(
  ticker: string,
  settlement: "CI" | "24hs",
  quote: MarketQuote | null
): PrimaryOrderBook {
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
    source: "data912_l1",
    updatedAt: new Date().toISOString(),
    last: quote?.last ?? null,
    bids,
    asks,
    note: `Mostrando punta L1 desde Data912. Configurá PRIMARY_API_URL / PRIMARY_USERNAME / PRIMARY_PASSWORD o un bridge pyRofex para habilitar 5 puntas (${settlement}).`,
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
