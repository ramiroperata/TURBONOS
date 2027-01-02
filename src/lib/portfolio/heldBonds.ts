import { formatNumberAR } from "@/lib/format";
import type { BookHolding } from "@/types/portfolio";
import type { BondCatalogItem, CalculatorSpecies } from "@/types/turbonos";

/** Un bono u ON que está en la cartera, con lo que hay de cada especie. */
export interface HeldBond {
  ticker: string;
  lots: Array<{ species: CalculatorSpecies; quantity: number }>;
}

/** Por código de cualquiera de sus especies: AL30, AL30D y AL30C llevan al mismo bono. */
export type HeldBonds = ReadonlyMap<string, HeldBond>;

export const NO_HELD_BONDS: HeldBonds = new Map();

/** Los bonos y ONs abiertos del libro. Las acciones, los fondos y el efectivo no entran. */
export function heldBondsOf(holdings: readonly BookHolding[], bonds: readonly BondCatalogItem[]): HeldBonds {
  const byTicker = new Map<string, HeldBond>();
  for (const { symbol, species, quantity } of holdings) {
    if (species === null || quantity <= 0) continue;
    const held = byTicker.get(symbol) ?? { ticker: symbol, lots: [] };
    held.lots.push({ species, quantity });
    byTicker.set(symbol, held);
  }
  const out = new Map(byTicker);
  for (const bond of bonds) {
    const held = byTicker.get(bond.ticker);
    if (!held) continue;
    for (const alias of [bond.tickerMEP, bond.tickerCCL]) if (alias) out.set(alias, held);
  }
  return out;
}

/** Cuáles de estos códigos se tienen, en el mismo orden y sin repetir el bono. */
export const heldAmong = (held: HeldBonds, tickers: readonly string[]): HeldBond[] => [
  ...new Set(tickers.flatMap((t) => held.get(t) ?? [])),
];

/** Los papeles en cartera que nombra un texto, como el de una señal: se marca lo mismo que se lee. */
export const heldInText = (held: HeldBonds, text: string): HeldBond[] => heldAmong(held, text.match(/[A-Z0-9]+/g) ?? []);

const SPECIES_TEXT: Record<CalculatorSpecies, string> = { ars: "en pesos", mep: "en D", ccl: "en C" };

/** "AL30: 10.000 VN en pesos y 5.000 VN en D". */
export const heldText = ({ ticker, lots }: HeldBond): string =>
  `${ticker}: ${lots.map((l) => `${formatNumberAR(l.quantity, 0)} VN ${SPECIES_TEXT[l.species]}`).join(" y ")}`;
