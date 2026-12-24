export type LabelSide = "top" | "bottom" | "right" | "left";

interface LabelInput {
  key: string;
  label: string;
  /** Posición del punto en píxeles, con y hacia abajo. */
  x: number;
  y: number;
}

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const SIDES: LabelSide[] = ["top", "bottom", "right", "left"];
const CHAR_PX = 6.6;
const HEIGHT_PX = 12;
const DOT_PX = 7;
const GAP_PX = 4;

function labelBox(p: LabelInput, side: LabelSide): Box {
  const w = p.label.length * CHAR_PX + 4;
  const reach = DOT_PX + GAP_PX;
  if (side === "top" || side === "bottom") {
    const y0 = side === "top" ? p.y - reach - HEIGHT_PX : p.y + reach;
    return { x0: p.x - w / 2, x1: p.x + w / 2, y0, y1: y0 + HEIGHT_PX };
  }
  const x0 = side === "right" ? p.x + reach : p.x - reach - w;
  return { x0, x1: x0 + w, y0: p.y - HEIGHT_PX / 2, y1: p.y + HEIGHT_PX / 2 };
}

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * Elige de qué lado va la etiqueta de cada punto para que no pise a otra etiqueta ni a otro
 * punto. La que no entra de ningún lado queda afuera del mapa: su dato sigue en el tooltip.
 */
export function placeLabels(points: LabelInput[], size: { width: number; height: number }): Map<string, LabelSide> {
  const dots = points.map((p) => ({ x0: p.x - DOT_PX, x1: p.x + DOT_PX, y0: p.y - DOT_PX, y1: p.y + DOT_PX }));
  const taken: Box[] = [];
  const out = new Map<string, LabelSide>();
  points.forEach((p, i) => {
    if (!p.label) return;
    for (const side of SIDES) {
      const box = labelBox(p, side);
      if (box.x0 < -CHAR_PX || box.x1 > size.width + CHAR_PX * 2 || box.y0 < -HEIGHT_PX || box.y1 > size.height) continue;
      if (taken.some((t) => overlaps(t, box)) || dots.some((d, j) => j !== i && overlaps(d, box))) continue;
      taken.push(box);
      out.set(p.key, side);
      return;
    }
  });
  return out;
}
