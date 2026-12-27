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

export interface LabelStyle {
  /** Lo que ocupan una letra y un renglón, en píxeles. */
  charPx: number;
  heightPx: number;
  /** Aire entre una etiqueta y los puntos que no son el suyo. */
  clearPx: number;
  /** De qué lado se prueba primero. */
  sides: readonly LabelSide[];
}
/** El de las curvas: letra de 0.625rem, en la computadora. */
const CURVE_STYLE: LabelStyle = { charPx: 6.6, heightPx: 12, clearPx: 0, sides: ["top", "bottom", "right", "left"] };
const DOT_PX = 7;
const GAP_PX = 4;
/** Del centro del punto al borde de su etiqueta. */
const REACH_PX = DOT_PX + GAP_PX;

function labelBox(p: LabelInput, side: LabelSide, { charPx, heightPx }: LabelStyle): Box {
  const w = p.label.length * charPx + 4;
  if (side === "top" || side === "bottom") {
    const y0 = side === "top" ? p.y - REACH_PX - heightPx : p.y + REACH_PX;
    return { x0: p.x - w / 2, x1: p.x + w / 2, y0, y1: y0 + heightPx };
  }
  const x0 = side === "right" ? p.x + REACH_PX : p.x - REACH_PX - w;
  return { x0, x1: x0 + w, y0: p.y - heightPx / 2, y1: p.y + heightPx / 2 };
}

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

interface Size {
  width: number;
  height: number;
}

function placeNear(points: readonly LabelInput[], size: Size, style: LabelStyle) {
  const taken = new Map<string, Box>();
  const sides = new Map<string, LabelSide>();
  const isFree = (box: Box, own: number, clear: number) => {
    const reach = DOT_PX + clear;
    return (
      ![...taken.values()].some((t) => overlaps(t, box)) &&
      !points.some((p, i) => i !== own && overlaps({ x0: p.x - reach, x1: p.x + reach, y0: p.y - reach, y1: p.y + reach }, box))
    );
  };
  points.forEach((p, i) => {
    if (!p.label) return;
    for (const side of style.sides) {
      const box = labelBox(p, side, style);
      if (box.x0 < -style.charPx || box.x1 > size.width + style.charPx * 2 || box.y0 < -style.heightPx || box.y1 > size.height) continue;
      if (!isFree(box, i, style.clearPx)) continue;
      taken.set(p.key, box);
      sides.set(p.key, side);
      return;
    }
  });
  return { sides, taken, isFree };
}

/**
 * Elige de qué lado va la etiqueta de cada punto para que no pise a otra etiqueta ni a otro
 * punto. La que no entra de ningún lado queda afuera del mapa: su dato sigue en el tooltip.
 */
export const placeLabels = (points: readonly LabelInput[], size: Size): Map<string, LabelSide> => placeNear(points, size, CURVE_STYLE).sides;

/** Dónde se escribe una etiqueta: el centro de su caja, en píxeles. */
export interface LabelSpot {
  x: number;
  y: number;
  /** Quedó lejos de su punto: la une una línea, que termina acá. null: está al lado. */
  leader: { x: number; y: number } | null;
  /** La línea pasa pegada a otro punto: no había por dónde esquivarlo. */
  isTight?: boolean;
}

const DIRECTIONS = Array.from({ length: 24 }, (_, i) => (i * Math.PI) / 12);
const LEADER_STEPS_PX = [22, 28, 35, 43, 52, 62, 74, 88, 104, 122];
/** Cada cuánto se mira si la línea pisa algo, y el aire que deja. */
const LINE_STEP_PX = 4;
const LINE_AIR_PX = 2;
const clamp = (value: number, from: number, to: number) => Math.min(to, Math.max(from, value));

