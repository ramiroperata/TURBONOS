/**
 * Carga del radar corporativo de Cartera (solo servidor).
 *
 * Lee los JSON pesados de balances únicamente en el servidor (`readEquityJson`, `companyFilings`),
 * arma los próximos balances (CNV y SEC) y dividendos verificados locales sin depender de la red,
 * y consulta en paralelo (con concurrencia acotada y degradación parcial por fuente) CNV, SEC y
 * Form 4 insiders para los emisores que el usuario tiene en cartera.
 */
import corporateData from "@/data/corporate_bonds_catalog.json";
import { COMPANIES } from "@/data/credit/issuers";
import { US_COMPANIES } from "@/data/equity/us_companies";
import { nextBalance } from "@/engine/calendar/balanceDeadline";
import { addDays } from "@/engine/calendar/dates";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { nextUsBalance } from "@/engine/equity/nextEvents";
import type { UsFinancialsFile } from "@/engine/equity/usFundamentals";
import { cnvIssuerUrl } from "@/lib/cnvFilings";
import { stockListing } from "@/lib/equity/catalog";
import { insiderCodeOf, issuerOf, paperOfIssuer, usCompanyOf } from "@/lib/equity/companies";
import { loadCnvEventsByCuit } from "@/lib/equity/companyEvents";
import { dividendsOf } from "@/lib/equity/dividends";
import { companyFilings } from "@/lib/equity/fundamentals";
import { readEquityJson } from "@/lib/equity/readEquityJson";
import { formatDateAR, formatMoney } from "@/lib/format";
import { fetchInsiders } from "@/lib/insidersFeed";
import { assetInfo } from "@/lib/portfolio/assetInfo";
import { loadSecFilings, secCompanyPageUrl, type SecFilingsRead } from "@/lib/portfolio/secFilings";
import type {
  CorporateCnvIssuerFeed,
  CorporateInsidersFeed,
  CorporateRadarResponse,
  CorporateRadarSourceState,
  CorporateSecIssuerFeed,
  CorporateSourceStatus,
  CorporateUpcomingItem,
} from "@/types/corporateRadar";
import type { CompanyEventsResponse } from "@/types/equity";
import type { InsidersApiResponse } from "@/types/insiders";

export const MAX_CNV_ISSUERS = 12;
export const MAX_SEC_ISSUERS = 12;
const CNV_CONCURRENCY = 4;
const SEC_CONCURRENCY = 3;
/** Ventana hacia atrás que se pide a la SEC: cubre con margen el selector máximo de 180 días. */
const SEC_LOOKBACK_DAYS = 200;
/** Un ejercicio de 53 semanas corre el cierre una semana: mismo criterio que `nextEvents.ts`. */
const SEC_ESTIMATE_MARGIN_DAYS = 7;

interface CorporateBondRow {
  ticker: string;
  tickerMEP?: string;
  tickerCCL?: string;
  issuer: string;
}

const ON_ISSUER_BY_SYMBOL = new Map<string, string>(
  (corporateData.bonds as readonly CorporateBondRow[]).flatMap((b) =>
    [b.ticker, b.tickerMEP, b.tickerCCL].flatMap((t): Array<[string, string]> =>
      t ? [[t.toUpperCase(), b.issuer]] : []
    )
  )
);

const COMPANY_BY_NAME = new Map(COMPANIES.map((c) => [c.name, c]));
const COMPANY_BY_CUIT = new Map(COMPANIES.map((c) => [c.cuit, c]));
const US_BY_CIK = new Map(US_COMPANIES.map((c) => [c.cik, c]));

interface CnvTarget {
  cuit: string;
  issuerName: string;
  primarySymbol: string;
  symbols: string[];
}

interface SecTarget {
  cik: number;
  issuerName: string;
  underlying: string;
  symbols: string[];
}

export interface CorporateRadarQuery {
  stocks: readonly string[];
  cedears: readonly string[];
  ons: readonly string[];
}

