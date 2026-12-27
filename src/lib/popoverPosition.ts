/** Un rectángulo en pantalla, con el origen arriba a la izquierda. */
export interface AnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface PopoverPlacement {
  left: number;
  top: number;
  /** Lo que sobra se desplaza adentro. */
  maxHeight: number;
}

const GAP = 6;
const MARGIN = 8;

/**
 * Dónde va un cartel al lado de su ícono: abajo si entra, arriba si no, y siempre dentro de la pantalla.
 * Si no entra en ningún lado, va donde hay más lugar y se achica.
 */
export function placePopover(
  anchor: AnchorRect,
  popover: { width: number; height: number },
  viewport: { width: number; height: number }
): PopoverPlacement {
  const below = viewport.height - anchor.bottom - GAP - MARGIN;
  const above = anchor.top - GAP - MARGIN;
  const goesBelow = popover.height <= below || below >= above;
  const maxHeight = Math.max(0, goesBelow ? below : above);
  const height = Math.min(popover.height, maxHeight);
  const centered = (anchor.left + anchor.right) / 2 - popover.width / 2;
  return {
    left: Math.max(MARGIN, Math.min(centered, viewport.width - popover.width - MARGIN)),
    top: goesBelow ? anchor.bottom + GAP : anchor.top - GAP - height,
    maxHeight,
  };
}
