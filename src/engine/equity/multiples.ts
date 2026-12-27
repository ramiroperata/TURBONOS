import type { EquityModel } from "@/types/equityData";
import type { FundamentalBase } from "./fundamentals";

/**
 * Múltiplos de una acción. No depende de la fuente: recibe importes de los accionistas de la empresa, en una
 * sola moneda, y devuelve cada cociente con lo que lo forma, o el motivo por el que no se calcula.
 */

export const MULTIPLE_GAPS = {
  "no-aplica-banco": "En un banco la deuda es parte del negocio: este múltiplo no se aplica.",
  "no-aplica-inmobiliaria": "El EBITDA incluye el cambio de valor de campos e inmuebles, que no es caja: no se usa.",
  "no-aplica-mercado": "Su caja incluye fondos de los participantes del mercado: el valor empresa no se aplica.",
  "no-aplica-aseguradora": "Sus inversiones respaldan los seguros que tiene que pagar: ni la deuda neta ni el valor empresa se aplican.",
  perdida: "El resultado de los últimos 12 meses es una pérdida.",
  participaciones: "Más de la mitad del valor empresa son participaciones en empresas que no controla, y el EBITDA no incluye lo que ganan.",
  "empresa-negativo": "La caja neta supera al valor de mercado: el valor empresa no es positivo.",
  "ebitda-negativo": "El EBITDA de los últimos 12 meses no es positivo.",
  "patrimonio-negativo": "El patrimonio de los accionistas no es positivo.",
  "sin-capitalizacion": "Falta el precio, la cantidad de acciones o el tipo de cambio.",
  "sin-resultado": "Falta el resultado de los accionistas de algún balance de los últimos 12 meses.",
  "sin-terceros": "El balance no informa cuánto del patrimonio es de terceros.",
  "sin-deuda": "Falta la deuda o la caja del último balance.",
  "sin-ebitda": "No hay EBITDA de 12 meses: falta en algún balance o la empresa no publica con qué calcularlo.",
} as const;
export type MultipleGap = keyof typeof MULTIPLE_GAPS;

export interface Multiple {
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  /** Por qué no hay valor. */
  gap: MultipleGap | null;
}

/** Importes en millones, todos en la misma moneda. Los resultados, de 12 meses. */
export interface MultipleInputs {
  model: EquityModel;
  marketCap: number | null;
  netIncomeOwners: number | null;
  equityOwners: number | null;
  minorityInterest: number | null;
  netDebt: number | null;
  ebitda: number | null;
  /** Participaciones en empresas que no controla y que el EBITDA no incluye, a valor de libros. */
  associates?: number | null;
}

export interface Multiples {
  /** Capitalización / resultado de los accionistas. */
  pe: Multiple;
  /** Capitalización / patrimonio de los accionistas. */
  pb: Multiple;
  /** Valor empresa / EBITDA. */
  evEbitda: Multiple;
  /** Capitalización + deuda neta + parte de terceros, a valor de libros. */
  enterpriseValue: number | null;
  /** Resultado de los accionistas / capitalización, en %. Negativo si hubo pérdida. No es un rendimiento contractual. */
  earningsYieldPct: number | null;
}

function divide(numerator: number | null, denominator: number | null, gaps: { top: MultipleGap; bottom: MultipleGap; negative: MultipleGap }): Multiple {
  const gap = numerator === null ? gaps.top : denominator === null ? gaps.bottom : denominator <= 0 ? gaps.negative : null;
  return { value: gap === null ? numerator! / denominator! : null, numerator, denominator, gap };
}

export const EV_NOT_APPLICABLE: Partial<Record<EquityModel, MultipleGap>> = {
  banco: "no-aplica-banco",
  inmobiliaria: "no-aplica-inmobiliaria",
  mercado: "no-aplica-mercado",
  aseguradora: "no-aplica-aseguradora",
};

/** Con más de esto del valor empresa en participaciones, dividirlo por el EBITDA compara cosas distintas. */
const MAX_ASSOCIATES_SHARE = 0.5;

export function computeMultiples({ model, marketCap, netIncomeOwners, equityOwners, minorityInterest, netDebt, ebitda, associates }: MultipleInputs): Multiples {
  // El valor empresa de una inmobiliaria existe; lo que no sirve es compararlo con su EBITDA.
  const hasEnterpriseValue = model === "no_financiera" || model === "inmobiliaria";
  const enterpriseValue =
    !hasEnterpriseValue || marketCap === null || netDebt === null || minorityInterest === null ? null : marketCap + netDebt + minorityInterest;
  const mostlyAssociates = enterpriseValue !== null && !!associates && associates > enterpriseValue * MAX_ASSOCIATES_SHARE;
  const notApplicable = EV_NOT_APPLICABLE[model] ?? (mostlyAssociates ? "participaciones" : undefined);
  const evEbitda = (): Multiple => {
    if (notApplicable) return { value: null, numerator: null, denominator: null, gap: notApplicable };
    const multiple = divide(enterpriseValue, ebitda, {
      top: marketCap === null ? "sin-capitalizacion" : netDebt === null ? "sin-deuda" : "sin-terceros",
      bottom: "sin-ebitda",
      negative: "ebitda-negativo",
    });
    // Un cociente negativo pasaría por el más bajo de todos.
    return multiple.value !== null && multiple.value <= 0 ? { ...multiple, value: null, gap: "empresa-negativo" } : multiple;
  };
  return {
    pe: divide(marketCap, netIncomeOwners, { top: "sin-capitalizacion", bottom: "sin-resultado", negative: "perdida" }),
    pb: divide(marketCap, equityOwners, { top: "sin-capitalizacion", bottom: "sin-terceros", negative: "patrimonio-negativo" }),
    evEbitda: evEbitda(),
    enterpriseValue,
    earningsYieldPct: marketCap === null || marketCap <= 0 || netIncomeOwners === null ? null : (netIncomeOwners / marketCap) * 100,
  };
}

/** Capitalización en millones, en la base de los fundamentales. En dólares necesita el CCL: el precio es en pesos. */
export function marketCapIn(base: FundamentalBase, { priceArs, sharesM, ccl }: { priceArs: number | null; sharesM: number | null; ccl: number | null }): number | null {
  if (priceArs === null || priceArs <= 0 || sharesM === null) return null;
  if (base === "ARS") return priceArs * sharesM;
  return ccl !== null && ccl > 0 ? (priceArs * sharesM) / ccl : null;
}
