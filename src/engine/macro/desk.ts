import { getMacroSeriesDef, getMacroSourceInfo, type MacroSeriesId } from "@/data/macro/catalog";
import type { LiveCountryRisk } from "@/engine/curveAnalyticsEngine";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { assessFreshness } from "@/engine/macro/freshness";
import { pointsOf, type NetReservesReading } from "@/engine/macro/netReserves";
import { describePoints, difference, RATE, WHOLE, type MarketRow, type MarketRowId, type Measure } from "@/engine/macro/overview";
import { pointsBetween, oneYearBefore } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { readSurprises, type SurpriseId } from "@/engine/macro/surprise";
import { readTrade, yearAgo } from "@/engine/macro/trade";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroValue, liveRiskText, signedText } from "@/lib/macro/formatMacro";
import type { MacroBoardResponse, MacroPoint, MacroUnit, ReleaseEvent } from "@/types/macro";

/**
 * Pantalla de mesa: los renglones del monitoreo general y los que ahí van como gráficos, para que todo
 * entre en un monitor. Cada renglón lleva su historia, que es lo que se dibuja al tocarlo.
 */
export type EconomyRowId =
  | "inflacion"
  | "nucleo"
  | "interanual"
  | "emae"
  | "emae-interanual"
  | "saldo"
  | "exportaciones"
  | "importaciones"
  | "fiscal-primario"
  | "fiscal-financiero";
export type DeskRowId = MarketRowId | "netas" | "supernetas" | "compras" | "pesos" | "depositos" | EconomyRowId;

export interface NamedPoints {
  label: string;
  points: readonly MacroPoint[];
}

/** Lo que el gráfico necesita de un renglón. */
export interface Drawable {
  id: DeskRowId;
  label: string;
  unit: MacroUnit;
  frequency: "D" | "M";
  points: readonly MacroPoint[];
  measure: Measure;
  /** Lo que se espera después del último dato, o la estimación de la rueda. */
  ahead: NamedPoints | null;
  /** El techo de la banda, en el dólar oficial. */
  limit: NamedPoints | null;
  source: string;
  /** La serie que lo actualiza. null si sale de precios. */
  seriesId: MacroSeriesId | null;
}

export interface DeskMarketRow extends Omit<MarketRow, "id" | "group">, Drawable {
  id: Exclude<DeskRowId, EconomyRowId>;
  group: string;
}

export interface EconomyRow extends Drawable {
  id: EconomyRowId;
  /** La unidad, si el número no la dice. */
  note: string;
  value: string | null;
  /** Mediana del REM para ese mes, y a cuántos desvíos quedó el dato. */
  expected: string | null;
  deviations: string | null;
  previous: string | null;
  yearAgo: string | null;
  when: string;
  delayed: boolean;
  numbers: Record<"value" | "expected" | "deviations" | "previous" | "yearAgo", number | null>;
}

/** Los títulos llevan la unidad: así no va repetida en cada renglón. */
const FX = "Dólar, en pesos";
const PESOS = "Tasas, TNA, y pesos en el BCRA, en billones";
const DOLLARS = "Riesgo país, reservas y depósitos, en US$ M";
const DESK_GROUP: Record<MarketRow["group"], string> = { "Dólar, en pesos": FX, "Tasas en pesos, TNA": PESOS, "Riesgo y reservas": DOLLARS };

const PRICES = "AL30, con precios de Data912 e IOL";
const GAP = `${PRICES}, y A3500 del BCRA`;
const isGap = (id: MarketRowId) => id === "brecha-mep" || id === "brecha";
/** De dónde sale cada renglón del monitoreo general. */
const MARKET_SERIES: Record<MarketRowId, MacroSeriesId | null> = {
  dolar: "dolar-oficial",
  // Se mueve con el oficial: la marca de dato nuevo va en ese renglón.
  techo: null,
  mep: null,
  ccl: null,
  "brecha-mep": null,
  brecha: null,
  canje: null,
  caucion: null,
  baibar: "baibar",
  tamar: "tamar",
  riesgo: "riesgo-pais",
  reservas: "reservas",
};

const sourceOf = (id: MacroSeriesId) => getMacroSourceInfo(getMacroSeriesDef(id)!).name;

