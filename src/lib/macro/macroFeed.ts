import { addMonths, endOfMonth, format, parseISO, startOfMonth, subMonths } from "date-fns";
import { MACRO_CATALOG, type MacroCatalogEntry, type MacroSeriesId } from "@/data/macro/catalog";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import {
  getMacroBackend,
  mergeStoredSeries,
  readStoredMacro,
  saveMacro,
  type MacroBackend,
  type MacroSaveInput,
  type StoredMacro,
} from "@/lib/macro/macroStore";
import { macroTtlMs } from "@/lib/macro/publicationWindow";
import { fetchIndexPoints } from "@/lib/macro/sources/argentinaDatos";
import { fetchBcraListing, fetchBcraPoints, type BcraListing } from "@/lib/macro/sources/bcra";
import { SourceBreaker, SourceError } from "@/lib/macro/sources/sourceFetch";
import type { MacroBoardResponse, MacroPoint, MacroSeriesPayload } from "@/types/macro";

/**
 * Tablero macro: la historia reciente de cada serie, con respaldo. Orden de preferencia: la
 * fuente en vivo, lo que esta instancia ya había leído y lo guardado en Redis. Si no hay nada, la
 * serie viaja vacía y con el motivo: nunca un cero ni un valor de relleno.
 *
 * Dos consultas al listado del BCRA dicen hasta qué fecha llegó cada serie. La historia lleva esa
 * fecha en la dirección, así que sólo se vuelve a pedir cuando hay un dato nuevo.
 */

/** Doce meses cerrados, el mes en curso y el cierre anterior al primero. */
const BOARD_MONTHS = 14;
const MAX_PARALLEL = 6;
const DEGRADED_TTL_MS = 60_000;
const HISTORY_REVALIDATE_SEC = 86_400;
/** Sin la última fecha en la dirección, la caché tiene que vencer sola. */
const OPEN_ENDED_REVALIDATE_SEC = 900;

const toISO = (date: Date) => format(date, "yyyy-MM-dd");
const noon = (iso: string) => parseISO(`${iso}T12:00:00`);

/** Primer día del mes, catorce meses atrás: fijo durante todo el mes para no renovar la caché. */
export function boardStartISO(todayISO: string): string {
  return toISO(startOfMonth(subMonths(noon(todayISO), BOARD_MONTHS)));
}

