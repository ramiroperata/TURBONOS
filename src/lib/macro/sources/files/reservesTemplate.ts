import type { ReservesTemplate } from "@/engine/macro/netReserves";

/**
 * Lector de la planilla de reservas y liquidez en moneda extranjera del BCRA, un PDF por mes. Es el
 * formato común del FMI, en inglés. Cada número se busca por el título de su renglón, a la misma
 * altura de la hoja, y se controla que el total sea la suma de sus plazos: si el BCRA cambia el
 * armado, la lectura falla en vez de tomar otro número.
 */
interface Item {
  str: string;
  x: number;
  y: number;
}

/** Diferencia de altura entre un título y sus números, en puntos. Los renglones están a 6. */
const ROW_TOLERANCE = 3.5;
/** La columna del Gobierno central arranca más a la derecha. */
const CENTRAL_GOVERNMENT_X = 560;
const NUMBER = /^-?\d{1,3}(\.\d{3})*,\d+$/;

const parseNumber = (text: string) => Number(text.replaceAll(".", "").replace(",", "."));

async function readPages(file: Uint8Array): Promise<Item[][]> {
  // Se carga acá: pesa 2 MB y sólo hace falta cuando hay una planilla nueva.
  const { extractTextItems, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(file, { verbosity: 0 });
  try {
    const { items } = await extractTextItems(pdf);
    return items.map((page) => page.map(({ str, x, y }) => ({ str: str.trim(), x, y })).filter((i) => i.str !== ""));
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** Los números del renglón que empieza con `title`, de izquierda a derecha. */
function rowNumbers(pages: readonly Item[][], title: RegExp): number[] {
  for (const page of pages) {
    const label = page.find((i) => title.test(i.str));
    if (!label) continue;
    const numbers = page
      .filter((i) => NUMBER.test(i.str) && Math.abs(i.y - label.y) <= ROW_TOLERANCE && i.x > label.x && i.x < CENTRAL_GOVERNMENT_X)
      .sort((a, b) => a.x - b.x)
      .map((i) => parseNumber(i.str));
    if (numbers.length > 0) return numbers;
  }
  throw new Error(`Falta el renglón ${title.source}`);
}

/** Un renglón de la sección II, en positivo: el total y lo que vence en los próximos 3 meses. Lo siguen los tres plazos. */
function drain(pages: readonly Item[][], title: RegExp): { total: number; within3m: number } {
  const [total, ...terms] = rowNumbers(pages, title);
  if (terms.length !== 3 || Math.abs(terms.reduce((a, b) => a + b, 0) - total) > 0.05) {
    throw new Error(`El renglón ${title.source} no suma lo que dicen sus plazos`);
  }
  const outflow = (value: number) => (value === 0 ? 0 : -Math.round(value * 100) / 100);
  return { total: outflow(total), within3m: outflow(terms[0] + terms[1]) };
}

/** Texto de una hoja en el orden en que se lee. */
const readingOrder = (page: readonly Item[]) =>
  [...page]
    .sort((a, b) => (Math.abs(a.y - b.y) > 1 ? b.y - a.y : a.x - b.x))
    .map((i) => i.str)
    .join(" ")
    .replace(/\s+/g, " ");

/** Qué detalla la nota (c) de II.1. Un concepto nuevo se cuenta en `otrasCuentas`. */
function readNote(pages: readonly Item[][]): Pick<ReservesTemplate, "encajes" | "tesoro" | "organismos" | "otrasCuentas"> {
  const note = pages.map((page) => /\(c\) Section II\.1 of the Monetary Authorities(.*?)(?=\(d\) |$)/.exec(readingOrder(page))?.[1]).find(Boolean);
  if (!note) throw new Error("Falta la nota (c)");
  const found = { encajes: 0, tesoro: 0, organismos: 0, otrasCuentas: 0 };
  for (const [, label, amount] of note.matchAll(/([^:]*?):? ?USD ([\d.]+(?:,\d+)?)/g)) {
    const key = /Current Accounts in Other Currencies$/.test(label.trim())
      ? "encajes"
      : /Government Deposits in Other Currencies$/.test(label.trim())
        ? "tesoro"
        : /International Financial Institutions$/.test(label.trim())
          ? "organismos"
          : "otrasCuentas";
    found[key] = Math.round((found[key] + parseNumber(amount)) * 100) / 100;
  }
  if (found.encajes === 0) throw new Error("La nota (c) no dice cuánto son los encajes");
  return found;
}

/** Lee la planilla de `month` (YYYY-MM). Lanza si es de otro mes o si cambió el formato. */
export async function readReservesTemplate(file: Uint8Array, month: string): Promise<ReservesTemplate> {
  const pages = await readPages(file);
  const [year, mm] = month.split("-");
  if (!pages[0]?.some((i) => new RegExp(`^0?${Number(mm)}/\\d{1,2}/${year}$`).test(i.str))) throw new Error(`La planilla no es de ${month}`);
  const [brutas] = rowNumbers(pages, /^A\. Official reserve assets/);
  const loansAndDeposits = drain(pages, /^1\. Foreign currency loans, securities, and deposits/);
  return {
    brutas,
    prestamosYDepositos: loansAndDeposits.total,
    prestamosYDepositos3m: loansAndDeposits.within3m,
    swaps: drain(pages, /^currency \(including the forward leg of currency swaps\)/).total,
    otros: drain(pages, /^3\. Other \(specify\)/).total,
    ...readNote(pages),
  };
}
