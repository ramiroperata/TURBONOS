/**
 * Radar corporativo de las tenencias en cartera: decodificación de filings SEC (8-K, balances y participaciones)
 * y agregación pura de próximos balances/dividendos, hechos relevantes CNV e insiders Form 4 filtrados a los
 * emisores que el usuario tiene en acciones, CEDEARs y ONs. Sin red, sin React y sin recomendaciones.
 */
import { addDays, daysBetween } from "@/engine/calendar/dates";
import { filingUrl } from "@/lib/equity/secFacts";
import type {
  CorporateRadarResponse,
  CorporateUpcomingItem,
  SecFilingItem,
} from "@/types/corporateRadar";
import type { BookHolding } from "@/types/portfolio";

export const TRACKED_SEC_FORMS: ReadonlySet<string> = new Set([
  "8-K",
  "8-K/A",
  "10-Q",
  "10-Q/A",
  "10-K",
  "10-K/A",
  "20-F",
  "20-F/A",
  "40-F",
  "40-F/A",
  "6-K",
  "6-K/A",
  "DEF 14A",
  "SC 13D",
  "SC 13D/A",
  "SC 13G",
  "SC 13G/A",
]);

/** Diccionario oficial de códigos de ítems del formulario 8-K de la SEC. */
export const SEC_8K_ITEM_LABELS: Readonly<Record<string, string>> = {
  "1.01": "Acuerdo material",
  "1.02": "Fin de acuerdo material",
  "1.03": "Concurso o quiebra",
  "1.05": "Incidente de ciberseguridad",
  "2.01": "Compra o venta de activos",
  "2.02": "Resultados y situación financiera",
  "2.03": "Nueva obligación financiera",
  "2.04": "Aceleración de deuda",
  "2.05": "Costos de salida o reestructuración",
  "2.06": "Deterioro de activos",
  "3.01": "Aviso de desliste",
  "3.02": "Emisión no registrada de acciones",
  "3.03": "Cambio en derechos de títulos",
  "4.01": "Cambio de auditor",
  "4.02": "Reexpresión de estados contables",
  "5.01": "Cambio de control",
  "5.02": "Cambio de directores o ejecutivos",
  "5.03": "Cambio de estatuto o cierre fiscal",
  "5.07": "Votación de accionistas",
  "7.01": "Divulgación Reg FD",
  "8.01": "Otros hechos",
  "9.01": "Estados financieros y anexos",
};

