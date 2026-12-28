/**
 * Un color por tipo de bono, el mismo en todos los gráficos. Los valores están en `globals.css` (`--asset-*`).
 * El orden es el validado para daltonismo: en barras contiguas o apiladas conviene respetarlo.
 */
export const ASSET_COLOR = {
  fija: "var(--asset-fija)",
  cer: "var(--asset-cer)",
  tamar: "var(--asset-tamar)",
  dual: "var(--asset-dual)",
  linked: "var(--asset-linked)",
  leyArg: "var(--asset-ley-arg)",
  leyNy: "var(--asset-ley-ny)",
  bopreal: "var(--asset-bopreal)",
} as const;

/** Un subtipo que comparte gráfico con el principal: el mismo color, aclarado (BONCAP junto a LECAP). */
export const lighter = (color: string) => `color-mix(in srgb, ${color} 40%, white)`;
