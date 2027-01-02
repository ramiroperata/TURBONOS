import { cleanRationale } from "@/engine/portfolio/rationale";
import type { CashMode } from "@/engine/portfolio/returnSeries";
import { isValidIsoDate } from "@/lib/isoDate";
import type { PortfolioRepositorySnapshot } from "@/lib/portfolio/repository";
import type { Account, ImportBatch, PortfolioEvent, Portfolio } from "@/types/portfolioV2";

/**
 * Lee el libro v2 de un respaldo. Un evento ilegible se descarta y se avisa, pero nunca se arregla solo: un
 * importe inventado cambiaría la caja sin que nadie lo note.
 */

/** Si la caja de una cartera entra en la cuenta. Es lo único de `config` que viaja en un respaldo. */
const CASH_MODE_PREFIX = "cash_mode:";
export const cashModeKey = (portfolioId: string): string => `${CASH_MODE_PREFIX}${portfolioId}`;
const CASH_MODES: readonly unknown[] = ["full", "invested_only"] satisfies CashMode[];

/** De la configuración, solo el modo de caja de esas carteras: ni cachés ni la copia de la migración. */
export function backupConfig(raw: unknown, portfolios: readonly Portfolio[]): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  return Object.fromEntries(
    portfolios.flatMap((p) => {
      const key = cashModeKey(p.id);
      return CASH_MODES.includes(raw[key]) ? [[key, raw[key]]] : [];
    })
  );
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPositive = (v: unknown) => isNumber(v) && v > 0;
const isNumberOrNull = (v: unknown) => v === null || isNumber(v);
const isInstant = (v: unknown) => isText(v) && !Number.isNaN(Date.parse(v));
const CURRENCIES = ["ARS", "USD_MEP", "USD_CCL", "USD_EXT"];
const isCurrency = (v: unknown) => CURRENCIES.includes(v as string);
const BASES = ["ARS", "MEP", "CCL", "REAL_CER", "REAL_IPC"];
const BROKERS = ["cocos", "iol", "balanz", "bmb", "ppi", "manual", "other"];

const isInstrument = (v: unknown) =>
  isRecord(v) && isText(v.instrumentId) && isText(v.underlyingId) && isText(v.assetKind) && isText(v.symbol) && isCurrency(v.quoteCurrency) && isCurrency(v.paymentCurrency);
const isLine = (v: unknown) => isRecord(v) && isNumber(v.amount) && v.amount >= 0 && isCurrency(v.currency) && isText(v.kind);
const isFx = (v: unknown) => isRecord(v) && isNumberOrNull(v.mep) && isNumberOrNull(v.ccl) && isNumberOrNull(v.a3500);

const isTrade = (e: Record<string, unknown>) =>
  isInstrument(e.instrument) && isPositive(e.quantity) && isPositive(e.unitPrice) && (e.priceUnit === 1 || e.priceUnit === 100) && isPositive(e.grossAmount);
const isMoney = (e: Record<string, unknown>) => isCurrency(e.cashCurrency) && isPositive(e.amount);

const BODY: Record<PortfolioEvent["type"], ((e: Record<string, unknown>) => boolean) | null> = {
  BUY: isTrade,
  SELL: isTrade,
  DEPOSIT: isMoney,
  WITHDRAWAL: isMoney,
  TRANSFER_IN: (e) => isInstrument(e.instrument) && isPositive(e.quantity) && isNumberOrNull(e.carryCostArs) && isNumberOrNull(e.carryCostUsdMep),
  TRANSFER_OUT: (e) => isInstrument(e.instrument) && isPositive(e.quantity),
  FX_CONVERSION: (e) => isCurrency(e.fromCurrency) && isCurrency(e.toCurrency) && isPositive(e.fromAmount) && isPositive(e.toAmount),
  // Los deduce la app de los nominales y el prospecto: no se guardan ni se restauran.
  COUPON: null,
  AMORTIZATION: null,
  DIVIDEND: (e) => isInstrument(e.instrument) && isNumber(e.grossAmount) && isValidIsoDate(e.paymentDate),
  FEE: (e) => isPositive(e.amount),
  TAX: (e) => isPositive(e.amount),
  SPLIT: (e) => isInstrument(e.instrument) && isPositive(e.factor) && isValidIsoDate(e.effectiveDate),
  CAUCION_OPEN: (e) => isText(e.caucionId) && isPositive(e.principal) && isNumber(e.tnaPct) && isPositive(e.termDays) && isValidIsoDate(e.maturityDate) && isNumber(e.expectedGrossInterest),
  CAUCION_MATURE: (e) => isText(e.caucionId) && isPositive(e.principal) && isNumber(e.grossInterest) && isValidIsoDate(e.realizedDate),
  ADJUST: (e) =>
    (e.instrument === null || isInstrument(e.instrument)) && (e.cashCurrency === null || isCurrency(e.cashCurrency)) && isNumberOrNull(e.quantityDelta) && isNumberOrNull(e.amountDelta),
};

