import maturedData from "@/data/matured_bonds.json";
import { corporateBondsWithSchedule } from "@/lib/corporateBonds";
import type { BondCatalogItem, MaturedBondsFile } from "@/types/turbonos";

/**
 * Bonos y ONs que ya vencieron y salieron del catálogo. No cotizan ni entran en las curvas: los usa Cartera, porque
 * lo que se cobró de un bono no puede depender de que siga en la lista de los que se operan.
 */
export const MATURED_BONDS_FILE = maturedData as unknown as MaturedBondsFile;

export const MATURED_PORTFOLIO_CATALOG: BondCatalogItem[] = [
  ...MATURED_BONDS_FILE.bonds,
  ...corporateBondsWithSchedule(MATURED_BONDS_FILE.corporate),
];
