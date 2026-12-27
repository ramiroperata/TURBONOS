import { formatDateAR } from "@/lib/format";
import { projectLegacy, type LegacyPortfolio } from "@/lib/portfolio/eventAdapters";
import { eventName } from "@/lib/portfolio/eventForms";
import type { PortfolioEvent } from "@/types/portfolioV2";

/** Compara lo que había en v1 con lo que quedó en el libro, papel por papel, antes de borrar lo viejo. */

export interface MigrationRow {
  key: string;
  label: string;
  before: number;
  after: number;
  matches: boolean;
}

const CASH_LABEL: Record<string, string> = { ARS: "Pesos", USD: "Dólares" };

/** Con operaciones valen las operaciones; sin ninguna, la tenencia cargada sin fecha. */
function quantities(data: LegacyPortfolio): Map<string, { label: string; quantity: number }> {
  const traded = new Map<string, { label: string; quantity: number }>();
  const move = (key: string, label: string, delta: number) => {
    const held = traded.get(key)?.quantity ?? 0;
    // Vender más de lo que había deja cero, igual que en el libro.
    traded.set(key, { label, quantity: Math.max(0, held + delta) });
  };
  const byDate = <T extends { date: string }>(rows: readonly T[]) => [...rows].sort((a, b) => a.date.localeCompare(b.date));
  for (const t of byDate(data.trades)) move(`${t.ticker}|${t.species}`, `${t.ticker}${t.species === "mep" ? " (D)" : t.species === "ccl" ? " (C)" : ""}`, t.side === "BUY" ? t.nominalVN : -t.nominalVN);
  for (const t of byDate(data.assets.trades)) move(`${t.assetClass}|${t.symbol}`, t.symbol, t.side === "BUY" ? t.quantity : -t.quantity);
  const out = new Map(traded);
  const add = (key: string, label: string, quantity: number) => {
    if (!traded.has(key)) out.set(key, { label, quantity: (out.get(key)?.quantity ?? 0) + quantity });
  };
  for (const p of data.positions) add(`${p.ticker}|${p.species}`, `${p.ticker}${p.species === "mep" ? " (D)" : p.species === "ccl" ? " (C)" : ""}`, p.nominalVN);
  for (const p of data.assets.positions) add(`${p.assetClass}|${p.symbol}`, p.assetClass === "cash" ? (CASH_LABEL[p.symbol] ?? p.symbol) : p.symbol, p.quantity);
  return out;
}

export function compareMigration(before: LegacyPortfolio, events: readonly PortfolioEvent[]): MigrationRow[] {
  // Lo que se cargó o se corrigió después de migrar no es parte de la comparación.
  const migrated = events.filter((ev) => ev.source === "migration_v1" && ev.reversesEventId === null);
  const [was, is] = [quantities(before), quantities(projectLegacy(migrated))];
  return [...new Set([...was.keys(), ...is.keys()])]
    .map((key) => {
      const row = { before: was.get(key)?.quantity ?? 0, after: is.get(key)?.quantity ?? 0 };
      return { key, label: (was.get(key) ?? is.get(key))!.label, ...row, matches: Math.abs(row.before - row.after) < 1e-6 };
    })
    .filter((r) => r.before !== 0 || r.after !== 0)
    .sort((a, b) => Number(a.matches) - Number(b.matches) || a.label.localeCompare(b.label));
}

/** Un nombre legible para lo que las advertencias nombran con su id. */
export function eventNames(ids: readonly string[], events: readonly PortfolioEvent[]): string[] {
  const byId = new Map(events.map((ev) => [ev.id, ev]));
  return ids.map((id) => {
    const ev = byId.get(id);
    if (!ev) return id;
    const what = "instrument" in ev && ev.instrument ? ev.instrument.symbol : eventName(ev);
    return `${what} del ${formatDateAR(ev.tradeDate)}`;
  });
}
