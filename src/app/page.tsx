import remDefaultsData from "@/data/rem_defaults.json";
import bondsCatalogData from "@/data/bonds_catalog.json";
import type { BondCatalogItem, RemDefaults } from "@/types/turbonos";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { TurbonosApp } from "@/components/TurbonosApp";

export default function HomePage() {
  const remDefaults = remDefaultsData as RemDefaults;
  const catalog = bondsCatalogData as BondCatalogItem[];
  const initialValuationDateISO = getTodayBuenosAiresISO();

  return (
    <TurbonosApp
      remDefaults={remDefaults}
      catalog={catalog}
      initialValuationDateISO={initialValuationDateISO}
    />
  );
}
