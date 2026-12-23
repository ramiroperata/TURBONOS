import bondsCatalogData from "@/data/bonds_catalog.json";
import { buildBondReaction, type BondReaction } from "@/engine/macro/releaseReaction";
import { fetchBondHistories } from "@/lib/data912History";
import { savedEvents } from "@/lib/macro/releaseCalendar";
import { withRateLimit } from "@/lib/rateLimit";
import type { BondCatalogItem } from "@/types/turbonos";

/** Con Data912 caído, cada lote reintenta tres veces: dos lotes entran en este tiempo. */
export const maxDuration = 60;

/**
 * Los bonos con historia pública larga. Data912 no tiene cierres de Lecaps, TAMAR ni dólar linked; de
 * tasa fija solo está el TO26, que venció en octubre de 2026. Los de dólares van en su especie D, para
 * que el movimiento del MEP no se mezcle.
 */
const REACTION_BONDS: ReadonlyArray<{ ticker: string; feed: string; couponDays?: readonly string[] }> = [
  { ticker: "TO26", feed: "TO26", couponDays: ["04-17", "10-17"] },
  { ticker: "TX28", feed: "TX28" },
  { ticker: "DICP", feed: "DICP" },
  { ticker: "AL30", feed: "AL30D" },
  { ticker: "GD30", feed: "GD30D" },
  { ticker: "GD35", feed: "GD35D" },
  { ticker: "GD41", feed: "GD41D" },
];

export interface MacroReactionsResponse {
  updatedAt: string;
  bonds: BondReaction[];
  /** Bonos que Data912 no devolvió esta vez. */
  missing: string[];
}

const catalog = (bondsCatalogData as unknown as { bonds: BondCatalogItem[] }).bonds;
const couponDaysOf = (ticker: string) => catalog.find((b) => b.ticker === ticker)?.cashflows.map((f) => f.date.slice(5)) ?? [];

async function handleGet(): Promise<Response> {
  const histories = await fetchBondHistories(REACTION_BONDS.map((b) => b.feed));
  const events = savedEvents();
  const bonds = REACTION_BONDS.flatMap(({ ticker, feed, couponDays }) => {
    const input = { closes: histories[feed] ?? [], couponDays: new Set(couponDays ?? couponDaysOf(ticker)) };
    return buildBondReaction(ticker, input, events) ?? [];
  });
  const loaded = new Set(bonds.map((b) => b.ticker));
  const missing = REACTION_BONDS.filter((b) => !loaded.has(b.ticker)).map((b) => b.ticker);
  const body: MacroReactionsResponse = { updatedAt: new Date().toISOString(), bonds, missing };
  return Response.json(body, {
    status: bonds.length > 0 ? 200 : 503,
    headers: {
      "Cache-Control":
        bonds.length === 0
          ? "no-store"
          : missing.length === 0
            ? "public, s-maxage=21600, stale-while-revalidate=86400"
            : "public, s-maxage=300, stale-while-revalidate=300",
    },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "macro-reactions", limit: 30, windowSec: 60 }, handleGet);