function isEvent(v: unknown): v is PortfolioEvent {
  if (!isRecord(v) || !isText(v.type) || !Object.hasOwn(BODY, v.type)) return false;
  const body = BODY[v.type as PortfolioEvent["type"]];
  return (
    body !== null &&
    isText(v.id) &&
    isText(v.portfolioId) &&
    isText(v.accountId) &&
    isValidIsoDate(v.tradeDate) &&
    isValidIsoDate(v.settlementDate) &&
    isCurrency(v.settlementCurrency) &&
    isFx(v.fxRefs) &&
    Array.isArray(v.fees) &&
    v.fees.every(isLine) &&
    Array.isArray(v.taxes) &&
    v.taxes.every(isLine) &&
    (v.reversesEventId === null || isText(v.reversesEventId)) &&
    isInstant(v.createdAt) &&
    body(v)
  );
}

/** Un motivo ilegible se descarta solo: la operación vale igual. */
function withCleanRationale(ev: PortfolioEvent): PortfolioEvent {
  if (!("rationale" in ev)) return ev;
  const { rationale: raw, ...rest } = ev;
  const rationale = cleanRationale(raw);
  return (rationale ? { ...rest, rationale } : rest) as PortfolioEvent;
}

const isPortfolio = (v: unknown): v is Portfolio =>
  isRecord(v) && isText(v.id) && isText(v.name) && BASES.includes(v.baseCurrency as string) && isInstant(v.createdAt) && (v.archivedAt === null || isInstant(v.archivedAt));
const isAccount = (v: unknown): v is Account =>
  isRecord(v) && isText(v.id) && isText(v.portfolioId) && isText(v.label) && BROKERS.includes(v.broker as string) && isInstant(v.createdAt);

const isBatch = (v: unknown): v is ImportBatch =>
  isRecord(v) && isText(v.id) && isText(v.accountId) && isText(v.adapterId) && isText(v.fileName) && isInstant(v.importedAt) && isNumber(v.rowCount) && (v.revertedAt === null || isInstant(v.revertedAt));

export function readSnapshot(raw: unknown, warnings: string[]): PortfolioRepositorySnapshot | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw) || raw.schemaVersion !== 2 || !Array.isArray(raw.portfolios) || !Array.isArray(raw.accounts) || !Array.isArray(raw.events)) {
    warnings.push("El libro de eventos del respaldo no se puede leer: se usan las listas de operaciones y tenencias.");
    return undefined;
  }
  const portfolios = raw.portfolios.filter(isPortfolio).map((p) => ({ ...p, tags: Array.isArray(p.tags) ? p.tags.filter(isText) : [] }));
  const portfolioIds = new Set(portfolios.map((p) => p.id));
  const accounts = raw.accounts
    .filter(isAccount)
    .filter((a) => portfolioIds.has(a.portfolioId))
    .map((a) => ({ ...a, currencyScope: Array.isArray(a.currencyScope) ? a.currencyScope.filter(isCurrency) : [] }));
  const portfolioOf = new Map(accounts.map((a) => [a.id, a.portfolioId]));
  const events = raw.events.filter(isEvent).filter((e) => portfolioOf.get(e.accountId) === e.portfolioId).map(withCleanRationale);
  const dropped = raw.portfolios.length - portfolios.length + (raw.accounts.length - accounts.length) + (raw.events.length - events.length);
  if (dropped > 0) warnings.push(`Libro de eventos: ${dropped} registro(s) ilegible(s) descartado(s).`);
  const importBatches = (Array.isArray(raw.importBatches) ? raw.importBatches : [])
    .filter(isBatch)
    .filter((b) => portfolioOf.has(b.accountId))
    .map((b) => ({ ...b, fileHash: isText(b.fileHash) ? b.fileHash : "", eventIds: Array.isArray(b.eventIds) ? b.eventIds.filter(isText) : [], warnings: Array.isArray(b.warnings) ? b.warnings.filter(isText) : [] }));
  return { schemaVersion: 2, exportedAt: isText(raw.exportedAt) ? raw.exportedAt : "", portfolios, accounts, events, importBatches, config: backupConfig(raw.config, portfolios) };
}
