/**
 * Arbitraje de Estructura de Capital (Acción vs Obligaciones Negociables del mismo emisor).
 *
 * Cruza los múltiplos y rendimientos del equity (`ScreenerRow`) contra la TIR en dólares de las ONs
 * del mismo emisor (`CorporateBondRow`), midiendo el Equity Risk Premium (ERP) implícito por empresa
 * sobre Earnings Yield, FCF Yield y Dividend Yield.
 *
 * Módulo puro: sin React, Next, red ni variables de entorno.
 */
import type { CorporateBondRow, UsdYieldConvention } from "@/types/turbonos";
import type { EquityList } from "@/types/equity";
import { bondYieldPct } from "./bondYields";
import type { FundamentalBase } from "./fundamentals";
import type { ScreenerRow } from "./screener";

export interface CapitalStructureRow {
  issuer: string;
  list: EquityList;
  symbol: string;
  name: string;
  sector: string | null;
  base: FundamentalBase | null;
  /** Cantidad de ONs del emisor con TIR válida. */
  bondCount: number;
  /** Ticker de la ON de referencia (la más operada o la de TIR mediana). */
  refBondTicker: string;
  refBondLaw: "NY" | "ARG";
  refBondMaturity: string;
  refBondDuration: number | null;
  refBondGSpreadBps: number | null;
  /** TIR en USD de la ON de referencia según la convención elegida (`sa` o `tea`), en %. */
  onYtmRefPct: number;
  onYtmLowPct: number;
  onYtmHighPct: number;
  /** Earnings Yield (100 / P/E), en %. */
  earningsYieldPct: number | null;
  /** FCF Yield (FCF 12m / EV o Market Cap según `screener.ts`), en %. */
  fcfYieldPct: number | null;
  dividendYieldPct: number | null;
  evEbitda: number | null;
  netDebtToEbitda: number | null;
  marketCapUsdM: number | null;
  /** Equity Risk Premium por ganancias: Earnings Yield − TIR ON, en pp. */
  erpEarningsPp: number | null;
  /** Equity Risk Premium por caja libre: FCF Yield − TIR ON, en pp. */
  erpFcfPp: number | null;
  /** Brecha dividendo vs cupón/TIR de deuda senior: Dividend Yield − TIR ON, en pp. */
  divVsOnPp: number | null;
  /** Etiquetas descriptivas objetivas (sin recomendaciones). */
  tags: string[];
  /** true cuando el balance ajusta en ARS (rendimientos reales) mientras la ON rinde en USD nominal. */
  isRealArsVsUsdNote: boolean;
}

