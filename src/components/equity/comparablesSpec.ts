import {
  CHANGED_BASE,
  NO_CCL,
  NO_YEAR_BEFORE,
  type ComparableGroup,
  type ComparableMetric,
  type ComparableRow,
  type ComparableSort,
} from "@/engine/equity/comparables";
import { MULTIPLE_GAPS } from "@/engine/equity/multiples";
import { formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { NBSP } from "@/lib/macro/formatMacro";
import { moneyText, timesText } from "./company/companyFormat";

/** Qué columnas tiene cada tabla, qué dice cada una y cómo se escribe cada número. */

export type ComparableView = "multiplos" | "rentabilidad" | "deuda" | "mora";
export type ComparableColumnKey = ComparableMetric | "closeISO";

export interface ComparableColumn {
  key: ComparableColumnKey;
  label: string;
  /** Unidad o aclaración, en un segundo renglón. */
  unit?: string;
  help: string;
  /** En el celular entran cuatro columnas: se ven las del tema elegido. */
  view: ComparableView;
}

export interface ComparableTableSpec {
  group: ComparableGroup;
  title: string;
  views: ReadonlyArray<{ value: ComparableView; label: string }>;
  columns: readonly ComparableColumn[];
  hasMedian: boolean;
}

const USD_M = "US$ M";
const VIEW_LABEL: Record<ComparableView, string> = { multiplos: "Múltiplos", rentabilidad: "Rentabilidad", deuda: "Deuda", mora: "Mora" };
const viewsOf = (...values: ComparableView[]) => values.map((value) => ({ value, label: VIEW_LABEL[value] }));

type Text = Omit<ComparableColumn, "key" | "view">;
const TEXT: Record<ComparableColumnKey, Text> = {
  marketCap: { label: `Valor${NBSP}de mercado`, unit: USD_M, help: "Precio por la cantidad de acciones, en millones de dólares al CCL" },
  enterpriseValue: {
    label: "Valor empresa",
    unit: USD_M,
    help: "Valor de mercado más deuda, menos caja e inversiones corrientes, más la parte de otros accionistas en las controladas. En millones de dólares al CCL",
  },
  pe: { label: "P/E", help: "Valor de mercado sobre el resultado de 12 meses de los accionistas" },
  evEbitda: { label: "EV/EBITDA", help: "Valor empresa sobre el EBITDA de 12 meses" },
  pb: { label: "P/B", help: "Valor de mercado sobre el patrimonio de los accionistas" },
  netDebtToEbitda: { label: "Deuda neta / EBITDA", help: "Deuda menos caja e inversiones corrientes, sobre el EBITDA de 12 meses. Negativa: más caja que deuda" },
  netDebtToEv: { label: "Deuda neta / valor empresa", help: "Qué parte del valor empresa es deuda neta" },
  ebitdaMargin: { label: "Margen de EBITDA", help: "EBITDA sobre ventas, de 12 meses" },
  revenueGrowth: { label: "Ventas contra un año antes", help: "Ventas de 12 meses contra las del mismo balance del año anterior" },
  roe: { label: "ROE", help: "Resultado de 12 meses de los accionistas sobre su patrimonio promedio entre el último balance y el de un año antes" },
  roa: { label: "ROA", help: "Resultado de 12 meses sobre el activo promedio entre el último balance y el de un año antes" },
  leverage: { label: "Activo / patrimonio", help: "Activo sobre patrimonio, del último balance" },
  arrears: { label: "Mora", help: "Mora del sector privado, situación 3 a 5, sobre el total de préstamos. Del banco solo, según el BCRA" },
  coverage: { label: "Previsiones / mora", help: "Cuánto de la mora está previsionado. Del banco solo, según el BCRA" },
  closeISO: { label: "Balance", help: "Mes que cierra el último balance, con el enlace a la CNV" },
};
export const metricLabel = (key: ComparableMetric): string => TEXT[key].label;
const column = (key: ComparableColumnKey, view: ComparableView): ComparableColumn => ({ key, view, ...TEXT[key] });

export const COMPARABLE_TABLES: readonly ComparableTableSpec[] = [
  {
    group: "no_financieras",
    title: "Empresas no financieras",
    views: viewsOf("multiplos", "rentabilidad", "deuda"),
    columns: [
      column("marketCap", "multiplos"),
      column("enterpriseValue", "deuda"),
      column("pe", "multiplos"),
      column("evEbitda", "multiplos"),
      column("pb", "multiplos"),
      column("netDebtToEbitda", "deuda"),
      column("ebitdaMargin", "rentabilidad"),
      column("roe", "rentabilidad"),
      column("revenueGrowth", "rentabilidad"),
      column("closeISO", "deuda"),
    ],
    hasMedian: true,
  },
  {
    group: "bancos",
    title: "Bancos",
    views: viewsOf("multiplos", "rentabilidad", "mora"),
    columns: [
      column("marketCap", "multiplos"),
      column("pb", "multiplos"),
      column("pe", "multiplos"),
      column("roe", "rentabilidad"),
      column("roa", "rentabilidad"),
      column("leverage", "rentabilidad"),
      column("arrears", "mora"),
      column("coverage", "mora"),
      column("closeISO", "multiplos"),
    ],
    hasMedian: true,
  },
  {
    group: "otras",
    title: "Inmobiliarias y mercado",
    views: viewsOf("multiplos", "deuda"),
    columns: [
      column("marketCap", "multiplos"),
      column("enterpriseValue", "deuda"),
      column("pe", "multiplos"),
      column("pb", "multiplos"),
      column("netDebtToEv", "deuda"),
      column("roe", "multiplos"),
      column("closeISO", "deuda"),
    ],
    hasMedian: false,
  },
];

export const tableOf = (group: ComparableGroup) => COMPARABLE_TABLES.find((t) => t.group === group)!;

/** En el celular se ve una vista por vez: si la columna que ordena queda oculta, ordena la primera de las que se ven. */
export function sortForView({ columns }: ComparableTableSpec, view: ComparableView, sort: ComparableSort): ComparableSort {
  const shown = columns.filter((c) => c.view === view);
  return sort.key === "symbol" || shown.some((c) => c.key === sort.key) ? sort : { key: shown[0].key, desc: true };
}

/** Lo que se eligió en la sección. Vive arriba para no perderse al pasar de una a otra. */
export interface ComparablesPrefs {
  sector: string | null;
  sorts: Record<ComparableGroup, ComparableSort>;
  views: Record<ComparableGroup, ComparableView>;
  pair: ComparablePairId;
}
const BY_SIZE: ComparableSort = { key: "marketCap", desc: true };
export const INITIAL_COMPARABLES: ComparablesPrefs = {
  sector: null,
  sorts: { no_financieras: BY_SIZE, bancos: BY_SIZE, otras: BY_SIZE },
  views: { no_financieras: "multiplos", bancos: "multiplos", otras: "multiplos" },
  pair: "pb-roe",
};

// ---------------------------------------------------------------------------
// Los dos pares del gráfico
// ---------------------------------------------------------------------------

export type ComparablePairId = "pb-roe" | "deuda-ev";
export interface ComparablePair {
  label: string;
  title: string;
  x: ComparableMetric;
  y: ComparableMetric;
  /** Qué se lee en cada eje. */
  xTitle: string;
  yTitle: string;
  /** null: todas. */
  group: ComparableGroup | null;
}
export const COMPARABLE_PAIRS: Record<ComparablePairId, ComparablePair> = {
  "pb-roe": { label: "P/B y ROE", title: "P/B y ROE de cada empresa", x: "pb", y: "roe", xTitle: "P/B, en veces", yTitle: "ROE de 12 meses", group: null },
  "deuda-ev": {
    label: "EV/EBITDA y deuda",
    title: "EV/EBITDA y deuda de cada empresa",
    x: "netDebtToEbitda",
    y: "evEbitda",
    xTitle: "Deuda neta / EBITDA, en veces. Negativa: más caja que deuda",
    yTitle: "EV/EBITDA, en veces",
    group: "no_financieras",
  },
};

// ---------------------------------------------------------------------------
// Textos
// ---------------------------------------------------------------------------

const pct = (decimals: number, sign = false) => (value: number) => formatPct(value, decimals, sign);
const times = (decimals: number) => (value: number) => timesText(value, decimals);
const whole = (value: number) => formatNumberAR(value, 0);

/** Con los mismos decimales que en la ficha. */
export const METRIC_TEXT: Record<ComparableMetric, (value: number) => string> = {
  marketCap: whole,
  enterpriseValue: whole,
  pe: times(1),
  evEbitda: times(1),
  pb: times(2),
  netDebtToEbitda: times(2),
  netDebtToEv: pct(0),
  ebitdaMargin: pct(1),
  revenueGrowth: pct(1, true),
  roe: pct(1),
  roa: pct(1),
  leverage: times(1),
  arrears: pct(1),
  coverage: pct(0),
};

const SHORT_WHY = new Map<string, string>([
  [MULTIPLE_GAPS.perdida, "pérdida"],
  [MULTIPLE_GAPS["ebitda-negativo"], "negativo"],
  [MULTIPLE_GAPS["patrimonio-negativo"], "negativo"],
  [MULTIPLE_GAPS["sin-ebitda"], "sin EBITDA"],
  [MULTIPLE_GAPS["no-aplica-banco"], "no aplica"],
  [MULTIPLE_GAPS["no-aplica-inmobiliaria"], "no aplica"],
  [MULTIPLE_GAPS["no-aplica-mercado"], "no aplica"],
  [MULTIPLE_GAPS["no-aplica-aseguradora"], "no aplica"],
  [MULTIPLE_GAPS.participaciones, "no aplica"],
  [MULTIPLE_GAPS["empresa-negativo"], "negativo"],
  [CHANGED_BASE, "pasó a US$"],
  [NO_YEAR_BEFORE, "falta balance"],
]);

/** La causa en dos palabras, para la celda. El motivo entero va en el título. */
export function shortWhy(why: string, key: ComparableMetric, { structure }: ComparableRow): string | undefined {
  const isUnpriced = why === MULTIPLE_GAPS["sin-capitalizacion"];
  if (!isUnpriced && why !== NO_CCL) return SHORT_WHY.get(why);
  // Sin precio o sin CCL falta media fila: se dice una vez, en el valor de mercado.
  if (key !== "marketCap") return "—";
  return structure.price === null ? "sin precio" : why === NO_CCL || structure.base === "USD" ? "sin CCL" : undefined;
}

/** El signo y la unidad de un importe no se separan del número al cambiar de renglón. */
export const keepAmounts = (text: string): string =>
  text.replace(/\$ (?=\d)/g, () => `$${NBSP}`).replace(/(?<=\d) (?=(?:M|billones|millones)\b)/g, NBSP);

type Part = readonly [name: string, millions: number | null | undefined];

/** De dónde sale el número, con los importes en la moneda en que la empresa lleva sus cuentas. null: no hay cuenta que mostrar. */
export function accountText({ structure, accounts: { latest } }: ComparableRow, key: ComparableMetric, ccl: number | null): string | null {
  const { base, price, sharesM, netDebt, multiples } = structure;
  const over = ([top, a]: Part, [bottom, b]: Part) => (a == null || b == null ? null : `${top}, ${moneyText(a, base)} ÷ ${bottom}, ${moneyText(b, base)}`);
  const cap: Part = ["Valor de mercado", structure.marketCap];
  const value: Part = ["Valor empresa", structure.enterpriseValue];
  const debt: Part = ["Deuda neta", netDebt];
  switch (key) {
    case "marketCap":
      return price === null || sharesM === null
        ? null
        : `${formatMoney(price, "ARS")} × ${formatNumberAR(sharesM, sharesM >= 100 ? 0 : 1)} millones de acciones${ccl === null ? "" : `, al CCL de ${formatMoney(ccl, "ARS")}`}`;
    case "enterpriseValue":
      return structure.enterpriseValue === null
        ? null
        : [
            `Valor de mercado, ${moneyText(structure.marketCap, base)}`,
            `+ deuda, ${moneyText(structure.debt, base)}`,
            `- caja, ${moneyText(structure.liquidity, base)}`,
            ...(structure.minorityInterest ? [`+ otros accionistas de las controladas, ${moneyText(structure.minorityInterest, base)}`] : []),
          ].join(" ");
    case "pe":
      return over(cap, ["resultado de 12 meses", multiples.pe.denominator]);
    case "pb":
      return over(cap, ["patrimonio de los accionistas", multiples.pb.denominator]);
    case "evEbitda":
      return over(value, ["EBITDA de 12 meses", multiples.evEbitda.denominator]);
    case "netDebtToEbitda":
      return over(debt, ["EBITDA de 12 meses", latest?.ebitda]);
    case "netDebtToEv":
      return over(debt, ["valor empresa", structure.enterpriseValue]);
    case "ebitdaMargin":
      return over(["EBITDA de 12 meses", latest?.ebitda], ["ventas", latest?.revenue]);
    case "leverage":
      return over(["Activo", latest?.assets], ["patrimonio", latest?.equity]);
    default:
      return null;
  }
}
