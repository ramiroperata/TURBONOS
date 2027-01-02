import { addArgBusinessDays, adjustFollowingBusinessDay, isArgBusinessDay } from "@/lib/calendarAR";
import { newUuidV7, type PortfolioEvent, type SettlementTerm } from "@/types/portfolioV2";

/**
 * Reglas puras del ledger append-only de Cartera v2 (Fase 1, RFC §2.2 y §3.1):
 * liquidación argentina (respetando TRADING_ONLY_DAYS), resolución de eventos activos
 * con reversiones contables, orden determinístico y deduplicación por id / sourceRowHash.
 */

const EVENT_PRIORITY: Readonly<Record<PortfolioEvent["type"], number>> = {
  DEPOSIT: 0,
  TRANSFER_IN: 0,
  FX_CONVERSION: 0,
  COUPON: 0,
  AMORTIZATION: 0,
  DIVIDEND: 0,
  CAUCION_MATURE: 0,
  SPLIT: 0,
  BUY: 1,
  SELL: 1,
  CAUCION_OPEN: 1,
  FEE: 2,
  TAX: 2,
  WITHDRAWAL: 2,
  TRANSFER_OUT: 2,
  ADJUST: 2,
};

/**
 * Fecha de liquidación en Argentina (`calendarAR.ts`):
 * - `CI`: mismo día si es día hábil de liquidación; si cae en feriado o `TRADING_ONLY_DAYS`, pasa al siguiente.
 * - `24H`: suma 1 día hábil de liquidación (ej.: 23/12/2026 -> 28/12/2026 salteando 24/12, 25/12 y fin de semana).
 * - `CUSTOM`: usa la fecha indicada o ajusta `tradeDate` al hábil de liquidación siguiente.
 */
export function resolveSettlementDate(
  tradeDate: string,
  settlementTerm: SettlementTerm,
  customSettlementDate?: string
): string {
  if (settlementTerm === "CUSTOM" && customSettlementDate) {
    return customSettlementDate;
  }
  if (settlementTerm === "24H") {
    return addArgBusinessDays(tradeDate, 1);
  }
  return isArgBusinessDay(tradeDate) ? tradeDate : adjustFollowingBusinessDay(tradeDate);
}

/** Orden cronológico determinístico de eventos dentro del libro. */
export function comparePortfolioEvents(a: PortfolioEvent, b: PortfolioEvent): number {
  return (
    a.tradeDate.localeCompare(b.tradeDate) ||
    EVENT_PRIORITY[a.type] - EVENT_PRIORITY[b.type] ||
    a.createdAt.localeCompare(b.createdAt) ||
    a.id.localeCompare(b.id)
  );
}

export interface ActiveEventsResult {
  active: PortfolioEvent[];
  reversedIds: Set<string>;
  auditLog: PortfolioEvent[];
}

/**
 * Resuelve qué eventos siguen vigentes contablemente.
 * Todo evento apuntado por `reversesEventId` y el propio evento reversor quedan excluidos de
 * `active`, pero ambos permanecen visibles en `auditLog`.
 */
export function resolveActiveEvents(events: readonly PortfolioEvent[]): ActiveEventsResult {
  const reversedIds = new Set<string>();
  const reversalEventIds = new Set<string>();
  for (const ev of events) {
    if (ev.reversesEventId !== null) {
      reversedIds.add(ev.reversesEventId);
      reversalEventIds.add(ev.id);
    }
  }
  const active = events
    .filter((ev) => !reversedIds.has(ev.id) && !reversalEventIds.has(ev.id))
    .sort(comparePortfolioEvents);
  const auditLog = [...events].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return { active, reversedIds, auditLog };
}

export interface AppendPlanResult {
  toWrite: PortfolioEvent[];
  skippedDuplicates: number;
}

/**
 * Planifica la escritura append-only deduplicando por `id` y por `sourceRowHash` no nulo,
 * tanto contra los eventos ya guardados como dentro del propio lote entrante.
 */
export function planAppendEvents(
  existing: readonly PortfolioEvent[],
  incoming: readonly PortfolioEvent[]
): AppendPlanResult {
  const seenIds = new Set<string>();
  const seenHashes = new Set<string>();
  // Una fila anulada ya no está en el libro: revertir una importación y repetirla tiene que volver a cargarla.
  const reversed = new Set([...existing, ...incoming].flatMap((ev) => (ev.reversesEventId === null ? [] : [ev.reversesEventId])));
  for (const ev of existing) {
    seenIds.add(ev.id);
    if (ev.sourceRowHash !== null && !reversed.has(ev.id)) seenHashes.add(ev.sourceRowHash);
  }
  const toWrite: PortfolioEvent[] = [];
  let skippedDuplicates = 0;
  for (const ev of incoming) {
    if (seenIds.has(ev.id) || (ev.sourceRowHash !== null && seenHashes.has(ev.sourceRowHash))) {
      skippedDuplicates += 1;
      continue;
    }
    seenIds.add(ev.id);
    if (ev.sourceRowHash !== null) seenHashes.add(ev.sourceRowHash);
    toWrite.push(ev);
  }
  return { toWrite, skippedDuplicates };
}

/**
 * Construye eventos reversores append-only para anular contablemente un conjunto de eventos
 * sin eliminarlos del audit log. Se limpia `sourceRowHash` para evitar choques de deduplicación.
 */
export function buildReversalEvents(
  targets: readonly PortfolioEvent[],
  nowISO: string,
  reason = "Reversión contable"
): PortfolioEvent[] {
  const nowDate = new Date(nowISO);
  return targets.map((target) => ({
    ...target,
    rationale: undefined,
    id: newUuidV7(nowDate),
    sourceRowHash: null,
    reversesEventId: target.id,
    note: target.note ? `${reason} (${target.note})` : reason,
    createdAt: nowISO,
  }));
}

/** Construye reversiones para todos los eventos activos pertenecientes a un `importBatchId`. */
export function buildBatchReversalEvents(
  events: readonly PortfolioEvent[],
  batchId: string,
  nowISO: string,
  reason = `Reversión de lote ${batchId}`
): PortfolioEvent[] {
  const { active } = resolveActiveEvents(events);
  const targets = active.filter((ev) => ev.importBatchId === batchId);
  return buildReversalEvents(targets, nowISO, reason);
}
