/**
 * Splits y cambios de ratio de los CEDEARs: avisos para la pantalla y controles de los datos cargados. El ratio
 * está en `cedear_ratios.json` y lo que hace saltar el precio, en `corporate_actions.json`.
 */
import { daysBetween } from "@/engine/calendar/dates";
import { hasEnoughOperations } from "@/engine/equity/cedearSpecies";
import { cedearRatioChanges, sameRatio, type CedearRatiosFile } from "@/lib/equity/cedearRatios";
import type { CedearRatio, CorporateAction, DataSource } from "@/types/equityData";

const CEDEAR_PREFIX = "cedears:";

// ---------------------------------------------------------------------------
// Avisos
// ---------------------------------------------------------------------------

/** Días corridos que un evento sigue a la vista: el precio y la cantidad de antes todavía confunden. */
export const RECENT_NOTICE_DAYS = 30;

export interface RatioNotice {
  symbol: string;
  kind: CorporateAction["kind"];
  /** Primera rueda con el precio o el ratio nuevo. */
  date: string;
  /** Ratio de antes y de después. null: el ratio no cambió. */
  from: CedearRatio | null;
  to: CedearRatio | null;
  /** Por cuánto se multiplican los precios anteriores. 1: el cambio compensa un split y el precio no se mueve. */
  factor: number | null;
  source: DataSource | null;
  isUpcoming: boolean;
}

const terms = ({ cedears, shares }: CedearRatio): CedearRatio => ({ cedears, shares });

/**
 * Los que vienen y los de los últimos días, del más viejo al más nuevo. Un cambio que compensa un split de
 * afuera se avisa solo antes: después, ni el precio ni la cantidad se movieron.
 */
export function ratioNotices(actions: readonly CorporateAction[], file: CedearRatiosFile, todayISO: string): RatioNotice[] {
  const events = actions
    .filter(({ key, date }) => key.startsWith(CEDEAR_PREFIX) && daysBetween(date, todayISO) <= RECENT_NOTICE_DAYS)
    .map(({ key, kind, date, ratio, factor, source }) => ({
      symbol: key.slice(CEDEAR_PREFIX.length),
      kind,
      date,
      from: ratio?.before ?? null,
      to: ratio?.after ?? null,
      factor,
      source,
      isUpcoming: date > todayISO,
    }));
  const offsets = cedearRatioChanges(file)
    .filter(({ date, after }) => after.offsetsSplit && date > todayISO)
    .map(({ symbol, date, before, after }) => ({
      symbol,
      kind: "ratio" as const,
      date,
      from: terms(before),
      to: terms(after),
      factor: 1,
      source: after.source,
      isUpcoming: true,
    }));
  return [...events, ...offsets].sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
}

// ---------------------------------------------------------------------------
// Cruce de los dos archivos
// ---------------------------------------------------------------------------

/** Solo el redondeo de la cuenta: en el JSON, 1/3 va con todos sus decimales. */
const FACTOR_TOLERANCE = 1e-9;

const label = ({ cedears, shares }: CedearRatio) => `${cedears}:${shares}`;

/**
 * Un cambio de ratio cargado en un solo archivo da un dólar implícito falso de un lado de la fecha: el ratio
 * viejo contra precios ya corregidos, o al revés. Devuelve lo que no coincide (vacío = coinciden).
 */
export function ratioEventMismatches(file: CedearRatiosFile, actions: readonly CorporateAction[]): string[] {
  const problems: string[] = [];
  const changes = cedearRatioChanges(file).map((c) => ({ ...c, id: `${CEDEAR_PREFIX}${c.symbol} ${c.date}` }));
  const idOf = ({ key, date }: CorporateAction) => `${key} ${date}`;
  for (const { id, symbol, date, before, after } of changes) {
    const at = `${symbol}, ${date}`;
    const sameDay = actions.filter((a) => idOf(a) === id);
    if (after.offsetsSplit) {
      if (sameDay.length > 0) problems.push(`${at}: el cambio compensa un split, así que el precio no salta y el evento sobra en corporate_actions.json.`);
      continue;
    }
    const event = sameDay.find((a) => a.kind === "ratio");
    if (!event) {
      problems.push(`${at}: el cambio de ${label(before)} a ${label(after)} no tiene su evento en corporate_actions.json.`);
      continue;
    }
    if (!event.ratio) problems.push(`${at}: el evento no dice el ratio de antes ni el de después.`);
    else if (!sameRatio(event.ratio.before, before) || !sameRatio(event.ratio.after, after)) {
      problems.push(`${at}: el evento va de ${label(event.ratio.before)} a ${label(event.ratio.after)} y cedear_ratios.json, de ${label(before)} a ${label(after)}.`);
    }
    const expected = (before.cedears * after.shares) / (before.shares * after.cedears);
    if (event.factor === null || Math.abs(event.factor / expected - 1) > FACTOR_TOLERANCE) {
      problems.push(`${at}: el factor es ${event.factor} y el ratio viejo sobre el nuevo da ${expected}.`);
    }
  }
  const known = new Set(changes.map((c) => c.id));
  for (const action of actions) {
    if (action.kind === "ratio" && !known.has(idOf(action))) {
      problems.push(`${action.key}, ${action.date}: el evento no tiene su cambio de ratio en cedear_ratios.json.`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Primas que no cierran
// ---------------------------------------------------------------------------

/**
 * Prima contra el CCL, en %, desde la que algo está mal cargado o viejo. El 24/12/2026, 147 de 159 CEDEARs
 * estaban a menos de 1%, y el que más se alejó con el ratio bien fue BIOX, 12,3% y sin liquidez. Un ratio
 * equivocado la corre mucho más: 20 en vez de 60 la deja en −67%.
 */
export const PREMIUM_CHECK_PCT = 10;

export interface PremiumRow {
  symbol: string;
  premiumPct: number | null;
  /** Operaciones de la rueda en pesos. */
  operations: number | null;
}

export interface PremiumCheck {
  symbol: string;
  premiumPct: number;
  /** "revisar-ratio" manda a mirar la lista publicada: el precio no dice cuál es el ratio correcto. */
  check: "revisar-ratio" | "precio-viejo";
}

/** Solo los papeles a revisar. Uno sin prima calculada no entra. */
export function premiumChecks(rows: readonly PremiumRow[]): PremiumCheck[] {
  return rows.flatMap(({ symbol, premiumPct, operations }): PremiumCheck[] =>
    premiumPct !== null && Math.abs(premiumPct) > PREMIUM_CHECK_PCT
      ? [{ symbol, premiumPct, check: hasEnoughOperations(operations) ? "revisar-ratio" : "precio-viejo" }]
      : []
  );
}
