import { topicOf, type MacroTopicId } from "@/components/macro/sections";
import type { OverviewRowId } from "@/engine/macro/overviewTable";

/** Tarjeta con el detalle de cada renglón, en el monitoreo general y en la pantalla de mesa. */
const ROW_CARD: Record<OverviewRowId, string> = {
  dolar: "macro-bandas",
  techo: "macro-futuros",
  mep: "macro-brechas",
  ccl: "macro-brechas",
  "brecha-mep": "macro-brechas",
  brecha: "macro-brechas",
  canje: "macro-brechas",
  caucion: "macro-pesos",
  baibar: "macro-pesos",
  tamar: "macro-pesos",
  "fija-corta": "macro-empate-inflacion",
  "fija-larga": "macro-empate-inflacion",
  "cer-corto": "macro-empate-inflacion",
  "cer-largo": "macro-eleccion-tramos",
  al30: "macro-riesgo",
  gd35: "macro-riesgo",
  "forward-eleccion": "macro-eleccion-tramos",
  riesgo: "macro-riesgo",
  reservas: "macro-puente",
  netas: "macro-netas",
  supernetas: "macro-netas",
  compras: "macro-compras",
  depositos: "macro-dolares",
  pesos: "macro-pesos",
  inflacion: "macro-ipc",
  nucleo: "macro-ipc",
  interanual: "macro-ipc",
  emae: "macro-actividad",
  "emae-interanual": "macro-actividad",
  saldo: "macro-comercio",
  exportaciones: "macro-comercio",
  importaciones: "macro-comercio",
  "fiscal-primario": "macro-fiscal-meta",
  "fiscal-financiero": "macro-fiscal-mes",
  treasury: "macro-treasury",
  real: "macro-real",
  agro: "macro-materias-primas",
  hidrocarburos: "macro-materias-primas",
};

/** El tema y la tarjeta que abre un renglón. */
export function placeOf(id: OverviewRowId): { topic: MacroTopicId; card: string } | null {
  const card = ROW_CARD[id];
  const topic = topicOf(card);
  return topic && { topic, card };
}
