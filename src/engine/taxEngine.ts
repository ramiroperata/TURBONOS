/**
 * TIR neta de impuestos (período fiscal 2026, simplificado; validar siempre con un asesor).
 *
 * Personas Humanas residentes:
 *  - Títulos públicos (soberanos USD/ARS, LECAP, CER, TAMAR, Duales, DL, BOPREAL, provinciales):
 *    exentos de Ganancias (intereses y venta) y de Bienes Personales.
 *  - ONs en USD con oferta pública: exentas de Ganancias, gravadas en Bienes Personales.
 *  - ONs en pesos: exentas de ambos.
 *  - Caución colocadora: gravada en Bienes Personales. En Ganancias el tratamiento es
 *    discutido: el impuesto cedular (arts. 95/96 LIG, 5%/15%) fue derogado desde 2020 por la
 *    Ley 27.541, así que no aplica; queda (a) escala progresiva o (b) exenta si se la asimila a
 *    un plazo fijo en pesos sin ajuste. Es una opción del perfil (caucionTreatment), no un
 *    supuesto fijo: el default conservador es la escala.
 * Personas Jurídicas: todo gravado en Ganancias a la alícuota corporativa (25%–35%); no pagan BP.
 */

import type { ModelTransparency } from "@/types/turbonos";

export type TaxpayerKind = "PH" | "PJ";

export interface TaxProfile {
  kind: TaxpayerKind;
  /** Alícuota marginal de Bienes Personales (PH): 0 si no supera el MNI, 0,5% o 0,75%. */
  bienesPersonalesPct: number;
  /** Alícuota de Ganancias: marginal de la escala (PH, para rentas gravadas) o corporativa (PJ). */
  gananciasPct: number;
  /** PH: tratamiento de la caución en Ganancias (ver encabezado). Default "escala". */
  caucionTreatment?: "escala" | "exenta";
}

export const DEFAULT_TAX_PROFILE: TaxProfile = {
  kind: "PH",
  bienesPersonalesPct: 0.75,
  gananciasPct: 35,
  caucionTreatment: "escala",
};

export type TaxCategory = "titulo_publico" | "on_usd" | "on_ars" | "caucion";

export const TAX_CATEGORY_LABEL: Record<TaxCategory, string> = {
  titulo_publico: "Título público",
  on_usd: "ON en USD",
  on_ars: "ON en pesos",
  caucion: "Caución",
};

export interface NetYieldResult {
  netYieldPct: number;
  /** Costo impositivo anual en puntos porcentuales de rendimiento. */
  taxDragPct: number;
  /** El mismo costo en pb: (TIR bruta − TIR neta) × 10.000 sobre tasas decimales. */
  taxDragBps: number;
  treatment: string;
}

export const SIMPLIFIED_TAX_WARNING =
  "Estimación simplificada período fiscal 2026: no contempla quebrantos, ajuste por inflación impositivo integral ni situación fiscal individual";

/** Arrastre impositivo en pb a partir de TIRs en %. */
export function taxDragBpsFrom(grossYieldPct: number, netYieldPct: number): number {
  return (grossYieldPct / 100 - netYieldPct / 100) * 10_000;
}

/** Perfil, reglas aplicadas y alcance de la estimación para mostrar junto a la TIR neta. */
export function taxTransparency(
  profile: TaxProfile,
  rows: Array<Pick<NetYieldRow, "category" | "treatment">> = []
): ModelTransparency {
  const kindLabel = profile.kind === "PH" ? "Persona Humana" : "Persona Jurídica";
  const rules = new Map<TaxCategory, string>();
  for (const r of rows) if (!rules.has(r.category)) rules.set(r.category, r.treatment);
  const assumptions = [
    kindLabel,
    profile.kind === "PH"
      ? `Ganancias escala ${profile.gananciasPct}% · BP ${profile.bienesPersonalesPct}%`
      : `Ganancias ${profile.gananciasPct}% (sin BP)`,
    ...Array.from(rules.entries()).map(([cat, rule]) => `${TAX_CATEGORY_LABEL[cat]}: ${rule}`),
  ];
  if (profile.kind === "PH" && rules.has("caucion")) {
    assumptions.push(
      `Caución: ${profile.caucionTreatment === "exenta" ? "exenta (criterio plazo fijo)" : "escala (criterio conservador)"}`
    );
  }
  return {
    modelLabel: "TIR neta de impuestos (régimen simplificado 2026)",
    assumptions,
    warnings: [SIMPLIFIED_TAX_WARNING],
  };
}

/**
 * Rendimiento neto aproximado: Ganancias se aplica sobre el rendimiento y Bienes Personales
 * como un costo anual sobre el valor de la tenencia (se resta en puntos porcentuales).
 */
export function computeNetYield(
  grossYieldPct: number,
  category: TaxCategory,
  profile: TaxProfile
): NetYieldResult {
  const r = computeNetYieldCore(grossYieldPct, category, profile);
  return { ...r, taxDragBps: taxDragBpsFrom(grossYieldPct, r.netYieldPct) };
}

function computeNetYieldCore(
  grossYieldPct: number,
  category: TaxCategory,
  profile: TaxProfile
): Omit<NetYieldResult, "taxDragBps"> {
  const g = Math.max(0, Math.min(100, profile.gananciasPct)) / 100;
  const bp = Math.max(0, profile.bienesPersonalesPct);

  if (profile.kind === "PJ") {
    const net = grossYieldPct > 0 ? grossYieldPct * (1 - g) : grossYieldPct;
    return {
      netYieldPct: net,
      taxDragPct: grossYieldPct - net,
      treatment: `Gravado en Ganancias (${profile.gananciasPct}%)`,
    };
  }

  switch (category) {
    case "titulo_publico":
      return { netYieldPct: grossYieldPct, taxDragPct: 0, treatment: "Exento (Ganancias y BP)" };
    case "on_ars":
      return { netYieldPct: grossYieldPct, taxDragPct: 0, treatment: "Exento (Ganancias y BP)" };
    case "on_usd": {
      const net = grossYieldPct - bp;
      return {
        netYieldPct: net,
        taxDragPct: bp,
        treatment: bp > 0 ? `Ganancias exento · BP ${bp}%` : "Ganancias exento · bajo el MNI de BP",
      };
    }
    case "caucion": {
      const exenta = profile.caucionTreatment === "exenta";
      const afterGan = exenta || grossYieldPct <= 0 ? grossYieldPct : grossYieldPct * (1 - g);
      const net = afterGan - bp;
      return {
        netYieldPct: net,
        taxDragPct: grossYieldPct - net,
        treatment: `${exenta ? "Ganancias exenta (criterio plazo fijo)" : `Ganancias escala ${profile.gananciasPct}%`}${bp > 0 ? ` · BP ${bp}%` : ""}`,
      };
    }
  }
}

export interface NetYieldRowInput {
  ticker: string;
  label: string;
  currency: "USD" | "ARS";
  category: TaxCategory;
  grossYieldPct: number;
  modifiedDuration?: number | null;
}

export interface NetYieldRow extends NetYieldRowInput, NetYieldResult {}

export function rankByNetYield(rows: NetYieldRowInput[], profile: TaxProfile): NetYieldRow[] {
  return rows
    .filter((r) => Number.isFinite(r.grossYieldPct))
    .map((r) => ({ ...r, ...computeNetYield(r.grossYieldPct, r.category, profile) }))
    .sort((a, b) => b.netYieldPct - a.netYieldPct);
}