export interface CorporateRadarLoaderDeps {
  todayISO?: string;
  loadCnv?: (cuit: string, symbolKey: string) => Promise<CompanyEventsResponse | null>;
  loadSec?: (cik: number, sinceISO: string) => Promise<SecFilingsRead | null>;
  loadInsiders?: () => Promise<InsidersApiResponse | null>;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

function addSymbol(list: string[], symbol: string) {
  if (!list.includes(symbol)) list.push(symbol);
}

function statusFromResults(
  totalRequested: number,
  succeeded: number,
  anyStored: boolean
): CorporateSourceStatus {
  if (totalRequested === 0) return "skipped";
  if (succeeded === 0) return "error";
  if (succeeded < totalRequested) return "partial";
  return anyStored ? "stored" : "ok";
}

function latestCloseOf(companyName: string): string | null {
  const filings = companyFilings(companyName);
  return filings.reduce<string | null>((max, f) => (!max || f.closeISO > max ? f.closeISO : max), null);
}

/**
 * Resuelve los emisores de la cartera, arma próximos balances/dividendos locales y consulta CNV, SEC e insiders.
 * Nunca lanza por fallas de red de un tercero: reporta el estado por fuente en `sources`.
 */
export async function loadPortfolioCorporateRadar(
  query: CorporateRadarQuery,
  deps: CorporateRadarLoaderDeps = {}
): Promise<CorporateRadarResponse> {
  const todayISO = deps.todayISO ?? getTodayBuenosAiresISO();
  const loadCnv = deps.loadCnv ?? loadCnvEventsByCuit;
  const loadSec = deps.loadSec ?? loadSecFilings;
  const loadInsiders = deps.loadInsiders ?? fetchInsiders;

  const cnvByCuit = new Map<string, CnvTarget>();
  const secByCik = new Map<number, SecTarget>();
  const insiderSymbolsByCode = new Map<string, string[]>();
  const coveredSymbols = new Set<string>();
  const dividendStocks: string[] = [];
  const allRequestedSymbols: string[] = [];

  const registerCnv = (cuit: string, issuerName: string, symbol: string) => {
    coveredSymbols.add(symbol);
    const existing = cnvByCuit.get(cuit);
    if (existing) {
      addSymbol(existing.symbols, symbol);
      return;
    }
    cnvByCuit.set(cuit, { cuit, issuerName, primarySymbol: symbol, symbols: [symbol] });
  };

  const registerSec = (cik: number, issuerName: string, underlying: string, symbol: string) => {
    coveredSymbols.add(symbol);
    const existing = secByCik.get(cik);
    if (existing) {
      addSymbol(existing.symbols, symbol);
      return;
    }
    secByCik.set(cik, { cik, issuerName, underlying, symbols: [symbol] });
  };

  const registerInsider = (code: string, symbol: string) => {
    coveredSymbols.add(symbol);
    const existing = insiderSymbolsByCode.get(code);
    if (existing) {
      addSymbol(existing, symbol);
      return;
    }
    insiderSymbolsByCode.set(code, [symbol]);
  };

  for (const symbol of query.stocks) {
    addSymbol(allRequestedSymbols, symbol);
    const listing = stockListing(symbol);
    const issuer = issuerOf("stocks", symbol);
    if (listing?.cuit) {
      const issuerName = issuer?.name ?? assetInfo("stock", symbol)?.name ?? listing.company;
      registerCnv(listing.cuit, issuerName, symbol);
    }
    const insiderCode = insiderCodeOf("stocks", symbol);
    if (insiderCode) registerInsider(insiderCode, symbol);
    const divInfo = dividendsOf(symbol);
    if (divInfo.notices.length > 0) {
      coveredSymbols.add(symbol);
      addSymbol(dividendStocks, symbol);
    }
  }

  for (const symbol of query.cedears) {
    addSymbol(allRequestedSymbols, symbol);
    const localIssuer = issuerOf("cedears", symbol);
    if (localIssuer?.cuit) {
      registerCnv(localIssuer.cuit, localIssuer.name, symbol);
    }
    const foreign = usCompanyOf("cedears", symbol);
    if (foreign) {
      registerSec(foreign.cik, foreign.name, foreign.symbol, symbol);
    }
    const insiderCode = insiderCodeOf("cedears", symbol);
    if (insiderCode) registerInsider(insiderCode, symbol);
  }

  for (const symbol of query.ons) {
    addSymbol(allRequestedSymbols, symbol);
    const issuerName = ON_ISSUER_BY_SYMBOL.get(symbol);
    if (!issuerName) continue;
    const company = COMPANY_BY_NAME.get(issuerName);
    if (company?.cuit) {
      registerCnv(company.cuit, company.name, symbol);
    }
    if (company?.cedear) {
      const foreign = usCompanyOf("cedears", company.cedear);
      if (foreign) registerSec(foreign.cik, foreign.name, foreign.symbol, symbol);
    }
    const paper = paperOfIssuer(issuerName);
    if (paper) {
      const insiderCode = insiderCodeOf(paper.list, paper.symbol);
      if (insiderCode) registerInsider(insiderCode, symbol);
    }
  }

  const uncoveredSymbols = allRequestedSymbols.filter((s) => !coveredSymbols.has(s));
  const allCnvTargets = [...cnvByCuit.values()];
  const allSecTargets = [...secByCik.values()];
  const cnvTargets = allCnvTargets.slice(0, MAX_CNV_ISSUERS);
  const secTargets = allSecTargets.slice(0, MAX_SEC_ISSUERS);

  const truncatedSet = new Set<string>();
  for (const t of allCnvTargets.slice(MAX_CNV_ISSUERS)) t.symbols.forEach((s) => truncatedSet.add(s));
  for (const t of allSecTargets.slice(MAX_SEC_ISSUERS)) t.symbols.forEach((s) => truncatedSet.add(s));
  const truncatedSymbols = [...truncatedSet];

  // Próximos balances (CNV y SEC EE.UU.) y dividendos locales verificados: 100% locales, sin red externa.
  const upcoming: CorporateUpcomingItem[] = [];

  for (const target of allCnvTargets) {
    const company = COMPANY_BY_CUIT.get(target.cuit);
    if (!company) continue;
    const latestClose = latestCloseOf(company.name);
    if (!latestClose) continue;
    const due = nextBalance(latestClose, company.fiscalYearEndMonth);
    upcoming.push({
      id: `bal-cnv-${target.cuit}-${due.closeISO}`,
      kind: "balance",
      date: due.dueISO,
      closeISO: due.closeISO,
      issuerName: company.name,
      symbols: [...target.symbols],
      source: "CNV",
      isLate: todayISO > due.dueISO,
      isEstimated: false,
      detail: `Cierre ${formatDateAR(due.closeISO)} · plazo RG CNV 1115/2026`,
      url: cnvIssuerUrl(target.cuit, latestClose),
    });
  }

  const hasUsTargets = allSecTargets.some((t) => US_BY_CIK.has(t.cik));
  if (hasUsTargets) {
    const usFile = readEquityJson<UsFinancialsFile>("us_financials.json");
    for (const target of allSecTargets) {
      const usCompany = US_BY_CIK.get(target.cik);
      if (!usCompany) continue;
      const filed = usFile.companies[usCompany.symbol];
      const last = filed?.at(-1);
      const sameQuarter = filed?.at(-4);
      if (!last || !sameQuarter) continue;
      if (Date.parse(last.closeISO) - Date.parse(sameQuarter.closeISO) >= 300 * 86_400_000) continue;
      const due = nextUsBalance(sameQuarter);
      const formLabel = sameQuarter.form === "10-K" ? "10-K" : "10-Q";
      upcoming.push({
        id: `bal-sec-${target.cik}-${due.closeISO}`,
        kind: "balance",
        date: due.dueISO,
        closeISO: due.closeISO,
        issuerName: usCompany.name,
        symbols: [...target.symbols],
        source: "SEC",
        isLate: todayISO > addDays(due.dueISO, SEC_ESTIMATE_MARGIN_DAYS),
        isEstimated: true,
        detail: `Cierre ${formatDateAR(due.closeISO)} · ${formLabel} estimado (plazo SEC)`,
        url: secCompanyPageUrl(target.cik),
      });
    }
  }

  for (const symbol of dividendStocks) {
    const info = dividendsOf(symbol);
    const issuerName = issuerOf("stocks", symbol)?.name ?? assetInfo("stock", symbol)?.name ?? symbol;
    for (const notice of info.notices) {
      const amountText =
        notice.amountPerShare !== null
          ? `${formatMoney(notice.amountPerShare, notice.currency, false, 2)} por acción${notice.kind === "in_kind" ? " (en especie)" : ""}`
          : null;
      if (notice.exDate && notice.exDateVerified && notice.exDate >= todayISO) {
        upcoming.push({
          id: `div-ex-${symbol}-${notice.id}`,
          kind: "dividend_ex",
          date: notice.exDate,
          closeISO: null,
          issuerName,
          symbols: [symbol],
          source: "CNV",
          isLate: false,
          isEstimated: false,
          detail: amountText,
          url: notice.url,
        });
      }
      if (notice.paymentDate && notice.paymentDate >= todayISO) {
        upcoming.push({
          id: `div-pay-${symbol}-${notice.id}`,
          kind: "dividend_payment",
          date: notice.paymentDate,
          closeISO: null,
          issuerName,
          symbols: [symbol],
          source: "CNV",
          isLate: false,
          isEstimated: false,
          detail: amountText,
          url: notice.url,
        });
      }
    }
  }

  upcoming.sort((a, b) => {
    if (a.isLate !== b.isLate) return a.isLate ? -1 : 1;
    return a.date.localeCompare(b.date) || a.issuerName.localeCompare(b.issuerName);
  });

  // Consultas externas en paralelo con degradación parcial por fuente.
  const secSinceISO = addDays(todayISO, -SEC_LOOKBACK_DAYS);
  const symbolsByCode = Object.fromEntries(insiderSymbolsByCode.entries());
  const wantsInsiders = insiderSymbolsByCode.size > 0;

  const [cnvResults, secResults, insidersRes] = await Promise.all([
    mapWithConcurrency(cnvTargets, CNV_CONCURRENCY, async (target) => ({
      target,
      data: await loadCnv(target.cuit, target.primarySymbol),
    })),
    mapWithConcurrency(secTargets, SEC_CONCURRENCY, async (target) => ({
      target,
      data: await loadSec(target.cik, secSinceISO),
    })),
    wantsInsiders ? loadInsiders().catch(() => null) : Promise.resolve(null),
  ]);

  const cnv: CorporateCnvIssuerFeed[] = [];
  const cnvFailed: string[] = [];
  let cnvAnyStored = false;
  for (const { target, data } of cnvResults) {
    if (!data) {
      cnvFailed.push(target.issuerName);
      continue;
    }
    if (data.isStored) cnvAnyStored = true;
    cnv.push({
      cuit: target.cuit,
      issuerName: target.issuerName,
      symbols: target.symbols,
      sinceISO: data.sinceISO,
      readAt: data.readAt,
      isStored: data.isStored,
      url: data.url,
      events: data.events,
    });
  }

  const sec: CorporateSecIssuerFeed[] = [];
  const secFailed: string[] = [];
  let secAnyStored = false;
  for (const { target, data } of secResults) {
    if (!data) {
      secFailed.push(target.issuerName);
      continue;
    }
    if (data.isStored) secAnyStored = true;
    sec.push({
      cik: target.cik,
      issuerName: target.issuerName,
      underlying: target.underlying,
      symbols: target.symbols,
      readAt: data.readAt,
      isStored: data.isStored,
      url: data.url,
      filings: data.filings,
    });
  }

  let insiders: CorporateInsidersFeed | null = null;
  let insidersState: CorporateRadarSourceState;
  if (!wantsInsiders) {
    insidersState = { status: "skipped", failed: [] };
  } else if (!insidersRes) {
    insidersState = { status: "error", failed: [...insiderSymbolsByCode.keys()] };
  } else {
    const isStored = insidersRes.source === "guardado";
    insiders = {
      generatedAt: insidersRes.generatedAt,
      windowStart: insidersRes.windowStart,
      windowEnd: insidersRes.windowEnd,
      isStored,
      trades: insidersRes.trades.filter((t) => insiderSymbolsByCode.has(t.ticker)),
      symbolsByCode,
    };
    insidersState = { status: isStored ? "stored" : "ok", failed: [] };
  }

  const requestedIssuers = new Set([
    ...allCnvTargets.map((t) => `cuit:${t.cuit}`),
    ...allSecTargets.map((t) => `cik:${t.cik}`),
    ...insiderSymbolsByCode.keys(),
  ]).size;

  return {
    todayISO,
    readAt: new Date().toISOString(),
    requestedIssuers,
    truncatedSymbols,
    uncoveredSymbols,
    upcoming,
    cnv,
    sec,
    insiders,
    sources: {
      cnv: {
        status: statusFromResults(cnvTargets.length, cnv.length, cnvAnyStored),
        failed: cnvFailed,
      },
      sec: {
        status: statusFromResults(secTargets.length, sec.length, secAnyStored),
        failed: secFailed,
      },
      insiders: insidersState,
    },
  };
}
