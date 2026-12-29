/**
 * Resuelve emisor, grupo económico, región y grupo de estrés para cualquier activo
 * usado en la Radiografía de cartera. Reutiliza los catálogos existentes de bonos,
 * ONs, acciones, grupos económicos y presets de Investigación.
 */
import bondsCatalogData from "@/data/bonds_catalog.json";
import corporateCatalogData from "@/data/corporate_bonds_catalog.json";
import { presetAsset } from "@/data/research/presets";
import type { XrayAssetMeta } from "@/engine/research/xray";
import { assetInfo, corporateInfo } from "@/lib/portfolio/assetInfo";
import { groupOf as ownershipGroupOf } from "@/lib/portfolio/ownership";
import type { ResearchAssetId } from "@/types/research";
import type { BondCatalogItem, CorporateBondItem } from "@/types/turbonos";
import { groupOf as researchGroupOf, symbolOf } from "./lab";

const SOVEREIGN_ISSUER = "Estado Nacional / BCRA";

const sovereignTickers = new Set<string>();
for (const b of (bondsCatalogData as { bonds: BondCatalogItem[] }).bonds) {
  sovereignTickers.add(b.ticker.toUpperCase());
  if (b.tickerMEP) sovereignTickers.add(b.tickerMEP.toUpperCase());
  if (b.tickerCCL) sovereignTickers.add(b.tickerCCL.toUpperCase());
}

const corporateBySpecies = new Map<string, string>();
for (const b of (corporateCatalogData as { bonds: CorporateBondItem[] }).bonds) {
  corporateBySpecies.set(b.ticker.toUpperCase(), b.issuer);
  if (b.tickerMEP) corporateBySpecies.set(b.tickerMEP.toUpperCase(), b.issuer);
  if (b.tickerCCL) corporateBySpecies.set(b.tickerCCL.toUpperCase(), b.issuer);
}

/** Mapa de ADRs argentinos en Yahoo al nombre canónico del emisor local / groups.json. */
const AR_ADR_ISSUERS: Record<string, string> = {
  GGAL: "Grupo Financiero Galicia",
  BMA: "Banco Macro",
  BBAR: "BBVA Argentina",
  SUPV: "Grupo Supervielle",
  YPF: "YPF",
  PAM: "Pampa Energía",
  TGS: "Transportadora de Gas del Sur",
  CEPU: "Central Puerto",
  VIST: "Vista Energy",
  TEO: "Telecom Argentina",
  LOMA: "Loma Negra",
  CRESY: "Cresud",
  IRS: "IRSA",
  CAAP: "Corporación América Airports",
  EDN: "Edenor",
  MELI: "MercadoLibre",
  GLOB: "Globant",
  ARCO: "Arcos Dorados",
};

function resolveEconomicGroup(issuer: string | null): string | null {
  if (!issuer) return null;
  return ownershipGroupOf(issuer) ?? issuer;
}

export function xrayAssetMetadata(id: ResearchAssetId): XrayAssetMeta {
  const stressGroup = researchGroupOf(id);
  const symbol = symbolOf(id).toUpperCase();

  if (id.startsWith("turbonos:bonds:")) {
    if (sovereignTickers.has(symbol)) {
      return {
        stressGroup: stressGroup ?? "argentina",
        issuer: SOVEREIGN_ISSUER,
        economicGroup: SOVEREIGN_ISSUER,
        region: "argentina",
      };
    }
    const issuer = corporateInfo(symbol)?.issuer ?? corporateBySpecies.get(symbol) ?? null;
    return {
      stressGroup: stressGroup ?? "argentina",
      issuer,
      economicGroup: resolveEconomicGroup(issuer),
      region: "argentina",
    };
  }

  if (id.startsWith("turbonos:stocks:")) {
    const info = assetInfo("stock", symbol);
    const issuer = info?.name ?? AR_ADR_ISSUERS[symbol] ?? null;
    return {
      stressGroup: stressGroup ?? "argentina",
      issuer,
      economicGroup: resolveEconomicGroup(issuer),
      region: "argentina",
    };
  }

  if (id.startsWith("turbonos:cedears:")) {
    const info = assetInfo("cedear", symbol);
    const isArg = info?.country === "Argentina" || Object.hasOwn(AR_ADR_ISSUERS, symbol);
    const issuer = AR_ADR_ISSUERS[symbol] ?? info?.name ?? null;
    return {
      stressGroup,
      issuer,
      economicGroup: isArg ? resolveEconomicGroup(issuer) : null,
      region: isArg ? "argentina" : info?.country ? "global" : "unknown",
    };
  }

  if (Object.hasOwn(AR_ADR_ISSUERS, symbol)) {
    const issuer = AR_ADR_ISSUERS[symbol];
    return {
      stressGroup: stressGroup ?? "argentina",
      issuer,
      economicGroup: resolveEconomicGroup(issuer),
      region: "argentina",
    };
  }

  const preset = presetAsset(id);
  if (preset) {
    const isArg = preset.category === "ar_adr" || preset.category === "ar_bond";
    return {
      stressGroup,
      issuer: preset.name,
      economicGroup: isArg ? resolveEconomicGroup(preset.name) : null,
      region: isArg ? "argentina" : "global",
    };
  }

  return {
    stressGroup,
    issuer: symbol || null,
    economicGroup: null,
    region: stressGroup === "argentina" ? "argentina" : stressGroup ? "global" : "unknown",
  };
}
