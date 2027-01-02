/** Para el cartel de ayuda que acompaña a la marca. */
export const UNTESTED_HELP =
  "Sin probar: nadie midió acá si seguir esta regla en el pasado habría ganado plata. El umbral es un criterio, no un resultado.";

/** Marca una señal cuya regla no tiene prueba histórica en la app. */
export function UntestedMark() {
  return (
    <span
      data-untested
      title={UNTESTED_HELP}
      className="inline-block whitespace-nowrap rounded border border-dashed border-[var(--border-strong)] bg-[var(--surface-panel)] px-1 font-sans text-[0.625rem] font-semibold normal-case leading-4 tracking-normal text-[var(--ink-secondary)]"
    >
      Sin probar
    </span>
  );
}
