import remDefaultsData from "@/data/rem_defaults.json";
import bondsCatalogData from "@/data/bonds_catalog.json";
import type { BondsCatalogFile, RemDefaults } from "@/types/turbonos";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { TurbonosApp } from "@/components/TurbonosApp";

export default function HomePage() {
  const remDefaults = remDefaultsData as RemDefaults;
  const catalogFile = bondsCatalogData as BondsCatalogFile;
  const initialValuationDateISO = getTodayBuenosAiresISO();

  return (
    <TurbonosApp
      remDefaults={remDefaults}
      catalog={catalogFile.bonds}
      initialValuationDateISO={initialValuationDateISO}
    />
  );
}
