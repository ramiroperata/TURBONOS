import type { CalendarCategory, CalendarSource, ImpactScores, InstrumentTag, MarketTag } from "@/types/calendar";
import type { ReleaseId } from "@/types/macro";
import type { BondType } from "@/types/turbonos";

/** Con qué etiqueta del calendario va cada tipo de bono. */
export const FAMILY_TAG: Readonly<Record<BondType, InstrumentTag>> = {
  FIXED: "Tasa fija",
  CER: "CER",
  TAMAR: "TAMAR",
  DUAL_CER_TAMAR: "Duales",
  DUAL_TAMAR_DL: "Duales",
  DOLLAR_LINKED: "Dólar linked",
  HARD_DOLLAR: "Soberanos en dólares",
  BOPREAL: "BOPREAL",
};

/** Lo que comparten todos los eventos de un mismo tipo: puntaje, instrumentos y por qué se miran. */
export interface EventProfile {
  scores: ImpactScores;
  instruments: InstrumentTag[];
  markets: MarketTag[];
  operational: string | null;
  relevance: string | null;
}

export const score = (operativa: number, macro: number, liquidez: number, volatilidad: number, posiciones: number): ImpactScores => ({
  operativa,
  macro,
  liquidez,
  volatilidad,
  posiciones,
});

/** Todo lo que se opera al contado en BYMA. */
export const ALL_LOCAL: InstrumentTag[] = [
  "Tasa fija",
  "CER",
  "TAMAR",
  "Duales",
  "Dólar linked",
  "Soberanos en dólares",
  "BOPREAL",
  "ONs",
  "Acciones",
  "CEDEARs",
  "Cauciones",
  "Opciones",
];
export const PESOS: InstrumentTag[] = ["Tasa fija", "CER", "TAMAR", "Duales", "Dólar linked"];
const LOCAL_RISK: InstrumentTag[] = ["Soberanos en dólares", "BOPREAL", "ONs", "Acciones", "CEDEARs"];

const release = (scores: ImpactScores, instruments: InstrumentTag[], relevance: string): EventProfile => ({
  scores,
  instruments,
  markets: ["BYMA"],
  operational: null,
  relevance,
});

const DEFAULT_RELEASE = release(score(0, 1, 0, 0, 0), ["Soberanos en dólares"], "Completa el cuadro de la economía. Rara vez cambia precios por sí solo.");

const RELEASES: Partial<Record<ReleaseId, EventProfile>> = {
  ipc: release(
    score(0, 3, 1, 3, 2),
    ["CER", "Tasa fija", "Duales", "Dólar linked"],
    "Define el CER de las semanas siguientes. Un dato distinto del esperado cambia la inflación que descuentan los bonos CER contra la tasa fija."
  ),
  rem: release(score(0, 2, 0, 1, 1), ["CER", "Tasa fija", "TAMAR", "Dólar linked"], "Actualiza la inflación, la tasa y el dólar que espera el mercado: es la vara contra la que se comparan los datos."),
  emae: release(score(0, 2, 0, 1, 1), ["Acciones", "Soberanos en dólares"], "Mide la actividad del mes, que pesa en la recaudación y en las ganancias de las empresas."),
  ica: release(score(0, 2, 0, 1, 0), ["Dólar linked", "Futuros de dólar", "Soberanos en dólares"], "El saldo comercial es una de las fuentes de dólares del país."),
  cambios: release(score(0, 2, 0, 1, 0), ["Dólar linked", "Futuros de dólar", "Soberanos en dólares"], "Muestra quién compró y vendió dólares en el mercado oficial."),
  "planilla-reservas": release(score(0, 2, 0, 1, 0), ["Soberanos en dólares", "BOPREAL"], "Permite calcular las reservas netas y lo que hay que pagar en dólares en los próximos meses."),
  fiscal: release(score(0, 2, 0, 1, 1), ["Soberanos en dólares", "Tasa fija", "CER"], "Muestra si el Tesoro llega a la meta con el FMI y cuánto necesita renovar o emitir en pesos."),
  pbi: release(score(0, 2, 0, 1, 1), ["Acciones", "Soberanos en dólares"], "Confirma o corrige lo que venía mostrando el EMAE."),
  mayoristas: release(score(0, 1, 0, 0, 0), ["CER"], "Suele adelantar parte de los precios al consumidor. No entra en el CER."),
  salarios: release(score(0, 1, 0, 0, 0), ["CER"], "Pesa en el consumo y en la inflación de servicios."),
  industria: release(score(0, 1, 0, 0, 0), ["Acciones"], "Adelanta parte del EMAE del mismo mes."),
  construccion: release(score(0, 1, 0, 0, 0), ["Acciones"], "Adelanta parte del EMAE del mismo mes y toca a las cementeras y constructoras."),
  "balanza-pagos": release(score(0, 2, 0, 0, 0), ["Soberanos en dólares", "BOPREAL"], "Muestra cómo se financió la cuenta corriente."),
};

