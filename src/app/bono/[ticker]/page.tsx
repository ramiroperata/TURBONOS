import type { Metadata } from "next";
import { notFound } from "next/navigation";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { getLatestSessionISO } from "@/lib/calendarAR";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  CalculatorSpecies,
  RemDefaults,
} from "@/types/turbonos";
import { BondDetailPageClient } from "@/components/BondDetailPageClient";

const catalogFile = bondsCatalogData as BondsCatalogFile;
const remDefaults = remDefaultsData as RemDefaults;

function findBondByParam(
  bonds: BondCatalogItem[],
  rawTicker: string
): { bond: BondCatalogItem; initialSpecies: CalculatorSpecies } | null {
  const norm = decodeURIComponent(rawTicker).trim().toUpperCase();
  for (const bond of bonds) {
    const isUsdBond = bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";
    if (bond.ticker.toUpperCase() === norm) {
      return { bond, initialSpecies: isUsdBond ? (bond.tickerCCL ? "ccl" : "mep") : "ars" };
    }
    if (bond.tickerMEP && bond.tickerMEP.toUpperCase() === norm) {
      return { bond, initialSpecies: "mep" };
    }
    if (bond.tickerCCL && bond.tickerCCL.toUpperCase() === norm) {
      return { bond, initialSpecies: "ccl" };
    }
  }
  return null;
}

export function generateStaticParams(): Array<{ ticker: string }> {
  return catalogFile.bonds.map((b) => ({ ticker: b.ticker }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ ticker: string }>;
}): Promise<Metadata> {
  const { ticker } = await params;
  const match = findBondByParam(catalogFile.bonds, ticker);
  if (!match) {
    return { title: "Bono no encontrado | TURBONOS" };
  }
  const displayTicker =
    match.initialSpecies === "ccl"
      ? (match.bond.tickerCCL ?? match.bond.ticker)
      : match.initialSpecies === "mep"
        ? (match.bond.tickerMEP ?? match.bond.ticker)
        : match.bond.ticker;

  return {
    title: `${displayTicker} — Calculadora y Análisis | TURBONOS`,
    description: `${match.bond.name}. Calculadora bidireccional Precio/TIR, sensibilidad, convexidad, reinversión, horizon return y flujos proyectados.`,
  };
}

export default async function BondDetailPage({
  params,
}: {
  params: Promise<{ ticker: string }>;
}) {
  const { ticker } = await params;
  const match = findBondByParam(catalogFile.bonds, ticker);
  if (!match) {
    notFound();
  }

  return (
    <BondDetailPageClient
      initialTicker={match.bond.ticker}
      initialSpecies={match.initialSpecies}
      remDefaults={remDefaults}
      catalog={catalogFile.bonds}
      initialValuationDateISO={getLatestSessionISO(new Date())}
    />
  );
}
