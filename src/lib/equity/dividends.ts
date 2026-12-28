import dividendsData from "@/data/equity/dividends.json";
import type { DividendGap, DividendNotice, DividendsFile } from "@/types/equityData";

/** Lo que pagó una acción local, según la CNV. */
export interface CompanyDividends {
  notices: DividendNotice[];
  gaps: DividendGap[];
  /** Desde cuándo se leyeron los avisos y hasta cuándo. */
  sinceISO: string;
  updatedISO: string;
}

const DIVIDENDS = dividendsData as DividendsFile;

export const dividendsOf = (symbol: string): CompanyDividends => ({
  notices: DIVIDENDS.dividends[symbol] ?? [],
  gaps: DIVIDENDS.gaps[symbol] ?? [],
  sinceISO: DIVIDENDS._metadata.sinceISO,
  updatedISO: DIVIDENDS._metadata.updatedISO,
});
