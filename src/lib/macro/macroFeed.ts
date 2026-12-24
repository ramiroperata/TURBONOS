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
import { buenosAiresTime, macroTtlMs, msUntilReleaseCheck } from "@/lib/macro/publicationWindow";
import { loadReleaseCalendar } from "@/lib/macro/releaseCalendar";
import { fetchIndexPoints } from "@/lib/macro/sources/argentinaDatos";
import { fetchBcraListing, fetchBcraPoints, type BcraListing } from "@/lib/macro/sources/bcra";
import { fetchCurrencyPoints } from "@/lib/macro/sources/bcraExchange";
import {
  fetchMacroFile,
  fileHost,
  isFileSource,
  MACRO_FILE_IDS,
  pointsFromFile,
  seriesInFile,
  type MacroFileAnswer,
} from "@/lib/macro/sources/macroFiles";
import type { FileSeries } from "@/lib/macro/sources/files/parsers";
import { savedFiscalSeries } from "@/lib/macro/sources/fiscalResult";
import { savedTemplateSeries } from "@/lib/macro/sources/reservesTemplates";
import { SourceBreaker, SourceError } from "@/lib/macro/sources/sourceFetch";
import type { MacroBoardResponse, MacroCalendar, MacroFileId, MacroPoint, MacroSeriesPayload } from "@/types/macro";

/**
 * Tablero macro: la historia reciente de cada serie, con respaldo. Orden de preferencia: la
 * fuente en vivo, lo que esta instancia ya había leído y lo guardado en Redis. Si no hay nada, la
 * serie viaja vacía y con el motivo: nunca un cero ni un valor de relleno.
 *
 * Dos consultas al listado del BCRA dicen hasta qué fecha llegó cada serie. La historia lleva esa
 * fecha en la dirección, así que sólo se vuelve a pedir cuando hay un dato nuevo. Los archivos del
 * INDEC y del REM se bajan enteros la primera vez y después sólo si cambiaron.
 */

/** Doce meses cerrados, el mes en curso y el cierre anterior al primero. */
const BOARD_MONTHS = 14;
/** Las mensuales llevan cinco años: con catorce puntos no se ve una tendencia. */
const MONTHLY_BOARD_MONTHS = 60;
const MAX_PARALLEL = 6;
const DEGRADED_TTL_MS = 60_000;
const HISTORY_REVALIDATE_SEC = 86_400;
/** Sin la última fecha en la dirección, la caché tiene que vencer sola. */
const OPEN_ENDED_REVALIDATE_SEC = 900;
/** Cada cuánto vuelve a preguntar la pantalla cuando no hay ningún dato por salir. */
const CLIENT_REFRESH_SEC = 300;

const toISO = (date: Date) => format(date, "yyyy-MM-dd");
const noon = (iso: string) => parseISO(`${iso}T12:00:00`);

/** Primer día del mes, catorce meses atrás: fijo durante todo el mes para no renovar la caché. */
export function boardStartISO(todayISO: string, def: Pick<MacroCatalogEntry, "frequency" | "boardMonths"> = { frequency: "D" }): string {
  const months = def.boardMonths ?? (def.frequency === "M" ? MONTHLY_BOARD_MONTHS : BOARD_MONTHS);
  return toISO(startOfMonth(subMonths(noon(todayISO), months)));
}

type FileAnswers = Partial<Record<MacroFileId, MacroFileAnswer | SourceError>>;

