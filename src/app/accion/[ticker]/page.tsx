import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EquityPageClient } from "@/components/equity/EquityPageClient";
import assetInfoData from "@/data/portfolio/asset_info.json";
import bondsCatalogData from "@/data/bonds_catalog.json";
import corporateCatalogData from "@/data/corporate_bonds_catalog.json";
import { bondCclReferences } from "@/engine/analyticsEngine";
import { STOCK_LISTINGS } from "@/lib/equity/catalog";
import { issuerOf } from "@/lib/equity/companies";
import { assetInfo } from "@/lib/portfolio/assetInfo";
import type { EquityList } from "@/types/equity";
import type { BondsCatalogFile, CorporateBondItem, CorporateBondsFile } from "@/types/turbonos";

interface Paper {
  list: EquityList;
  symbol: string;
}

const PAPERS: readonly Paper[] = [
  ...STOCK_LISTINGS.map((s): Paper => ({ list: "stocks", symbol: s.ticker })),
  ...Object.keys(assetInfoData.cedears).map((symbol): Paper => ({ list: "cedears", symbol })),
];

/** Los bonos que dan el dólar de la app: sin precios, la cuenta solo dice cuáles son. */
const FX_TICKERS = new Set<string>(bondCclReferences({}, 0).map((r) => r.ticker));
const FX_BONDS = (bondsCatalogData as BondsCatalogFile).bonds.filter((b) => FX_TICKERS.has(b.ticker));

/** Las ONs de la empresa, para mostrar su TIR en la ficha: van solo las suyas, no el catálogo. */
function issuerBondsOf({ list, symbol }: Paper): CorporateBondItem[] {
  const issuer = issuerOf(list, symbol);
  return issuer ? (corporateCatalogData as CorporateBondsFile).bonds.filter((b) => b.issuer === issuer.name) : [];
}

const plain = (symbol: string) => symbol.replace(".", "");

/** TGSUD es TGSU2 y GOGLD es GOOGL: BYMA abrevia a cuatro letras para sumar la D o la C. */
function isAbbreviation(short: string, full: string): boolean {
  if (short.length !== 4 || full.length !== 5 || full[0] !== short[0]) return false;
  let at = 0;
  for (const letter of full) if (letter === short[at]) at += 1;
  return at === short.length;
}

/**
 * El papel de un enlace, también en minúsculas o por su especie en dólares (GGALD, GGALC). Si puede ser más de
 * uno no elige: BAC es la especie cable de Boeing y también el código del Bank of America en Nueva York.
 */
function findPaper(raw: string): Paper | null {
  let asked: string;
  try {
    asked = decodeURIComponent(raw).trim().toUpperCase();
  } catch {
    return null;
  }
  const exact = PAPERS.find((p) => p.symbol === asked);
  if (exact) return exact;
  const stem = /[DC]$/.test(asked) ? plain(asked.slice(0, -1)) : null;
  const matches = PAPERS.filter(({ symbol }) => plain(symbol) === plain(asked) || plain(symbol) === stem);
  const found = matches.length > 0 || stem === null ? matches : PAPERS.filter(({ symbol }) => isAbbreviation(stem, symbol));
  return found.length === 1 ? found[0] : null;
}

const nameOf = ({ list, symbol }: Paper) => assetInfo(list === "stocks" ? "stock" : "cedear", symbol)?.name ?? symbol;

/** Las acciones locales se arman en el build; los CEDEARs, la primera vez que alguien los abre. */
export const generateStaticParams = (): Array<{ ticker: string }> => STOCK_LISTINGS.map((s) => ({ ticker: s.ticker }));

export async function generateMetadata({ params }: PageProps<"/accion/[ticker]">): Promise<Metadata> {
  const paper = findPaper((await params).ticker);
  if (!paper) return { title: "Papel no encontrado | TURBONOS" };
  const name = nameOf(paper);
  return {
    title: `${paper.symbol}, ${name} | TURBONOS`,
    description: `${name} (${paper.symbol}), ${paper.list === "stocks" ? "acción argentina" : "CEDEAR"}: precio, retornos en pesos, MEP, CCL y descontada la inflación, historia y liquidez${paper.list === "stocks" ? ", y lo que informó en la CNV" : ""}.`,
  };
}

export default async function EquityPage({ params }: PageProps<"/accion/[ticker]">) {
  const paper = findPaper((await params).ticker);
  if (!paper) notFound();
  return <EquityPageClient key={paper.symbol} symbol={paper.symbol} list={paper.list} fxBonds={FX_BONDS} issuerBonds={issuerBondsOf(paper)} />;
}
