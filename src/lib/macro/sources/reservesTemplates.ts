import saved from "@/data/macro/planilla_reservas.json";
import { reservesTemplateUrl } from "@/data/macro/catalog";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import { splitTemplate, type ReservesTemplate } from "@/engine/macro/netReserves";
import type { FileSeries } from "@/lib/macro/sources/files/parsers";
import { readReservesTemplate } from "@/lib/macro/sources/files/reservesTemplate";
import type { MacroFileAnswer } from "@/lib/macro/sources/macroFiles";
import { FILE_START_TIMEOUT_MS, fetchFromSource, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { MacroPoint } from "@/types/macro";

/**
 * Planillas de reservas del BCRA. Hay un PDF por mes: los ya leídos están en
 * planilla_reservas.json, que se arma con `npm run planilla:update`, y acá sólo se piden los que
 * salieron después. Si el del mes todavía no se publicó, el BCRA contesta 404.
 */
const SOURCE = "El BCRA";
const TIMEOUT_MS = 10_000;
/** Subirla cuando cambie lo que se lee o la cuenta: obliga a rehacer las series. */
const VERSION = "2";

export type SavedTemplates = Record<string, ReservesTemplate>;
const SAVED = saved.months as SavedTemplates;

/**
 * Lo que una planilla no detalla y se sabe por las otras. En diciembre de 2025 la nota (c) no nombra
 * US$ 2.500 M que vencían entre uno y tres meses. En noviembre estaban en los swaps y en enero, con
 * US$ 2.412 M, como deuda con organismos internacionales. Sin esto se contarían como BOPREAL y las
 * netas darían US$ 2.500 M de más; las supernetas no cambian.
 */
const UNLISTED_LOANS: Readonly<Record<string, number>> = { "2025-12": 2500 };

/** Las series de la planilla: cada parte y las dos cuentas. */
export function templateSeries(months: SavedTemplates): FileSeries {
  const series: FileSeries = new Map();
  const add = (key: string, point: MacroPoint) => series.set(key, [...(series.get(key) ?? []), point]);
  for (const month of Object.keys(months).sort()) {
    const template = months[month];
    const { brutas, parts, netas, supernetas } = splitTemplate({
      ...template,
      organismos: template.organismos + (UNLISTED_LOANS[month] ?? 0),
    });
    const date = endOfMonthISO(month);
    for (const [key, value] of Object.entries({ brutas, ...parts, netas, supernetas })) add(key, [date, value]);
  }
  return series;
}

/** Lo guardado en el repositorio: alcanza para mostrar la historia si el BCRA no responde. */
export const savedTemplateSeries = (): FileSeries => templateSeries(SAVED);

type MonthAnswer = { template: ReservesTemplate; etag: string | null } | "sin cambios" | "sin publicar";

async function fetchMonth(month: string, breaker: SourceBreaker, etag: string | null): Promise<MonthAnswer> {
  try {
    return await fetchFromSource<MonthAnswer>(
      reservesTemplateUrl(month),
      SOURCE,
      breaker,
      { cache: "no-store", headers: etag ? { "If-None-Match": etag } : {} },
      async (res) => {
        if (res.status === 304) return "sin cambios";
        const body = new Uint8Array(await res.arrayBuffer());
        try {
          return { template: await readReservesTemplate(body, month), etag: res.headers.get("etag") };
        } catch (err) {
          console.warn(`[macro] Planilla de reservas de ${month}:`, String(err));
          throw new SourceError(`${SOURCE} cambió el formato de la planilla de reservas`, false);
        }
      },
      TIMEOUT_MS,
      FILE_START_TIMEOUT_MS
    );
  } catch (err) {
    if (err instanceof SourceError && err.status === 404) return "sin publicar";
    throw err;
  }
}

/** Versión de lo leído: la del repositorio y la marca de cada planilla posterior. */
const makeTag = (etags: Record<string, string>, savedOn: string) => `${VERSION}|${savedOn}|${JSON.stringify(etags)}`;

function readTag(tag: string | null, savedOn: string): Record<string, string> | null {
  const prefix = `${VERSION}|${savedOn}|`;
  if (!tag?.startsWith(prefix)) return null;
  try {
    return JSON.parse(tag.slice(prefix.length)) as Record<string, string>;
  } catch {
    return null;
  }
}

export async function fetchReservesTemplates(
  breaker: SourceBreaker,
  knownTag: string | null,
  { todayISO = getTodayBuenosAiresISO(), months = SAVED, savedOn = saved.savedOn } = {}
): Promise<MacroFileAnswer> {
  const lastSaved = Object.keys(months).sort().at(-1)!;
  const pending: string[] = [];
  for (let month = shiftMonth(lastSaved, 1); month < todayISO.slice(0, 7); month = shiftMonth(month, 1)) pending.push(month);
  // Sin ninguna por salir se vuelve a pedir la última: trae la corrección si hubo, y decir que está al día sale de haber preguntado.
  if (pending.length === 0) pending.push(lastSaved);

  const known = readTag(knownTag, savedOn);
  const ask = (etags: Record<string, string>) =>
    Promise.all(pending.map(async (month) => [month, await fetchMonth(month, breaker, etags[month] ?? null)] as const));

  let answers = await ask(known ?? {});
  const lost = answers.find(([month, answer]) => answer === "sin publicar" && known?.[month]);
  if (lost) throw new SourceError(`${SOURCE} no tiene la planilla de reservas donde la publica siempre`, false);
  const isSame = answers.every(([month, answer]) => answer === "sin cambios" || (answer === "sin publicar" && !known?.[month]));
  if (known && isSame) return "sin cambios";
  // Una es nueva y otra no cambió: para rehacer las series hacen falta todas.
  if (answers.some(([, answer]) => answer === "sin cambios")) answers = await ask({});

  const all = { ...months };
  const etags: Record<string, string> = {};
  let isTagged = true;
  for (const [month, answer] of answers) {
    if (typeof answer === "string") continue;
    all[month] = answer.template;
    if (answer.etag) etags[month] = answer.etag;
    else isTagged = false;
  }
  return { series: templateSeries(all), tag: isTagged ? makeTag(etags, savedOn) : null };
}
