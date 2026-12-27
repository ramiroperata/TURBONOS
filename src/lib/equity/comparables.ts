/**
 * Los balances de todas las acciones cubiertas, para compararlas en una sola pantalla. Va en una respuesta sola y
 * chica: de cada empresa, el último balance y el de un año antes. Módulo de servidor, sin red.
 */
import { COMPARABILITY_NOTES } from "@/data/equity/comparability_notes";
import type { ComparableCompany, ComparablesResponse } from "@/engine/equity/comparables";
import type { FundamentalPoint, Fundamentals } from "@/engine/equity/fundamentals";
import { yearBefore } from "@/engine/issuerCredit";
import { assetInfo } from "@/lib/portfolio/assetInfo";
import { BANK_INDICATORS, bankIndicatorsOf } from "./bankIndicators";
import { STOCK_LISTINGS } from "./catalog";
import { EQUITY_FINANCIALS_METADATA, fundamentalsOf } from "./fundamentals";

/** La tabla no muestra el detalle de solvencia ni de bancos. */
const slim = (point: FundamentalPoint): FundamentalPoint => ({ ...point, detail: undefined, capitalizedSince: undefined });

/** El de un año antes va aunque esté en otra moneda: así se puede decir por qué no se compara. */
const lastYear = ({ points, latest, ...rest }: Fundamentals): Fundamentals => ({
  ...rest,
  points: latest ? points.filter((p) => p === latest || p.closeISO === yearBefore(latest.closeISO)).map(slim) : [],
  latest: latest && slim(latest),
});

export function comparableCompanies(): ComparableCompany[] {
  return STOCK_LISTINGS.flatMap(({ ticker, company, model, nominalValue }): ComparableCompany[] => {
    const accounts = nominalValue === null ? null : fundamentalsOf(ticker);
    if (nominalValue === null || !accounts?.latest) return [];
    const info = assetInfo("stock", ticker);
    const month = bankIndicatorsOf(ticker)?.latest;
    const note = COMPARABILITY_NOTES[ticker];
    return [
      {
        symbol: ticker,
        name: info?.name ?? company,
        sector: info?.sector ?? null,
        model,
        nominalValue,
        accounts: lastYear(accounts),
        bank: month ? { month: month.month, irregularPct: month.irregularPct, coveragePct: month.coveragePct } : null,
        note: note ? { text: note.text, source: note.source } : null,
      },
    ];
  });
}

export function comparablesResponse(): ComparablesResponse {
  const companies = comparableCompanies();
  // Con bancos de meses distintos no hay un sistema contra el que ponerlos a todos.
  const months = new Set(companies.flatMap(({ bank }) => bank?.month ?? []));
  const system = months.size === 1 ? BANK_INDICATORS.system.find((m) => months.has(m.month)) : undefined;
  const { source, ipcSource } = EQUITY_FINANCIALS_METADATA;
  return {
    companies,
    bankSystem: system ? { month: system.month, irregularPct: system.irregularPct, coveragePct: system.coveragePct } : null,
    sources: { filings: source, ipc: ipcSource, bank: BANK_INDICATORS._metadata.url },
  };
}
