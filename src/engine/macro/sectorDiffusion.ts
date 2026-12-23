import type { MacroSeriesId } from "@/data/macro/catalog";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import type { MacroPoint } from "@/types/macro";

/** Los 16 rubros del EMAE, con el nombre corto que entra en una tabla. */
export const SECTORS: ReadonlyArray<{ id: MacroSeriesId; label: string }> = [
  { id: "emae-agro", label: "Agro" },
  { id: "emae-pesca", label: "Pesca" },
  { id: "emae-mineria", label: "Minas y petróleo" },
  { id: "emae-industria", label: "Industria" },
  { id: "emae-energia", label: "Electricidad, gas y agua" },
  { id: "emae-construccion", label: "Construcción" },
  { id: "emae-comercio", label: "Comercio" },
  { id: "emae-hoteles", label: "Hoteles y restaurantes" },
  { id: "emae-transporte", label: "Transporte y comunicaciones" },
  { id: "emae-bancos", label: "Bancos y seguros" },
  { id: "emae-inmobiliarias", label: "Inmobiliarias y empresas" },
  { id: "emae-administracion", label: "Administración pública" },
  { id: "emae-ensenanza", label: "Enseñanza" },
  { id: "emae-salud", label: "Salud" },
  { id: "emae-otros", label: "Otros servicios" },
  { id: "emae-impuestos", label: "Impuestos netos" },
];

/** % de los rubros que crecieron contra el mismo mes del año anterior. Sólo meses con los 16. */
export function buildSectorDiffusion(series: MacroSeriesPoints): MacroPoint[] {
  const bySector = SECTORS.map(({ id }) => new Map(series[id]));
  return series[SECTORS[0].id].flatMap(([date]): MacroPoint[] => {
    const values = bySector.map((points) => points.get(date));
    if (values.some((v) => v === undefined)) return [];
    return [[date, (values.filter((v) => v! > 0).length / values.length) * 100]];
  });
}

export interface SectorRow {
  id: MacroSeriesId;
  label: string;
  /** Contra el mismo mes del año anterior, en %. */
  value: number;
  /** El mismo número, tres meses antes. */
  threeMonthsAgo: number | null;
}

/** Del que más crece al que más cae, en el último mes con todos los rubros. */
export function listSectors(series: MacroSeriesPoints): { date: string; before: string; rows: SectorRow[] } | null {
  const date = buildSectorDiffusion(series).at(-1)?.[0];
  if (!date) return null;
  const before = endOfMonthISO(shiftMonth(date.slice(0, 7), -3));
  const at = (id: MacroSeriesId, day: string) => series[id].find(([d]) => d === day)?.[1] ?? null;
  const rows = SECTORS.map(({ id, label }) => ({ id, label, value: at(id, date)!, threeMonthsAgo: at(id, before) }));
  return { date, before, rows: rows.sort((a, b) => b.value - a.value) };
}