/** El puntaje de una publicación nueva es el más bajo hasta que alguien le escriba el suyo. */
export const releaseProfile = (id: ReleaseId): EventProfile => RELEASES[id] ?? DEFAULT_RELEASE;

export type GlobalKind = "fomc" | "fomc-estrategia" | "nfp" | "cpi" | "pce" | "wasde" | "copom";

interface GlobalProfile extends EventProfile {
  title: string;
  org: string;
  subcategory: string;
  description: string;
  /** Qué mes o edición cubre, si la clave es un mes. */
  hasPeriod: boolean;
  tentative?: string;
}

const US = (scores: ImpactScores, instruments: InstrumentTag[], relevance: string): EventProfile => ({ scores, instruments, markets: ["EE.UU.", "BYMA"], operational: null, relevance });

export const GLOBAL: Readonly<Record<GlobalKind, GlobalProfile>> = {
  fomc: {
    ...US(score(0, 3, 1, 3, 1), LOCAL_RISK, "Mueve los rendimientos de los bonos del Tesoro de EE.UU., contra los que se mide el riesgo país."),
    title: "Decisión de tasa de la Fed",
    org: "Reserva Federal",
    subcategory: "Tasa de interés",
    description: "Segundo día de la reunión del FOMC: comunicado con la decisión de tasa.",
    hasPeriod: false,
    tentative: "La Fed da cada fecha como tentativa hasta que la confirma en la reunión anterior.",
  },
  "fomc-estrategia": {
    ...US(score(0, 1, 0, 1, 0), LOCAL_RISK, "Puede cambiar cómo se leen las decisiones de tasa siguientes."),
    title: "Reunión de la Fed sin anuncio de tasa",
    org: "Reserva Federal",
    subcategory: "Tasa de interés",
    description: "Reunión del FOMC dedicada a su estrategia.",
    hasPeriod: false,
    tentative: "La Fed da cada fecha como tentativa hasta que la confirma en la reunión anterior.",
  },
  nfp: {
    ...US(score(0, 2, 1, 2, 0), LOCAL_RISK, "Es el dato de empleo que más pesa en lo que se espera de la Fed."),
    title: "Empleo de EE.UU.",
    org: "BLS",
    subcategory: "Dato de EE.UU.",
    description: "Creación de empleo no agrícola, desempleo y salarios.",
    hasPeriod: true,
  },
  cpi: {
    ...US(score(0, 3, 1, 2, 1), LOCAL_RISK, "Cambia lo que se espera de la Fed y, con eso, los rendimientos contra los que se mide el riesgo país."),
    title: "Inflación de EE.UU. (CPI)",
    org: "BLS",
    subcategory: "Dato de EE.UU.",
    description: "Índice de precios al consumidor.",
    hasPeriod: true,
  },
  pce: {
    ...US(score(0, 2, 0, 1, 0), LOCAL_RISK, "Es la medida de inflación que usa la Fed para su meta."),
    title: "Inflación PCE de EE.UU.",
    org: "BEA",
    subcategory: "Dato de EE.UU.",
    description: "Ingresos y gastos personales, con el índice de precios PCE.",
    hasPeriod: true,
  },
  wasde: {
    ...US(score(0, 1, 0, 2, 0), ["Agro"], "Mueve los precios de la soja, el maíz y el trigo, de donde sale buena parte de los dólares del agro."),
    title: "Informe WASDE del USDA",
    org: "USDA",
    subcategory: "Commodities",
    description: "Oferta y demanda mundial de granos.",
    hasPeriod: false,
  },
  copom: {
    ...US(score(0, 1, 0, 1, 0), ["CEDEARs"], "Mueve el real y las acciones de Brasil, el principal socio comercial."),
    markets: ["BYMA"],
    title: "Decisión de tasa de Brasil (Copom)",
    org: "Banco Central do Brasil",
    subcategory: "Tasa de interés",
    description: "Segundo día de la reunión del Copom: decisión sobre la Selic, después del cierre.",
    hasPeriod: false,
    tentative: "Tomada de la prensa, que reproduce el calendario del banco central.",
  },
};

export const source = (name: string, url: string | null): CalendarSource => ({ name, url });

export const CATEGORY_LABEL: Readonly<Record<CalendarCategory, string>> = {
  MERCADO: "Mercado",
  TESORO: "Licitaciones",
  MACRO: "Datos económicos",
  PAGOS: "Pagos de deuda",
  DERIVADOS: "Derivados",
  REGULACION: "Regulación",
  INTERNACIONAL: "Internacional",
  CORPORATIVO: "Empresas",
};