/** Etiquetas descriptivas en español para cada formulario seguido de la SEC. */
export const SEC_FORM_LABELS: Readonly<Record<string, string>> = {
  "8-K": "Hecho relevante (8-K)",
  "8-K/A": "Hecho relevante (8-K) · enmienda",
  "10-Q": "Balance trimestral (10-Q)",
  "10-Q/A": "Balance trimestral (10-Q) · enmienda",
  "10-K": "Balance anual (10-K)",
  "10-K/A": "Balance anual (10-K) · enmienda",
  "20-F": "Balance anual emisora extranjera (20-F)",
  "20-F/A": "Balance anual emisora extranjera (20-F) · enmienda",
  "40-F": "Balance anual emisora canadiense (40-F)",
  "40-F/A": "Balance anual emisora canadiense (40-F) · enmienda",
  "6-K": "Comunicado de emisora extranjera (6-K)",
  "6-K/A": "Comunicado de emisora extranjera (6-K) · enmienda",
  "DEF 14A": "Convocatoria a asamblea (DEF 14A)",
  "SC 13D": "Participación relevante activa >5% (SC 13D)",
  "SC 13D/A": "Participación relevante activa >5% (SC 13D) · enmienda",
  "SC 13G": "Participación relevante >5% (SC 13G)",
  "SC 13G/A": "Participación relevante >5% (SC 13G) · enmienda",
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isIsoDate = (value: unknown): value is string =>
  typeof value === "string" && ISO_DATE_RE.test(value);

/** Normaliza los códigos de ítem de un 8-K (pueden llegar como array o string separado por comas). */
function normalizeItems(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of list) {
    if (typeof entry !== "string") continue;
    for (const part of entry.split(",")) {
      const code = part.trim();
      if (!code || seen.has(code)) continue;
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

/** Traduce los códigos de ítem de un 8-K a texto legible en español; omite 9.01 si hay otros ítems. */
export function decodeSec8kItems(items: readonly string[], fallbackDesc?: string): string {
  const normalized = normalizeItems(items);
  if (normalized.length > 0) {
    const substantive = normalized.filter((code) => code !== "9.01");
    const chosen = substantive.length > 0 ? substantive : normalized;
    return chosen.map((code) => SEC_8K_ITEM_LABELS[code] ?? `Ítem ${code}`).join(" · ");
  }
  const cleanFallback = fallbackDesc?.trim() ?? "";
  if (cleanFallback && !/^(?:FORM\s+)?8-K(?:\/A)?$/i.test(cleanFallback)) {
    return cleanFallback;
  }
  return "Hecho relevante (8-K)";
}

/**
 * Extrae las presentaciones recientes relevantes de `data.sec.gov/submissions/CIK*.json`.
 * Lanza error si la respuesta no tiene el formato esperado (no confundir caída/cambio con lista vacía).
 */
export function parseSecFilings(
  json: unknown,
  cik: number,
  sinceISO: string,
  maxItems = 25
): SecFilingItem[] {
  if (!isRecord(json) || !isRecord(json.filings) || !isRecord(json.filings.recent)) {
    throw new Error("la respuesta de la SEC no trae presentaciones recientes");
  }
  const recent = json.filings.recent;
  const forms = recent.form;
  const filingDates = recent.filingDate;
  const accessions = recent.accessionNumber;
  if (!Array.isArray(forms) || !Array.isArray(filingDates) || !Array.isArray(accessions)) {
    throw new Error("la respuesta de la SEC no trae presentaciones recientes");
  }

  const reportDates = Array.isArray(recent.reportDate) ? recent.reportDate : [];
  const primaryDocs = Array.isArray(recent.primaryDocument) ? recent.primaryDocument : [];
  const primaryDescs = Array.isArray(recent.primaryDocDescription) ? recent.primaryDocDescription : [];
  const rawItemsList = Array.isArray(recent.items) ? recent.items : [];

  const byAccession = new Map<string, SecFilingItem>();
  const len = Math.min(forms.length, filingDates.length, accessions.length);
  for (let i = 0; i < len; i++) {
    const form = typeof forms[i] === "string" ? forms[i].trim().toUpperCase() : "";
    const filedDate = filingDates[i];
    const accession = typeof accessions[i] === "string" ? accessions[i].trim() : "";
    if (!TRACKED_SEC_FORMS.has(form) || !isIsoDate(filedDate) || filedDate < sinceISO || !accession) {
      continue;
    }
    if (byAccession.has(accession)) continue;

    const reportDate = isIsoDate(reportDates[i]) ? reportDates[i] : null;
    const primaryDoc = typeof primaryDocs[i] === "string" ? primaryDocs[i].trim() : undefined;
    const primaryDesc = typeof primaryDescs[i] === "string" ? primaryDescs[i].trim() : "";
    const items = form === "8-K" || form === "8-K/A" ? normalizeItems(rawItemsList[i]) : [];

    let summary: string;
    if (form === "8-K" || form === "8-K/A") {
      summary = decodeSec8kItems(items, primaryDesc);
      if (form === "8-K/A") summary = `${summary} (enmienda)`;
    } else if (form === "6-K" || form === "6-K/A") {
      const base = SEC_FORM_LABELS[form];
      const extra = primaryDesc && !/^(?:FORM\s+)?6-K(?:\/A)?$/i.test(primaryDesc) ? ` · ${primaryDesc}` : "";
      summary = `${base}${extra}`;
    } else {
      summary = SEC_FORM_LABELS[form] ?? form;
    }

    byAccession.set(accession, {
      accession,
      form,
      filedDate,
      reportDate,
      items,
      summary,
      url: filingUrl(cik, accession, primaryDoc),
    });
  }

  return [...byAccession.values()]
    .sort((a, b) => b.filedDate.localeCompare(a.filedDate) || b.accession.localeCompare(a.accession))
    .slice(0, maxItems);
}

// ---------------------------------------------------------------------------
// Agregación de la cartera
// ---------------------------------------------------------------------------

export interface EnrichedUpcomingItem extends CorporateUpcomingItem {
  /** Días corridos desde `todayISO` hasta `date`. Negativo si ya venció. */
  daysUntil: number;
  /** Peso agregado en % de las tenencias del emisor. null si ninguna tiene precio. */
  weightPct: number | null;
}

export type CorporateFeedChannel = "cnv" | "sec" | "insiders";

interface CorporateFeedBase {
  id: string;
  channel: CorporateFeedChannel;
  date: string;
  time: string | null;
  issuerName: string;
  symbols: string[];
  weightPct: number | null;
  url: string;
  isStored: boolean;
}

export interface CorporateCnvFeedItem extends CorporateFeedBase {
  channel: "cnv";
  kind: "cnv_fact" | "cnv_dividend" | "cnv_meeting";
  title: string;
  category: string | null;
}

export interface CorporateSecFeedItem extends CorporateFeedBase {
  channel: "sec";
  kind: "sec_filing";
  form: string;
  items: string[];
  title: string;
  reportDate: string | null;
  underlying: string;
}

export interface CorporateInsiderFeedItem extends CorporateFeedBase {
  channel: "insiders";
  kind: "insider";
  side: "COMPRA" | "VENTA";
  person: string;
  roles: string[];
  shares: number;
  price: number;
  priceCurrency: "USD" | "ARS";
  valueUsd: number | null;
  securityKind: "ADR" | "ACCION";
  isSuspect: boolean;
  isPlanned: boolean;
  isAmended: boolean;
  filingDate: string;
}

export type CorporateFeedItem = CorporateCnvFeedItem | CorporateSecFeedItem | CorporateInsiderFeedItem;

export interface CorporateRadarCounts {
  upcoming: number;
  upcomingBalances: number;
  upcomingDividends: number;
  lateBalances: number;
  cnv: number;
  sec: number;
  insiders: number;
  insidersBuys: number;
  insidersSells: number;
  totalFeed: number;
}

export interface PortfolioCorporateRadarInput {
  holdings: readonly BookHolding[];
  data: CorporateRadarResponse | null;
  todayISO: string;
  /** Ventana hacia atrás en días para hechos CNV, filings SEC e insiders (30, 90 o 180). */
  lookbackDays: number;
  /** Ventana hacia adelante para próximos balances y dividendos (default 120). */
  upcomingDays?: number;
}

export interface PortfolioCorporateRadarResult {
  hasCorporateHoldings: boolean;
  upcoming: EnrichedUpcomingItem[];
  feed: CorporateFeedItem[];
  counts: CorporateRadarCounts;
  nextUpcoming: EnrichedUpcomingItem | null;
  /** Peso total en % de tenencias corporativas cubiertas por al menos una fuente. null si falta algún precio. */
  coveredWeightPct: number | null;
}

const isCorporateHolding = (h: BookHolding) =>
  (h.holdingClass === "stock" || h.holdingClass === "cedear" || h.holdingClass === "on") &&
  (h.quantity > 0 || h.valueArs > 0);

function matchHoldings(symbols: readonly string[], holdings: readonly BookHolding[]): { symbols: string[]; weightPct: number | null } {
  const symbolSet = new Set(symbols);
  const matching = holdings.filter((h) => symbolSet.has(h.symbol));
  if (matching.length === 0) return { symbols: [...new Set(symbols)], weightPct: null };
  const dedupedSymbols = [
    ...new Set([...matching].sort((a, b) => b.valueArs - a.valueArs).map((h) => h.symbol)),
  ];
  const anyPriced = matching.some((h) => h.valueArs > 0);
  return {
    symbols: dedupedSymbols,
    weightPct: anyPriced ? matching.reduce((sum, h) => sum + h.weightPct, 0) : null,
  };
}

/**
 * Combina las tenencias corporativas de la cartera con la respuesta del radar del servidor.
 * Unifica el peso entre acción, CEDEAR y ONs de un mismo emisor.
 */
export function buildPortfolioCorporateRadar({
  holdings,
  data,
  todayISO,
  lookbackDays,
  upcomingDays = 120,
}: PortfolioCorporateRadarInput): PortfolioCorporateRadarResult {
  const corporateHoldings = holdings.filter(isCorporateHolding);
  const hasCorporateHoldings = corporateHoldings.length > 0;

  if (!hasCorporateHoldings || !data) {
    return {
      hasCorporateHoldings,
      upcoming: [],
      feed: [],
      counts: {
        upcoming: 0,
        upcomingBalances: 0,
        upcomingDividends: 0,
        lateBalances: 0,
        cnv: 0,
        sec: 0,
        insiders: 0,
        insidersBuys: 0,
        insidersSells: 0,
        totalFeed: 0,
      },
      nextUpcoming: null,
      coveredWeightPct: null,
    };
  }

  const upcomingUntilISO = addDays(todayISO, upcomingDays);
  const sinceISO = addDays(todayISO, -lookbackDays);

  const upcoming: EnrichedUpcomingItem[] = data.upcoming
    .filter((u) => u.isLate || (u.date >= todayISO && u.date <= upcomingUntilISO))
    .map((u) => {
      const matched = matchHoldings(u.symbols, corporateHoldings);
      return {
        ...u,
        symbols: matched.symbols,
        weightPct: matched.weightPct,
        daysUntil: daysBetween(todayISO, u.date),
      };
    })
    .sort((a, b) => {
      if (a.isLate !== b.isLate) return a.isLate ? -1 : 1;
      return a.date.localeCompare(b.date) || (b.weightPct ?? -1) - (a.weightPct ?? -1);
    });

  const cnvItems: CorporateCnvFeedItem[] = data.cnv.flatMap((issuer) => {
    const matched = matchHoldings(issuer.symbols, corporateHoldings);
    return issuer.events
      .filter((e) => e.date >= sinceISO)
      .map((e): CorporateCnvFeedItem => ({
        id: `cnv-${issuer.cuit}-${e.id}`,
        channel: "cnv",
        kind: e.kind === "dividend" ? "cnv_dividend" : e.kind === "meeting" ? "cnv_meeting" : "cnv_fact",
        date: e.date,
        time: e.time,
        issuerName: issuer.issuerName,
        symbols: matched.symbols,
        weightPct: matched.weightPct,
        title: e.title ?? "Hecho relevante sin título",
        category: e.category,
        url: e.url,
        isStored: issuer.isStored,
      }));
  });

  const secItems: CorporateSecFeedItem[] = data.sec.flatMap((issuer) => {
    const matched = matchHoldings(issuer.symbols, corporateHoldings);
    return issuer.filings
      .filter((f) => f.filedDate >= sinceISO)
      .map((f): CorporateSecFeedItem => ({
        id: `sec-${issuer.cik}-${f.accession}`,
        channel: "sec",
        kind: "sec_filing",
        date: f.filedDate,
        time: null,
        issuerName: issuer.issuerName,
        underlying: issuer.underlying,
        symbols: matched.symbols,
        weightPct: matched.weightPct,
        form: f.form,
        items: f.items,
        title: f.summary,
        reportDate: f.reportDate,
        url: f.url,
        isStored: issuer.isStored,
      }));
  });

  const insiderItems: CorporateInsiderFeedItem[] = data.insiders
    ? data.insiders.trades
        .filter((t) => t.tradeDate >= sinceISO)
        .flatMap((t): CorporateInsiderFeedItem[] => {
          const rawSymbols = data.insiders!.symbolsByCode[t.ticker] ?? [];
          if (rawSymbols.length === 0) return [];
          const matched = matchHoldings(rawSymbols, corporateHoldings);
          return [
            {
              id: `insider-${t.id}`,
              channel: "insiders",
              kind: "insider",
              date: t.tradeDate,
              time: null,
              filingDate: t.filingDate,
              issuerName: t.company,
              symbols: matched.symbols,
              weightPct: matched.weightPct,
              side: t.side,
              person: t.person,
              roles: t.roles,
              shares: t.shares,
              price: t.price,
              priceCurrency: t.priceCurrency,
              valueUsd: t.valueUsd,
              securityKind: t.securityKind,
              isSuspect: t.isSuspect,
              isPlanned: t.isPlanned,
              isAmended: t.isAmended,
              url: t.secUrl,
              isStored: data.insiders!.isStored,
            },
          ];
        })
    : [];

  const feed: CorporateFeedItem[] = [...cnvItems, ...secItems, ...insiderItems].sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      (b.time ?? "00:00").localeCompare(a.time ?? "00:00") ||
      (b.weightPct ?? -1) - (a.weightPct ?? -1)
  );

  const uncoveredSet = new Set(data.uncoveredSymbols);
  const coveredHoldings = corporateHoldings.filter((h) => !uncoveredSet.has(h.symbol));
  const anyUnpriced = corporateHoldings.some((h) => !(h.valueArs > 0));
  const coveredWeightPct =
    corporateHoldings.length === 0 || anyUnpriced
      ? null
      : coveredHoldings.reduce((sum, h) => sum + h.weightPct, 0);

  const nextOnTime = upcoming.find((u) => !u.isLate && u.daysUntil >= 0) ?? null;
  const nextUpcoming = nextOnTime ?? upcoming[0] ?? null;

  return {
    hasCorporateHoldings: true,
    upcoming,
    feed,
    counts: {
      upcoming: upcoming.length,
      upcomingBalances: upcoming.filter((u) => u.kind === "balance").length,
      upcomingDividends: upcoming.filter((u) => u.kind !== "balance").length,
      lateBalances: upcoming.filter((u) => u.kind === "balance" && u.isLate).length,
      cnv: cnvItems.length,
      sec: secItems.length,
      insiders: insiderItems.length,
      insidersBuys: insiderItems.filter((t) => t.side === "COMPRA").length,
      insidersSells: insiderItems.filter((t) => t.side === "VENTA").length,
      totalFeed: feed.length,
    },
    nextUpcoming,
    coveredWeightPct,
  };
}
