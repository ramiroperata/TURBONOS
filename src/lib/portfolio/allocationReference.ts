import type { AllocationReference } from "@/engine/portfolio/allocation";
import type { BondCatalogItem } from "@/types/turbonos";
import { assetInfo, corporateInfo, provincialInfo } from "./assetInfo";
import { groupOf } from "./ownership";

/** Lo que hace falta para ubicar cada papel. Lo usan la composición y las reglas del radar: agrupan igual. */
export const allocationReference = (catalog: readonly BondCatalogItem[], todayISO: string, moneyMarketFunds?: ReadonlySet<string>): AllocationReference => ({
  todayISO,
  bonds: new Map(catalog.map((b) => [b.ticker, b])),
  assets: assetInfo,
  corporates: corporateInfo,
  provincials: provincialInfo,
  groups: groupOf,
  moneyMarketFunds,
});