/** Una pasada: al lado de su punto las que entran, en el orden en que llegan, y con una línea las demás. */
function spotsInOrder(points: readonly LabelInput[], size: Size, style: LabelStyle): Map<string, LabelSpot> {
  const { taken, isFree } = placeNear(points, size, style);
  const spots = new Map<string, LabelSpot>();
  for (const [key, b] of taken) spots.set(key, { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, leader: null });

  /** La línea nunca pasa por arriba de otro nombre, y se aleja `air` de los otros puntos. */
  const isLineClear = (own: number, end: { x: number; y: number }, air: number) => {
    const { x, y } = points[own];
    const steps = Math.ceil(Math.hypot(end.x - x, end.y - y) / LINE_STEP_PX);
    return Array.from({ length: steps }, (_, k) => (k + 1) / steps).every((share) => {
      const [lx, ly] = [x + (end.x - x) * share, y + (end.y - y) * share];
      const spot = { x0: lx - LINE_AIR_PX, x1: lx + LINE_AIR_PX, y0: ly - LINE_AIR_PX, y1: ly + LINE_AIR_PX };
      return ![...taken.values()].some((t) => overlaps(t, spot)) && !points.some((p, i) => i !== own && Math.hypot(p.x - lx, p.y - ly) < air);
    });
  };

  const placeAway = (p: LabelInput, i: number, air: number): LabelSpot | null => {
    const half = { w: (p.label.length * style.charPx) / 2 + 2, h: style.heightPx / 2 };
    for (const distance of LEADER_STEPS_PX) {
      for (const angle of DIRECTIONS) {
        const [x, y] = [p.x + Math.cos(angle) * (distance + half.w / 2), p.y - Math.sin(angle) * distance];
        const box = { x0: x - half.w, x1: x + half.w, y0: y - half.h, y1: y + half.h };
        if (box.x0 < 0 || box.x1 > size.width || box.y0 < 0 || box.y1 > size.height || !isFree(box, i, 0)) continue;
        const leader = { x: clamp(p.x, box.x0, box.x1), y: clamp(p.y, box.y0, box.y1) };
        if (!isLineClear(i, leader, air)) continue;
        taken.set(p.key, box);
        return { x, y, leader, isTight: air < DOT_PX };
      }
    }
    return null;
  };

  // Un punto rodeado no tiene salida limpia: recién ahí la línea puede rozar a otro.
  for (const air of [DOT_PX, DOT_PX / 2, 0]) {
    points.forEach((p, i) => {
      if (!p.label || spots.has(p.key)) return;
      const spot = placeAway(p, i, air);
      if (spot) spots.set(p.key, spot);
    });
  }
  return spots;
}

/** Cuánto molesta una etiqueta: nada al lado de su punto, más cuanto más larga la línea o si roza otro punto, y mucho si no está. */
function costOf(p: LabelInput, spots: Map<string, LabelSpot>): number {
  const spot = spots.get(p.key);
  if (!spot) return p.label ? 1000 : 0;
  return spot.leader ? (spot.isTight ? 200 : 50) + Math.hypot(spot.leader.x - p.x, spot.leader.y - p.y) : 0;
}

const ATTEMPTS = 16;

/**
 * Como `placeLabels`, pero sin dejar a ninguno sin nombre: la que no entra al lado de su punto se aleja lo justo.
 * Prueba varias veces, dándoles el primer turno a las que quedaron peor, y se queda con el mejor reparto.
 */
export function placeAllLabels(points: readonly LabelInput[], size: Size, style: LabelStyle): Map<string, LabelSpot> {
  let order = [...points];
  let best = { spots: new Map<string, LabelSpot>(), cost: Infinity };
  for (let attempt = 0; attempt < ATTEMPTS && best.cost > 0; attempt++) {
    const spots = spotsInOrder(order, size, style);
    const costs = new Map(order.map((p) => [p.key, costOf(p, spots)]));
    const cost = [...costs.values()].reduce((sum, c) => sum + c, 0);
    if (cost < best.cost) best = { spots, cost };
    order = [...order.filter((p) => costs.get(p.key)! > 0), ...order.filter((p) => costs.get(p.key) === 0)];
  }
  return best.spots;
}
