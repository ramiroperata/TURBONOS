import { sharesOutstandingM, type Fundamentals, type ShareCount } from "@/engine/equity/fundamentals";
import type { UsAccounts } from "@/engine/equity/usAccounts";
import { sharesFactor } from "./cedears";

/** Las acciones de cada balance, llevadas a acciones de hoy: ni un split ni una capitalización diluyen a nadie. */
export function localShareCounts({ points }: Fundamentals, nominalValue: number | null): ShareCount[] {
  return points.map(({ closeISO, capital, capitalizedSince = 1 }) => {
    const shares = nominalValue === null ? null : sharesOutstandingM(capital, nominalValue);
    return { closeISO, sharesM: shares === null ? null : shares * capitalizedSince };
  });
}

/** `cedear` es la especie en pesos, que es como están cargados los splits de afuera. */
export const usShareCounts = ({ shares }: UsAccounts, cedear: string, todayISO: string): ShareCount[] =>
  shares.map(({ closeISO, shares: filed, sharesAsOfISO }) => ({
    closeISO,
    sharesM: filed === null ? null : filed * sharesFactor(cedear, sharesAsOfISO ?? closeISO, todayISO),
  }));