const BILLIONS: Measure = {
  value: (v) => formatNumberAR(v / 1e6, 2),
  short: (v) => formatNumberAR(v / 1e6, 2),
  change: difference,
  decimals: 2,
  suffix: "",
  divisor: 1e6,
};

/** Lo comprado desde el principio, día por día: así el cambio de 5 ruedas es lo que se compró en esas 5. */
function accumulate(points: readonly MacroPoint[]): MacroPoint[] {
  let total = 0;
  return points.map(([date, value]) => [date, (total += value)]);
}

export function buildDeskMarket(input: {
  /** Los renglones del monitoreo general: se muestran los mismos, sin volver a calcularlos. */
  market: readonly MarketRow[];
  series: MacroSeriesPoints;
  todayISO: string;
  calendar?: readonly ReleaseEvent[];
  netReserves: NetReservesReading | null;
  liveRisk: LiveCountryRisk | null;
  sessionISO: string;
}): DeskMarketRow[] {
  const { market, series, todayISO, calendar = [], netReserves, liveRisk, sessionISO } = input;
  const isLate = (id: MacroSeriesId) =>
    series[id].length > 0 && assessFreshness(getMacroSeriesDef(id)!, series[id], todayISO, calendar).state === "demorado";

  const shared = new Map(
    market.map((row): [MarketRowId, DeskMarketRow] => {
      const seriesId = MARKET_SERIES[row.id];
      return [
        row.id,
        {
          ...row,
          group: DESK_GROUP[row.group],
          // Los nombres de las tasas y la unidad de las reservas ya los dicen el renglón y el título.
          note:
            row.id === "techo" ? row.note.replace("Techo: ", "") : row.id === "riesgo" && liveRisk ? `≈${liveRiskText(liveRisk)}` : isGap(row.id) ? row.note.replace("Oficial del", "oficial") : "",
          frequency: "D",
          ahead: row.id === "riesgo" && liveRisk ? { label: "Estimado en vivo", points: [[sessionISO, liveRisk.bps]] } : null,
          limit: row.id === "dolar" ? { label: "Techo de la banda", points: series["banda-techo"] } : null,
          source: seriesId || row.id === "techo" ? sourceOf(seriesId ?? "dolar-oficial") : row.id === "caucion" ? "IOL y, si no responde, ArgentinaDatos" : isGap(row.id) ? GAP : PRICES,
          seriesId,
        },
      ];
    })
  );
  const base = { frequency: "D" as const, ahead: null, limit: null };
  const of = (id: MacroSeriesId, points: readonly MacroPoint[], measure: Measure) => {
    const last = points.at(-1);
    return {
      ...base,
      ...describePoints(points, measure),
      unit: getMacroSeriesDef(id)!.unit,
      when: last ? formatDayMonth(last[0]) : "Sin dato",
      delayed: isLate(id),
      source: sourceOf(id),
      seriesId: id,
    };
  };

  // Antes de la última planilla hay un dato por mes: ahí un cambio de 20 ruedas no sería de 20 ruedas.
  const net = (key: "netas" | "supernetas", label: string): DeskMarketRow => {
    const recent = netReserves ? pointsOf([netReserves.official, ...netReserves.daily], key) : [];
    const last = recent.at(-1);
    return {
      ...of("reservas", recent, WHOLE),
      id: key,
      label,
      group: DOLLARS,
      note: netReserves?.estimate ? "est." : "",
      points: netReserves ? pointsOf([...netReserves.templates, ...netReserves.daily], key) : [],
      range: null,
      when: last ? formatDayMonth(last[0]) : "Sin dato",
      source: "Cuenta propia con la planilla de reservas del BCRA y sus series diarias",
    };
  };
  const lastPurchase = series["compras-bcra"].at(-1)?.[0];
  const bought = lastPurchase ? accumulate(pointsBetween(series["compras-bcra"], oneYearBefore(lastPurchase), lastPurchase)) : [];
  const total = of("compras-bcra", bought, WHOLE);

  return [
    ...["dolar", "techo", "mep", "ccl", "brecha-mep", "brecha", "canje", "caucion", "baibar", "tamar"].flatMap((id) => shared.get(id as MarketRowId) ?? []),
    { ...of("repo-saldo", series["repo-saldo"], BILLIONS), id: "pesos", label: "Pesos en el BCRA", group: PESOS, note: "" },
    ...["riesgo", "reservas"].flatMap((id) => shared.get(id as MarketRowId) ?? []),
    net("netas", "Reservas netas"),
    net("supernetas", "Supernetas"),
    {
      ...total,
      id: "compras",
      label: "Compras en 12 meses",
      group: DOLLARS,
      note: "",
      // Una suma que arranca de cero no tiene un mínimo ni un máximo que digan algo.
      range: null,
      numbers: { ...total.numbers, min: null, max: null },
    },
    { ...of("depositos-dolares", series["depositos-dolares"], WHOLE), id: "depositos", label: "Depósitos en dólares", group: DOLLARS, note: "" },
  ];
}