/** Corre las tareas de a `limit`, sin que la falla de una frene a las demás. */
async function runPool<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await tasks[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

function errorText(err: unknown): string {
  return err instanceof SourceError ? err.message : "No se pudo leer la serie";
}

/** Lo que trajo esta consulta y todavía no está guardado. */
export interface MacroNovelties {
  newPoints: number;
  correctedPoints: number;
  save(): Promise<void>;
}

export interface MacroFeedResult {
  board: MacroBoardResponse;
  novelties: MacroNovelties | null;
}

export interface MacroFeed {
  load(options?: { force?: boolean }): Promise<MacroFeedResult>;
}

export function createMacroFeed(
  deps: { now?: () => Date; backend?: () => MacroBackend } = {}
): MacroFeed {
  const now = deps.now ?? (() => new Date());
  const getBackend = deps.backend ?? getMacroBackend;
  const clock = () => now().getTime();
  const bcraBreaker = new SourceBreaker(undefined, undefined, clock);
  const indexBreaker = new SourceBreaker(undefined, undefined, clock);
  /** Último dato bueno de esta instancia, por si falla la fuente y tampoco hay Redis. */
  const lastGood: StoredMacro = {};
  let cached: { expiresAt: number; board: MacroBoardResponse } | null = null;
  let inFlight: Promise<MacroFeedResult> | null = null;

  async function fetchPoints(
    def: MacroCatalogEntry,
    listing: BcraListing | SourceError,
    todayISO: string
  ): Promise<MacroPoint[]> {
    const desde = boardStartISO(todayISO);
    if (def.source === "argentinadatos") return fetchIndexPoints(def.sourceKey, indexBreaker, desde);

    const id = Number(def.sourceKey);
    const entry = listing instanceof SourceError ? undefined : listing.get(id);
    if (!def.onBoard) {
      if (entry) return [[entry.lastDate, entry.lastValue]];
      throw listing instanceof SourceError ? listing : new SourceError("El BCRA no trae esta serie en su listado", false);
    }
    // Las bandas salen por adelantado y el listado sólo informa la de hoy.
    const hasta = def.publishedAhead ? toISO(endOfMonth(addMonths(noon(todayISO), 2))) : (entry?.lastDate ?? todayISO);
    const datedUrl = entry !== undefined && !def.publishedAhead;
    const points = await fetchBcraPoints(
      id,
      {
        desde,
        hasta,
        allowsNonPositive: def.allowsNonPositive,
        revalidateSec: datedUrl ? HISTORY_REVALIDATE_SEC : OPEN_ENDED_REVALIDATE_SEC,
      },
      bcraBreaker
    );
    // El listado es más fresco que la historia en caché: si corrigieron el último dato, manda.
    if (entry && !def.publishedAhead && (def.allowsNonPositive || entry.lastValue > 0)) {
      if (points.at(-1)?.[0] === entry.lastDate) points.pop();
      if ((points.at(-1)?.[0] ?? "") < entry.lastDate) points.push([entry.lastDate, entry.lastValue]);
    }
    if (points.length === 0) throw new SourceError("El BCRA no trajo datos de esta serie", false);
    return points;
  }

  async function build(): Promise<MacroFeedResult> {
    const startedAt = now();
    const nowISO = startedAt.toISOString();
    const todayISO = getTodayBuenosAiresISO(startedAt);
    const bcraIds = MACRO_CATALOG.filter((d) => d.source === "bcra").map((d) => Number(d.sourceKey));

    const backend = getBackend();
    const [listing, storedRead] = await Promise.all([
      fetchBcraListing(bcraIds, bcraBreaker).catch((err: unknown) =>
        err instanceof SourceError ? err : new SourceError(errorText(err), true)
      ),
      readStoredMacro(backend).then(
        (series) => ({ ok: true, series }),
        (err: unknown) => {
          console.warn("[macro] No se pudo leer lo guardado:", String(err));
          return { ok: false, series: {} as StoredMacro };
        }
      ),
    ]);

    const updates: Partial<Record<MacroSeriesId, MacroSaveInput>> = {};
    const entries = await runPool(
      MACRO_CATALOG.map((def) => async (): Promise<[MacroSeriesId, MacroSeriesPayload]> => {
        const stored = storedRead.series[def.id];
        try {
          const points = await fetchPoints(def, listing, todayISO);
          const merged = mergeStoredSeries(stored, points, nowISO);
          lastGood[def.id] = merged.stored;
          if (!stored || merged.changes.length > 0) updates[def.id] = merged;
          const { latestSeenAt, corrections } = merged.stored;
          return [def.id, { points, origin: "vivo", checkedAt: nowISO, error: null, latestSeenAt, corrections }];
        } catch (err) {
          const memory = lastGood[def.id];
          const fallback = !stored || (memory && memory.savedAt > stored.savedAt) ? memory : stored;
          return [
            def.id,
            {
              points: fallback?.points ?? [],
              origin: fallback ? "guardado" : "sin datos",
              checkedAt: fallback?.savedAt ?? null,
              error: errorText(err),
              latestSeenAt: fallback?.latestSeenAt ?? null,
              corrections: fallback?.corrections ?? [],
            },
          ];
        }
      }),
      MAX_PARALLEL
    );

    const board: MacroBoardResponse = {
      updatedAt: nowISO,
      complete: entries.every(([, series]) => series.origin === "vivo"),
      series: Object.fromEntries(entries) as Record<MacroSeriesId, MacroSeriesPayload>,
    };
    cached = { expiresAt: clock() + (board.complete ? macroTtlMs(startedAt) : DEGRADED_TTL_MS), board };

    // Sin poder leer lo anterior no se sabe qué es nuevo: guardar perdería las fechas ya anotadas.
    if (!storedRead.ok || Object.keys(updates).length === 0) return { board, novelties: null };
    const changes = Object.values(updates).flatMap((u) => u.changes);
    const newPoints = changes.filter((c) => c.from === null).length;
    return {
      board,
      novelties: {
        newPoints,
        correctedPoints: changes.length - newPoints,
        save: () => saveMacro(backend, updates),
      },
    };
  }

  return {
    async load({ force = false } = {}) {
      if (!force && cached && cached.expiresAt > clock()) return { board: cached.board, novelties: null };
      inFlight ??= build().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}

/** Uno por instancia del servidor, compartido por la ruta y el cron. */
export const macroFeed = createMacroFeed();
