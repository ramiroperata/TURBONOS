/**
 * A qué dólar está atada cada tenencia: al oficial, al MEP o al CCL. Sale del contrato del papel, no de la
 * especie en que se compró: un AL30C sigue pagando en la cuenta local. Los CEDEARs no prometen ningún dólar:
 * su precio sigue al CCL, y por eso van en un grupo propio.
 */
import { PROVINCIAL_SUBTYPE } from "@/lib/provincialBonds";
import type { CorporateInfo, ProvincialInfo } from "@/lib/portfolio/assetInfo";
import type { BookHolding } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";

export const DOLLAR_LINK = {
  official: "Dólar oficial",
  officialOrTamar: "Dólar oficial o TAMAR",
  mep: "Dólar MEP",
  ccl: "Dólar CCL",
  cclByPrice: "Dólar CCL por su precio (CEDEARs)",
  pesos: "Ninguno: en pesos",
  stocks: "Ninguno por contrato: acciones argentinas",
  unknown: "En dólares, sin dato de cuál",
  funds: "Fondos en pesos, sin dato de qué tienen",
} as const;

export const DOLLAR_LINK_LABELS: readonly string[] = Object.values(DOLLAR_LINK);
/** Los grupos donde falta un dato. */
export const DOLLAR_LINK_MISSING: ReadonlySet<string> = new Set([DOLLAR_LINK.unknown, DOLLAR_LINK.funds]);

export interface DollarLink {
  label: (typeof DOLLAR_LINK)[keyof typeof DOLLAR_LINK];
  /** Por qué, en una línea. */
  why: string;
}

export interface DollarLinkReference {
  bonds: ReadonlyMap<string, Pick<BondCatalogItem, "type" | "law" | "subType">>;
  corporates: (ticker: string) => CorporateInfo | null;
  provincials: (symbol: string) => ProvincialInfo | null;
  moneyMarketFunds?: ReadonlySet<string>;
}

const PESOS: DollarLink = { label: DOLLAR_LINK.pesos, why: "Paga en pesos, sin ajuste por dólar" };
const OFFICIAL: DollarLink = { label: DOLLAR_LINK.official, why: "Paga en pesos al dólar oficial (A3500)" };
const PLACE_UNKNOWN: DollarLink = { label: DOLLAR_LINK.unknown, why: "Paga en dólares; sin dato de si es en el país o en el exterior" };

const CORPORATE: Record<"AR" | "ABROAD", DollarLink> = {
  AR: { label: DOLLAR_LINK.mep, why: "Paga dólares en el país, según su prospecto" },
  ABROAD: { label: DOLLAR_LINK.ccl, why: "Paga dólares en el exterior, según su prospecto" },
};

const PROVINCIAL: Record<ProvincialInfo["risk"], DollarLink> = { USD: PLACE_UNKNOWN, FLOATING: PESOS, DOLLAR_LINKED: OFFICIAL };

function bondLink(bond: Pick<BondCatalogItem, "type" | "law" | "subType">): DollarLink {
  switch (bond.type) {
    case "FIXED":
    case "CER":
    case "TAMAR":
    case "DUAL_CER_TAMAR":
      return PESOS;
    case "DOLLAR_LINKED":
      return OFFICIAL;
    case "DUAL_TAMAR_DL":
      return { label: DOLLAR_LINK.officialOrTamar, why: "Paga en pesos lo mayor entre el dólar oficial y la TAMAR" };
    case "BOPREAL":
      return { label: DOLLAR_LINK.mep, why: "Paga dólares en el país, por el BCRA" };
    case "HARD_DOLLAR":
      if (bond.subType === PROVINCIAL_SUBTYPE) return PLACE_UNKNOWN;
      return bond.law === "NY"
        ? { label: DOLLAR_LINK.ccl, why: "Global: paga dólares en el exterior" }
        : { label: DOLLAR_LINK.mep, why: "Bonar: paga dólares en el país" };
  }
}

/** null: el papel no está en el catálogo. */
export function dollarLink(h: BookHolding, ref: DollarLinkReference): DollarLink | null {
  switch (h.holdingClass) {
    case "bond": {
      const bond = ref.bonds.get(h.symbol);
      return bond ? bondLink(bond) : null;
    }
    case "on": {
      const paysIn = ref.corporates(h.symbol)?.paysIn;
      return paysIn ? CORPORATE[paysIn] : PLACE_UNKNOWN;
    }
    case "cedear":
      return { label: DOLLAR_LINK.cclByPrice, why: "No lo promete un contrato: su precio sigue al papel del exterior y al CCL" };
    case "stock":
      return { label: DOLLAR_LINK.stocks, why: "No promete ningún dólar: depende de la empresa" };
    case "fci":
      if (h.currency === "USD") return { label: DOLLAR_LINK.unknown, why: "Fondo en dólares; falta qué tiene adentro" };
      return ref.moneyMarketFunds?.has(h.symbol)
        ? { label: DOLLAR_LINK.pesos, why: "Mercado de dinero en pesos" }
        : { label: DOLLAR_LINK.funds, why: "Puede tener papeles atados al dólar; falta qué tiene adentro" };
    case "cash": {
      if (h.currency !== "USD") return { label: DOLLAR_LINK.pesos, why: "Pesos" };
      const isAbroad = h.cashCurrency === "USD_CCL" || h.cashCurrency === "USD_EXT";
      return isAbroad ? { label: DOLLAR_LINK.ccl, why: "Dólares cable o en el exterior" } : { label: DOLLAR_LINK.mep, why: "Dólares en el país" };
    }
    case "other": {
      const provincial = ref.provincials(h.symbol);
      return provincial ? PROVINCIAL[provincial.risk] : null;
    }
  }
}