interface EconomyLine {
  id: EconomyRowId;
  label: string;
  series: MacroSeriesId;
  surprise?: SurpriseId;
  /** Lo que espera el REM para los meses que faltan. */
  ahead?: MacroSeriesId;
  signed?: boolean;
  /** Va sólo en el monitoreo general: en la pantalla de mesa no entra otro renglón. */
  offDesk?: boolean;
}

const ECONOMY: readonly EconomyLine[] = [
  { id: "inflacion", label: "Inflación mensual", series: "inflacion-mensual", surprise: "inflacion", ahead: "rem-inflacion" },
  { id: "nucleo", label: "Inflación núcleo", series: "ipc-nucleo", surprise: "nucleo", ahead: "rem-nucleo" },
  { id: "interanual", label: "Inflación en 12 meses", series: "inflacion-interanual" },
  { id: "emae", label: "Actividad, mensual", series: "emae-mensual", signed: true },
  { id: "emae-interanual", label: "Actividad, interanual", series: "emae-interanual", signed: true },
  { id: "saldo", label: "Saldo comercial", series: "saldo-comercial" },
  { id: "exportaciones", label: "Exportaciones", series: "exportaciones", surprise: "exportaciones", ahead: "rem-exportaciones" },
  { id: "importaciones", label: "Importaciones", series: "importaciones", surprise: "importaciones", ahead: "rem-importaciones" },
  { id: "fiscal-primario", label: "Resultado primario", series: "fiscal-primario", offDesk: true },
  { id: "fiscal-financiero", label: "Resultado financiero", series: "fiscal-financiero", offDesk: true },
];
const OFF_DESK: ReadonlySet<DeskRowId> = new Set(ECONOMY.flatMap(({ id, offDesk }) => (offDesk ? [id] : [])));

/** Los renglones de Economía que van en la pantalla de mesa. */
export const deskEconomy = (rows: readonly EconomyRow[]) => rows.filter((row) => !OFF_DESK.has(row.id));

/** Los datos mensuales: el último contra lo que esperaba el REM, contra el mes anterior y contra un año antes. */
export function buildEconomyRows(series: MacroSeriesPoints, todayISO: string, calendar: readonly ReleaseEvent[] = []): EconomyRow[] {
  const surprises = readSurprises(series);
  const balance = readTrade(series)?.rows.find((row) => row.key === "saldo");
  return ECONOMY.map(({ id, label, series: seriesId, surprise, ahead, signed }): EconomyRow => {
    const def = getMacroSeriesDef(seriesId)!;
    const points = series[seriesId];
    const last = points.at(-1);
    const write = (v: number | null) =>
      v === null ? null : def.unit === "USD_M" ? formatNumberAR(v, 0) : def.unit === "ARS_M" ? formatNumberAR(v / 1e6, 2) : signed ? signedText(v, 1, "%") : formatMacroValue(v, def.unit);
    // El REM es de otro mes si todavía no salió el dato que pronostica.
    const against = surprise && last ? surprises[surprise].findLast((s) => s.date === last[0]) : undefined;
    const expected = id === "saldo" ? balance?.expected : against?.expected;
    const numbers = {
      value: last?.[1] ?? null,
      expected: expected ?? null,
      deviations: against?.deviations ?? null,
      previous: points.at(-2)?.[1] ?? null,
      yearAgo: last ? yearAgo(points, last[0]) : null,
    };
    const next = ahead && last ? series[ahead].filter(([date]) => date > last[0]) : [];
    return {
      id,
      label,
      note: def.unit === "USD_M" ? "US$ M" : def.unit === "ARS_M" ? "$ billones" : "",
      unit: def.unit,
      frequency: "M",
      points,
      measure: def.unit === "USD_M" ? WHOLE : def.unit === "ARS_M" ? BILLIONS : RATE,
      ahead: next.length > 0 ? { label: "REM", points: next } : null,
      limit: null,
      source: sourceOf(seriesId),
      seriesId,
      value: write(numbers.value),
      expected: write(numbers.expected),
      deviations: numbers.deviations === null ? null : signedText(numbers.deviations, 1),
      previous: write(numbers.previous),
      yearAgo: write(numbers.yearAgo),
      when: last ? formatMonthLabel(last[0].slice(0, 7)) : "Sin dato",
      delayed: last !== undefined && assessFreshness(def, points, todayISO, calendar).state === "demorado",
      numbers,
    };
  });
}

