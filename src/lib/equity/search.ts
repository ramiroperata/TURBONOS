import { STOCK_LISTINGS } from "@/lib/equity/catalog";
import assetInfoData from "@/data/portfolio/asset_info.json";

export interface EquitySearchItem {
  symbol: string;
  name: string;
  section: "panel" | "cedears";
  keywords: string;
}

const ADR = new Map(STOCK_LISTINGS.map((s) => [s.ticker, s.adr?.symbol ?? ""]));

const items = (
  table: Record<string, { name: string; sector?: string }>,
  section: EquitySearchItem["section"],
  kind: string
): EquitySearchItem[] =>
  Object.entries(table).map(([symbol, { name, sector }]) => ({
    symbol,
    name,
    section,
    keywords: [kind, sector, section === "panel" ? ADR.get(symbol) : ""].filter(Boolean).join(" "),
  }));

let cached: EquitySearchItem[] | null = null;

/** Todos los papeles que se pueden buscar por código, empresa, sector o símbolo del ADR. */
export const equitySearchItems = (): readonly EquitySearchItem[] =>
  (cached ??= [
    ...items(assetInfoData.stocks, "panel", "accion"),
    ...items(assetInfoData.cedears, "cedears", "cedear"),
  ]);
