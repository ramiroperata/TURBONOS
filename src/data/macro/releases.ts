import type { ReleaseId } from "@/types/macro";

/** Páginas donde cada organismo anuncia sus fechas. */
export const CALENDAR_PAGES = {
  bcra: "https://www.bcra.gob.ar/calendario-de-informes/",
  bcraReservas: "https://www.bcra.gob.ar/normas-especiales-para-la-divulgacion-de-datos-fmi/",
  /** Noticias de la Secretaría de Finanzas: el llamado y el resultado de cada licitación. */
  tesoro: "https://www.argentina.gob.ar/economia/finanzas/noticias",
  hacienda: "https://www.argentina.gob.ar/economia/sechacienda/calendariodepublicacion",
} as const;

const INDEC_MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

/** El calendario del INDEC tiene una página por mes (YYYY-MM). */
export const indecCalendarUrl = (month: string) =>
  `https://www.indec.gob.ar/Calendario/FiltrosCalendario/mes/${INDEC_MONTHS[Number(month.slice(5, 7)) - 1]}-${month.slice(0, 4)}/ES`;

export type ReleaseOrg = "INDEC" | "BCRA" | "Hacienda";

export interface ReleaseDef {
  id: ReleaseId;
  org: ReleaseOrg;
  /** Nombre en la lista de próximos datos. */
  label: string;
  /** Cómo la nombra el organismo en su calendario. */
  title: RegExp;
  /** Cuántos meses abarca el dato. */
  covers: 1 | 3 | 6;
  /** Mueve precios o cambia la lectura de esta vista: va en la lista corta. */
  main: boolean;
}

/** Las publicaciones con fecha que sigue la vista. */
export const RELEASES: readonly ReleaseDef[] = [
  { id: "ipc", org: "INDEC", label: "Inflación (IPC)", title: /^índice de precios al consumidor\b/i, covers: 1, main: true },
  { id: "ica", org: "INDEC", label: "Balanza comercial", title: /^intercambio comercial argentino \(ica\)/i, covers: 1, main: true },
  { id: "emae", org: "INDEC", label: "Actividad (EMAE)", title: /^estimador mensual de actividad económica/i, covers: 1, main: true },
  { id: "rem", org: "BCRA", label: "Encuesta REM", title: /^relevamiento de expectativas de mercado/i, covers: 1, main: true },
  {
    id: "cambios",
    org: "BCRA",
    label: "Mercado de cambios y balance cambiario",
    title: /^informe de (la )?evolución del mercado de cambios/i,
    covers: 1,
    main: true,
  },
  { id: "planilla-reservas", org: "BCRA", label: "Planilla de reservas", title: /^planilla de reservas/i, covers: 1, main: true },
  { id: "fiscal", org: "Hacienda", label: "Resultado fiscal", title: /^resultado fiscal de/i, covers: 1, main: true },
  { id: "mayoristas", org: "INDEC", label: "Precios mayoristas", title: /^sistema de índices de precios mayoristas/i, covers: 1, main: false },
  { id: "salarios", org: "INDEC", label: "Salarios", title: /^índice de salarios/i, covers: 1, main: false },
  {
    id: "industria",
    org: "INDEC",
    label: "Producción industrial",
    title: /^índice de producción industrial manufacturero/i,
    covers: 1,
    main: false,
  },
  { id: "construccion", org: "INDEC", label: "Construcción", title: /^indicadores de coyuntura de la actividad de la construcción/i, covers: 1, main: false },
  { id: "pbi", org: "INDEC", label: "PBI", title: /^informe de avance del nivel de actividad/i, covers: 3, main: true },
  { id: "desempleo", org: "INDEC", label: "Desempleo", title: /^mercado de trabajo\. tasas e indicadores/i, covers: 3, main: false },
  { id: "balanza-pagos", org: "INDEC", label: "Balanza de pagos", title: /^balanza de pagos/i, covers: 3, main: false },
  { id: "pobreza", org: "INDEC", label: "Pobreza", title: /^incidencia de la pobreza/i, covers: 6, main: false },
];

const BY_ID = new Map(RELEASES.map((def) => [def.id, def]));

export function getReleaseDef(id: ReleaseId): ReleaseDef {
  return BY_ID.get(id)!;
}