/** Cuándo entró el último dato de un renglón, si fue hoy. null si es de otro día o no se sabe. */
export function arrivedToday(row: Drawable, board: MacroBoardResponse, todayISO: string): string | null {
  const payload = row.seriesId && board.series[row.seriesId];
  // La barra puede traer un dato más nuevo que las series: esa hora sería la del anterior.
  if (!payload?.latestSeenAt || payload.points.at(-1)?.[0] !== row.points.at(-1)?.[0]) return null;
  return getTodayBuenosAiresISO(new Date(payload.latestSeenAt)) === todayISO ? payload.latestSeenAt : null;
}

/** El renglón al que le entró un dato más recientemente. null si el guardado todavía no vio ninguno nuevo. */
export function latestArrival<Row extends Drawable>(rows: readonly Row[], board: MacroBoardResponse): { row: Row; seenAt: string } | null {
  const seen = rows.flatMap((row) => {
    const seenAt = row.seriesId && board.series[row.seriesId]?.latestSeenAt;
    return seenAt && row.points.length > 0 ? [{ row, seenAt }] : [];
  });
  return seen.length > 0 ? seen.reduce((a, b) => (b.seenAt > a.seenAt ? b : a)) : null;
}

/** Con qué se compara un renglón al elegirlo. Los que no están se abren solos. */
const PAIR: Partial<Record<DeskRowId, DeskRowId>> = {
  mep: "ccl",
  ccl: "dolar",
  "brecha-mep": "brecha",
  brecha: "brecha-mep",
  baibar: "tamar",
  tamar: "baibar",
  netas: "supernetas",
  supernetas: "netas",
  pesos: "baibar",
  inflacion: "nucleo",
  nucleo: "inflacion",
  exportaciones: "importaciones",
  importaciones: "exportaciones",
};

/** Qué se ve en el gráfico. */
export interface DeskSelection {
  row: DeskRowId;
  versus: DeskRowId | null;
  months: number;
}

export const FIRST_SELECTION: DeskSelection = { row: "ccl", versus: "dolar", months: 12 };

/** Al pasar de renglón se conserva el período, salvo que uno sea diario y el otro mensual. */
export function selectRow(rows: readonly Drawable[], from: DeskSelection, id: DeskRowId): DeskSelection {
  const frequencyOf = (rowId: DeskRowId) => rows.find((r) => r.id === rowId)?.frequency;
  const next = frequencyOf(id);
  return { row: id, versus: PAIR[id] ?? null, months: next === frequencyOf(from.row) ? from.months : next === "M" ? 24 : 12 };
}

/** Los períodos del gráfico, en meses. Las diarias viajan con 14 meses de historia; las mensuales, con cinco años. */
export const PERIODS = { D: [1, 3, 6, 12], M: [12, 24, 60] } as const satisfies Record<"D" | "M", readonly number[]>;

/** El período pedido, o el más parecido que tenga ese renglón. */
export function periodFor(row: Pick<Drawable, "frequency">, months: number): number {
  const options: readonly number[] = PERIODS[row.frequency];
  return options.includes(months) ? months : options.reduce((a, b) => (Math.abs(b - months) < Math.abs(a - months) ? b : a));
}
