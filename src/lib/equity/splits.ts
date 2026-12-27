import { corporateActionsOf } from "@/lib/equity/catalog";
import type { FeedKey, PriceAdjustment } from "@/types/portfolio";

/** Un split cargado y uno deducido del precio son el mismo si están a menos de estos días. */
const SAME_SPLIT_DAYS = 7;
const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

/**
 * Por cuánto hay que multiplicar un importe por acción de `dateISO` para llevarlo a acciones de hoy. Cuenta los splits
 * del catálogo aunque la fuente de precios ya los traiga corregidos: el aviso del dividendo no lo está.
 */
export function perShareFactor(key: FeedKey, dateISO: string, todayISO: string, adjustments: readonly PriceAdjustment[]): number {
  const known = corporateActionsOf(key).filter((a) => a.kind !== "ratio" && a.factor !== null && a.date <= todayISO);
  const deduced = adjustments.filter((a) => a.key === key && !known.some((k) => daysBetween(k.date, a.date) <= SAME_SPLIT_DAYS));
  return [...known, ...deduced].reduce((f, a) => (dateISO < a.date ? f * (a.factor ?? 1) : f), 1);
}
