import type {
  BondCatalogItem,
  CorporateBondItem,
  MarketQuote,
  ProvincialBondItem,
  UncatalogedTickerInfo,
} from "@/types/turbonos";

/**
 * Detecta tickers activos en los feeds (con volumen u operaciones reales hoy)
 * que todavía no figuran en el catálogo de bonos, provinciales ni ONs.
 * Ignora variantes de especie D/C/O/X/Z cuyo ticker base ya está catalogado.
 */
export function detectUncatalogedActiveTickers(params: {
  quotes: Record<string, MarketQuote>;
  feedByTicker?: Record<string, "arg_bonds" | "arg_notes" | "bymadata">;
  catalog: BondCatalogItem[];
  provinciales?: ProvincialBondItem[];
  corporates?: CorporateBondItem[];
  limit?: number;
}): UncatalogedTickerInfo[] {
  const {
    quotes,
    feedByTicker = {},
    catalog,
    provinciales = [],
    corporates = [],
    limit = 12,
  } = params;

  const known = new Set<string>();
  const addKnown = (tk?: string) => {
    if (!tk) return;
    const upper = tk.trim().toUpperCase();
    if (!upper) return;
    known.add(upper);
    known.add(`${upper}D`);
    known.add(`${upper}C`);
    known.add(`${upper}O`);
    known.add(`${upper}X`);
    known.add(`${upper}Z`);
  };

  for (const b of catalog) {
    addKnown(b.ticker);
    addKnown(b.tickerMEP);
    addKnown(b.tickerCCL);
  }
  for (const p of provinciales) {
    addKnown(p.ticker);
    addKnown(p.tickerMEP);
    addKnown(p.tickerCCL);
  }
  for (const c of corporates) {
    addKnown(c.ticker);
    addKnown(c.tickerMEP);
    addKnown(c.tickerCCL);
  }

  const found: UncatalogedTickerInfo[] = [];

  for (const [rawTk, q] of Object.entries(quotes)) {
    const tk = rawTk.trim().toUpperCase();
    if (!tk || tk.length < 4 || tk.length > 7) continue;
    if (known.has(tk)) continue;

    // Ignorar especies D/C si el ticker base ya es conocido
    if ((tk.endsWith("D") || tk.endsWith("C") || tk.endsWith("Z")) && known.has(tk.slice(0, -1))) {
      continue;
    }
    // Excluir tickers puramente numéricos o con caracteres raros
    if (!/^[A-Z0-9]+$/.test(tk)) continue;
    // Priorizar instrumentos soberanos / Tesoro / letras (evitar especies C/D sueltas de terceros)
    if (tk.endsWith("C") && tk.length >= 5) continue;

    const hasActivity = (q.volume ?? 0) > 0 || (q.operationsCount ?? 0) > 0;
    const hasPrice = (q.last ?? q.mid ?? q.ask ?? q.bid ?? 0) > 0;
    if (!hasActivity || !hasPrice) continue;

    found.push({
      ticker: tk,
      last: q.last,
      bid: q.bid,
      ask: q.ask,
      volume: q.volume ?? null,
      operationsCount: q.operationsCount ?? null,
      feed: feedByTicker[tk] ?? (q.quoteSource === "bymadata" ? "bymadata" : "arg_bonds"),
    });
  }

  found.sort((a, b) => {
    const diffVol = (b.volume ?? 0) - (a.volume ?? 0);
    if (diffVol !== 0) return diffVol;
    return (b.operationsCount ?? 0) - (a.operationsCount ?? 0);
  });

  return found.slice(0, limit);
}
