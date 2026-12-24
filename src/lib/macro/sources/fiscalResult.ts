import saved from "@/data/macro/resultado_fiscal.json";
import { MACRO_FILES } from "@/data/macro/catalog";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import { readFiscalReport, type FiscalMonth, type FiscalMonths } from "@/lib/macro/sources/files/fiscalReport";
import type { FileSeries } from "@/lib/macro/sources/files/parsers";
import { fetchFromSource, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import { parseTreasuryNews, type TreasuryNews } from "@/lib/macro/sources/treasuryPages";
import type { MacroPoint } from "@/types/macro";

/**
 * Resultado fiscal del Sector Público Nacional. La Secretaría de Hacienda lo publica a mitad del mes
 * siguiente en una noticia con el Excel adjunto, que cada mes tiene otro nombre: se busca en el listado. Los
 * meses ya leídos están en resultado_fiscal.json, que se arma con `npm run fiscal:update`, y acá sólo se
 * piden los que salieron después.
 */
export const FISCAL_NAME = "La Secretaría de Hacienda";
/** Sale una vez por mes, cerca de las 14 y sin hora anunciada. */
const NEWS_REVALIDATE_SEC = 1800;
/** Una noticia y su archivo ya no cambian. */
const REPORT_REVALIDATE_SEC = 86_400;
/** Entre el listado, la noticia y el archivo: la pantalla no espera más que esto. */
const TOTAL_TIMEOUT_MS = 8_000;

export const SAVED_FISCAL = saved.months as FiscalMonths;

const KEYS: ReadonlyArray<keyof FiscalMonth> = ["ingresos", "gasto", "primario", "intereses", "financiero", "extraordinarios", "programa"];

export function fiscalSeries(months: FiscalMonths): FileSeries {
  const order = Object.keys(months).sort();
  const pointsOf = (key: keyof FiscalMonth) =>
    order.flatMap((month): MacroPoint[] => {
      const value = months[month][key];
      return value === undefined ? [] : [[endOfMonthISO(month), value]];
    });
  return new Map(KEYS.map((key) => [key, pointsOf(key)]));
}

/** Lo guardado en el repositorio: alcanza para mostrar la historia si el sitio no responde. */
export const savedFiscalSeries = (): FileSeries => fiscalSeries(SAVED_FISCAL);

export interface FiscalNews extends TreasuryNews {
  /** El mes del dato: sale siempre en el mes siguiente. */
  month: string;
}

/** Las noticias que traen un resultado mensual, de la más nueva a la más vieja. */
export const pickFiscalNews = (news: readonly TreasuryNews[]): FiscalNews[] =>
  news
    .filter(({ title }) => /sector público nacional/i.test(title) && /superávit|déficit|resultado/i.test(title))
    .map((item) => ({ ...item, month: shiftMonth(item.date.slice(0, 7), -1) }));

/** Los Excel de una noticia. Primero el que se llama como el informe de ingresos y gastos. */
export function parseReportLinks(html: string): string[] {
  const links = Array.from(html.matchAll(/href="(https:\/\/www\.argentina\.gob\.ar\/sites\/default\/files\/[^"]+\.xlsx)"/gi), ([, url]) => url);
  return [...new Set(links)].sort((a, b) => Number(/imig/i.test(b)) - Number(/imig/i.test(a)));
}

type Get = <T>(url: string, revalidate: number, read: (res: Response) => Promise<T>) => Promise<T>;

/** Los meses del Excel de una noticia. null si la noticia no trae ninguno que sirva. */
async function fetchReport({ url, month }: FiscalNews, get: Get): Promise<FiscalMonths | null> {
  const links = await get(url, REPORT_REVALIDATE_SEC, async (res) => parseReportLinks(await res.text()));
  for (const link of links) {
    const file = await get(link, REPORT_REVALIDATE_SEC, async (res) => Buffer.from(await res.arrayBuffer()));
    try {
      return readFiscalReport(file, month);
    } catch (err) {
      console.warn(`[macro] ${link}:`, String(err));
    }
  }
  return null;
}

/** Los meses que salieron después de `lastSaved`, y las correcciones de los que trae el mismo archivo. */
export async function fetchNewFiscalMonths(lastSaved: string, get: Get): Promise<FiscalMonths> {
  const news = await get(MACRO_FILES["hacienda-imig"].url, NEWS_REVALIDATE_SEC, async (res) => pickFiscalNews(parseTreasuryNews(await res.text()) ?? []));
  if (news.length === 0) throw new SourceError(`${FISCAL_NAME} no tiene los resultados donde los publica siempre`, false);
  let fresh: FiscalMonths = {};
  const isMissing = (month: string) => month > lastSaved && !fresh[month];
  for (const item of news) {
    // Manda el archivo más nuevo, que es el primero que se lee.
    if (isMissing(item.month)) fresh = { ...(await fetchReport(item, get)), ...fresh };
  }
  if (news.some(({ month }) => isMissing(month))) throw new SourceError(`${FISCAL_NAME} cambió el formato del archivo`, false);
  return fresh;
}

export async function fetchFiscalResult(breaker: SourceBreaker, months: FiscalMonths = SAVED_FISCAL): Promise<{ series: FileSeries; tag: null }> {
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  const get: Get = (url, revalidate, read) =>
    fetchFromSource(url, FISCAL_NAME, breaker, { next: { revalidate } }, read, Math.max(1, deadline - Date.now()));
  const fresh = await fetchNewFiscalMonths(Object.keys(months).sort().at(-1) ?? "", get);
  return { series: fiscalSeries({ ...months, ...fresh }), tag: null };
}