/** Si el último dato de la serie que corresponde ya está, la publicación salió. */
function hasArrived(series: Record<MacroSeriesId, MacroSeriesPayload>, release: string, period: string): boolean {
  return MACRO_CATALOG.some(
    (def) => def.release === release && !def.forecastMonths && (series[def.id].points.at(-1)?.[0].slice(0, 7) ?? "") >= period
  );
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

/** Horas de los datos de hoy que esta vista muestra y que todavía no aparecieron. */
function pendingReleases(calendar: MacroCalendar, series: Record<MacroSeriesId, MacroSeriesPayload>, todayISO: string): number[] {
  return calendar.events.flatMap((e) =>
    e.date === todayISO && e.time && MACRO_CATALOG.some((def) => def.release === e.release) && !hasArrived(series, e.release, e.period)
      ? [buenosAiresTime(e.date, e.time)]
      : []
  );
}

function errorText(err: unknown): string {
  return err instanceof SourceError ? err.message : "No se pudo leer la serie";
}

/** Las que tienen su historia en el repositorio se muestran aunque nunca se hayan podido leer. */
const SAVED_SERIES: Partial<Record<MacroCatalogEntry["source"], () => FileSeries>> = {
  "bcra-planilla": savedTemplateSeries,
  "hacienda-imig": savedFiscalSeries,
};
const savedInRepository = (def: MacroCatalogEntry): MacroPoint[] => SAVED_SERIES[def.source]?.().get(def.sourceKey) ?? [];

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
  const fileBreakers = {
    indec: new SourceBreaker(undefined, undefined, clock),
    bcra: new SourceBreaker(undefined, undefined, clock),
    treasury: new SourceBreaker(undefined, undefined, clock),
    // El dato sale una vez por mes y los anteriores están en el repositorio: si el sitio no abre, no hace falta insistir.
    hacienda: new SourceBreaker(1, 10 * 60_000, clock),
  };
  // Aparte: una página del calendario que no abre no puede frenar la descarga de los datos.
  const calendarBreakers = {
    indec: new SourceBreaker(undefined, undefined, clock),
    bcra: new SourceBreaker(undefined, undefined, clock),
    // Un llamado sale unos días antes: si el sitio no abre, alcanza con probar cada diez minutos.
    tesoro: new SourceBreaker(1, 10 * 60_000, clock),
    hacienda: new SourceBreaker(1, 10 * 60_000, clock),
  };
  /** Último dato bueno de esta instancia, por si falla la fuente y tampoco hay Redis. */
  const lastGood: StoredMacro = {};
  let cached: { expiresAt: number; board: MacroBoardResponse } | null = null;
  let inFlight: Promise<MacroFeedResult> | null = null;

  /** Lo más nuevo que se tiene de una serie, en esta instancia o guardado. */
  const newestKnown = (id: MacroSeriesId, stored: StoredMacro) => {
    const memory = lastGood[id];
    const saved = stored[id];
    return !saved || (memory && memory.savedAt > saved.savedAt) ? memory : saved;
  };

  /** Pide cada archivo; si todas sus series salieron de la misma versión, sólo pregunta si cambió. */
  async function fetchFiles(stored: StoredMacro): Promise<FileAnswers> {
    const answers = await Promise.all(
      MACRO_FILE_IDS.map(async (id) => {
        const tags = new Set(seriesInFile(id).map((def) => newestKnown(def.id, stored)?.fileTag ?? null));
        const [tag] = tags;
        try {
          return [id, await fetchMacroFile(id, fileBreakers[fileHost(id)], tags.size === 1 ? tag : null)] as const;
        } catch (err) {
          return [id, err instanceof SourceError ? err : new SourceError(errorText(err), true)] as const;
        }
      })
    );
    return Object.fromEntries(answers);
  }

  async function fetchFilePoints(
    def: MacroCatalogEntry,
    answer: MacroFileAnswer | SourceError | undefined,
    stored: StoredMacro,
    listing: BcraListing | SourceError,
    todayISO: string
  ): Promise<{ points: MacroPoint[]; fileTag: string | null }> {
    const desde = boardStartISO(todayISO, def);
    const backupId = def.backup ? Number(def.backup.sourceKey) : null;
    const backupEntry = backupId === null || listing instanceof SourceError ? undefined : listing.get(backupId);
    if (!answer || answer instanceof SourceError) {
      if (backupId === null) throw answer ?? new SourceError("No se pudo leer el archivo", true);
      const points = await fetchBcraPoints(
        backupId,
        {
          desde,
          hasta: backupEntry?.lastDate ?? todayISO,
          allowsNonPositive: def.allowsNonPositive,
          revalidateSec: backupEntry ? HISTORY_REVALIDATE_SEC : OPEN_ENDED_REVALIDATE_SEC,
        },
        bcraBreaker
      );
      if (points.length === 0) throw answer ?? new SourceError("No se pudo leer el archivo", true);
      return { points, fileTag: null };
    }
    const known = newestKnown(def.id, stored);
    const all = answer === "sin cambios" ? (known?.points ?? []) : pointsFromFile(def, answer);
    const points = all.filter(([date]) => date >= desde);
    // Si la otra fuente ya tiene el mes nuevo y el archivo todavía no, se suma.
    if (backupEntry && backupEntry.lastDate > (points.at(-1)?.[0] ?? "")) points.push([backupEntry.lastDate, backupEntry.lastValue]);
    if (points.length === 0) throw new SourceError("El archivo no trae datos recientes de esta serie", false);
    return { points, fileTag: answer === "sin cambios" ? (known?.fileTag ?? null) : answer.tag };
  }

  async function fetchPoints(
    def: MacroCatalogEntry,
    listing: BcraListing | SourceError,
    todayISO: string
  ): Promise<MacroPoint[]> {
    const desde = boardStartISO(todayISO, def);
    if (def.source === "argentinadatos") return fetchIndexPoints(def.sourceKey, indexBreaker, desde);
    if (def.source === "bcra-cambio") {
      return fetchCurrencyPoints(def.sourceKey, { desde, hasta: todayISO, revalidateSec: OPEN_ENDED_REVALIDATE_SEC }, bcraBreaker);
    }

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
    const bcraIds = MACRO_CATALOG.flatMap((d) =>
      d.source === "bcra" ? [Number(d.sourceKey)] : d.backup ? [Number(d.backup.sourceKey)] : []
    );

    const backend = getBackend();
    const calendarTask = loadReleaseCalendar(todayISO, boardStartISO(todayISO), calendarBreakers);
    const [listing, { storedRead, files }] = await Promise.all([
      fetchBcraListing(bcraIds, bcraBreaker).catch((err: unknown) =>
        err instanceof SourceError ? err : new SourceError(errorText(err), true)
      ),
      readStoredMacro(backend).then(
        (series) => ({ ok: true, series }),
        (err: unknown) => {
          console.warn("[macro] No se pudo leer lo guardado:", String(err));
          return { ok: false, series: {} as StoredMacro };
        }
      ).then(async (storedRead) => ({ storedRead, files: await fetchFiles(storedRead.series) })),
    ]);

    const updates: Partial<Record<MacroSeriesId, MacroSaveInput>> = {};
    const entries = await runPool(
      MACRO_CATALOG.map((def) => async (): Promise<[MacroSeriesId, MacroSeriesPayload]> => {
        const stored = storedRead.series[def.id];
        try {
          const { points, fileTag } = isFileSource(def.source)
            ? await fetchFilePoints(def, files[def.source], storedRead.series, listing, todayISO)
            : { points: await fetchPoints(def, listing, todayISO), fileTag: null };
          const merged = mergeStoredSeries(stored, points, nowISO, { fileTag, isForecast: def.forecastMonths !== undefined });
          lastGood[def.id] = merged.stored;
          const isNewFile = fileTag !== null && stored?.fileTag !== fileTag;
          // Una serie que recién se suma al tablero tenía guardado sólo el último dato.
          const hasMoreHistory = stored !== undefined && points.length > 0 && points[0][0] < (stored.points[0]?.[0] ?? "9999");
          if (!stored || merged.changes.length > 0 || isNewFile || hasMoreHistory) updates[def.id] = merged;
          const { latestSeenAt, corrections } = merged.stored;
          return [def.id, { points, origin: "vivo", checkedAt: nowISO, error: null, latestSeenAt, corrections }];
        } catch (err) {
          const fallback = newestKnown(def.id, storedRead.series);
          const points = fallback?.points ?? savedInRepository(def);
          return [
            def.id,
            {
              points,
              origin: points.length > 0 ? "guardado" : "sin datos",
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

    const series = Object.fromEntries(entries) as Record<MacroSeriesId, MacroSeriesPayload>;
    const calendar = await calendarTask;
    const untilRelease = msUntilReleaseCheck(startedAt, pendingReleases(calendar, series, todayISO));
    const board: MacroBoardResponse = {
      updatedAt: nowISO,
      refreshSec: Math.round(Math.min(CLIENT_REFRESH_SEC, untilRelease / 1000)),
      calendar,
      complete: entries.every(([, s]) => s.origin === "vivo"),
      series,
    };
    const ttlMs = Math.min(untilRelease, board.complete ? macroTtlMs(startedAt) : DEGRADED_TTL_MS);
    cached = { expiresAt: clock() + ttlMs, board };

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
