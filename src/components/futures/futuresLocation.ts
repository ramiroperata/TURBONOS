/** La sección de Futuros va en la dirección, para volver o compartirla: ?view=futuros&sec=pases */
export const FUTURES_SECTIONS = [
  { id: "contratos", label: "Contratos" },
  { id: "pases", label: "Pases" },
] as const;
export type FuturesSection = (typeof FUTURES_SECTIONS)[number]["id"];

const PARAM = "sec";

export const readFuturesSection = (params: URLSearchParams): FuturesSection =>
  FUTURES_SECTIONS.find((s) => s.id === params.get(PARAM))?.id ?? "contratos";

export function writeFuturesSection(params: URLSearchParams, section: FuturesSection): void {
  if (section === "contratos") params.delete(PARAM);
  else params.set(PARAM, section);
}