export interface CapitalStructureDashboard {
  convention: UsdYieldConvention;
  rows: CapitalStructureRow[];
  medianOnYtmPct: number | null;
  medianErpEarningsPp: number | null;
  medianErpFcfPp: number | null;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function buildCapitalStructureDashboard(input: {
  bondRows: readonly CorporateBondRow[];
  screenerRows: readonly ScreenerRow[];
  convention: UsdYieldConvention;
  /** Mapea el nombre de emisor de la ON a su papel cotizante (`stocks:YPFD`, `cedears:VIST`, etc.). */
  paperOfIssuer: (issuer: string) => { list: EquityList; symbol: string } | null;
}): CapitalStructureDashboard {
  const { bondRows, screenerRows, convention, paperOfIssuer } = input;

  const screenerByKey = new Map(screenerRows.map((r) => [r.key, r]));
  const bondsByIssuer = new Map<string, Array<{ row: CorporateBondRow; ytm: number }>>();

  for (const row of bondRows) {
    const ytm = bondYieldPct(row, convention);
    if (ytm === null || !Number.isFinite(ytm)) continue;
    const issuer = row.item.issuer;
    const arr = bondsByIssuer.get(issuer) ?? [];
    arr.push({ row, ytm });
    bondsByIssuer.set(issuer, arr);
  }

  const rows: CapitalStructureRow[] = [];
  for (const [issuer, pricedBonds] of bondsByIssuer.entries()) {
    const paper = paperOfIssuer(issuer);
    if (!paper) continue;
    const key = `${paper.list}:${paper.symbol}`;
    const eq = screenerByKey.get(key);
    if (!eq) continue;

    // ON de referencia: la de mayor volumen operado; si ninguna trae volumen, la más cercana a la TIR mediana.
    const ytms = pricedBonds.map((b) => b.ytm);
    const medYtm = median(ytms)!;
    const sortedByVolume = [...pricedBonds].sort((a, b) => {
      const av = a.row.volumeArsM ?? -1;
      const bv = b.row.volumeArsM ?? -1;
      if (bv !== av) return bv - av;
      return Math.abs(a.ytm - medYtm) - Math.abs(b.ytm - medYtm);
    });
    const ref = sortedByVolume[0];

    const pe = eq.metrics.pe.value;
    const earningsYieldPct = pe !== null && Number.isFinite(pe) && pe > 0 ? 100 / pe : null;
    const fcfYieldPct = eq.metrics.fcfYield.value;
    const dividendYieldPct = eq.metrics.dividendYield.value;
    const evEbitda = eq.metrics.evEbitda.value;
    const netDebtToEbitda = eq.metrics.netDebtToEbitda.value;

    const erpEarningsPp = earningsYieldPct !== null ? earningsYieldPct - ref.ytm : null;
    const erpFcfPp = fcfYieldPct !== null ? fcfYieldPct - ref.ytm : null;
    const divVsOnPp = dividendYieldPct !== null ? dividendYieldPct - ref.ytm : null;

    const tags: string[] = [];
    if (erpFcfPp !== null && erpFcfPp < 0) tags.push("ON rinde más que FCF");
    else if (erpFcfPp !== null && erpFcfPp >= 3) tags.push("ERP FCF ≥ +3 pp");
    if (erpEarningsPp !== null && erpEarningsPp < 0) tags.push("ON rinde más que E/P");
    if (netDebtToEbitda !== null && netDebtToEbitda >= 3) tags.push("Deuda/EBITDA ≥ 3x");
    if (netDebtToEbitda !== null && netDebtToEbitda < 0) tags.push("Caja neta");

    rows.push({
      issuer,
      list: paper.list,
      symbol: paper.symbol,
      name: eq.paper.name,
      sector: eq.paper.sector,
      base: eq.base,
      bondCount: pricedBonds.length,
      refBondTicker: ref.row.displayTicker,
      refBondLaw: ref.row.item.law,
      refBondMaturity: ref.row.item.maturityDate,
      refBondDuration: ref.row.modifiedDuration,
      refBondGSpreadBps: ref.row.spreadOverUstBps,
      onYtmRefPct: ref.ytm,
      onYtmLowPct: Math.min(...ytms),
      onYtmHighPct: Math.max(...ytms),
      earningsYieldPct,
      fcfYieldPct,
      dividendYieldPct,
      evEbitda,
      netDebtToEbitda,
      marketCapUsdM: eq.metrics.marketCap.value,
      erpEarningsPp,
      erpFcfPp,
      divVsOnPp,
      tags,
      isRealArsVsUsdNote: eq.base === "ARS",
    });
  }

  // Ordenar por mayor ERP de FCF (o Earnings Yield si falta FCF)
  rows.sort((a, b) => {
    const as = a.erpFcfPp ?? a.erpEarningsPp ?? -Infinity;
    const bs = b.erpFcfPp ?? b.erpEarningsPp ?? -Infinity;
    return bs - as;
  });

  return {
    convention,
    rows,
    medianOnYtmPct: median(rows.map((r) => r.onYtmRefPct)),
    medianErpEarningsPp: median(rows.flatMap((r) => (r.erpEarningsPp !== null ? [r.erpEarningsPp] : []))),
    medianErpFcfPp: median(rows.flatMap((r) => (r.erpFcfPp !== null ? [r.erpFcfPp] : []))),
  };
}
