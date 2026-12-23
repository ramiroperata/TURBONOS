import { toTimestamp } from "@/engine/macro/chartRows";
import { priceTags, type DeskChartModel, type LineRole } from "@/engine/macro/deskChart";
import { formatNumberAR } from "@/lib/format";

/** Color y trazo de cada línea: los mismos en la página y en la imagen. */
export const LINE_STYLE: Record<LineRole, { color: string; dash?: [number, number]; width: number }> = {
  main: { color: "--data-series-1", width: 2 },
  versus: { color: "--data-series-2", width: 2 },
  ahead: { color: "--data-series-1", dash: [4, 4], width: 2 },
  limit: { color: "--ink-secondary", dash: [6, 4], width: 1.5 },
};

export interface ImageTexts {
  title: string;
  value: string;
  subtitle: string;
  /** Título de cada cuadro. El primero no lleva: es el de la imagen. */
  panes: readonly string[];
  source: string;
}

const WIDTH = 1200;
const HEIGHT = 675;
const SCALE = 2;
const PAD = 36;
const PLOT = { left: PAD + 62, right: WIDTH - PAD - 104, top: 148, bottom: HEIGHT - 84 };
const PANE_GAP = 40;

/** El gráfico como imagen, para pegar en un chat o en un mail. Va con título, período, fuente y fecha: se tiene que entender solo. */
export async function drawDeskImage(model: DeskChartModel, texts: ImageTexts): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH * SCALE;
  canvas.height = HEIGHT * SCALE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("El navegador no puede dibujar la imagen");
  const css = getComputedStyle(document.body);
  const color = (name: string) => css.getPropertyValue(name).trim();
  const sans = css.fontFamily;
  const mono = `${css.getPropertyValue("--font-plex-mono")}, monospace`;
  const text = (value: string, x: number, y: number, font: string, ink: string, align: CanvasTextAlign = "left") => {
    ctx.font = font;
    ctx.fillStyle = color(ink);
    ctx.textAlign = align;
    ctx.fillText(value, x, y);
    return ctx.measureText(value).width;
  };

  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = color("--surface-panel");
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.textBaseline = "alphabetic";
  text(texts.title, PAD, 50, `600 22px ${sans}`, "--ink-primary");
  const width = text(texts.value, PAD, 90, `600 32px ${mono}`, "--ink-primary");
  text(texts.subtitle, PAD + width + 16, 90, `16px ${sans}`, "--ink-secondary");
  text(texts.source, PAD, HEIGHT - 26, `14px ${sans}`, "--ink-secondary");
  text("TURBONOS", WIDTH - PAD, HEIGHT - 26, `600 14px ${sans}`, "--ink-secondary", "right");

  let x = PAD;
  for (const line of model.panes.flatMap((p) => p.lines)) {
    const style = LINE_STYLE[line.role];
    ctx.strokeStyle = color(style.color);
    ctx.lineWidth = style.width;
    ctx.setLineDash(style.dash ?? []);
    ctx.beginPath();
    ctx.moveTo(x, 117);
    ctx.lineTo(x + 20, 117);
    ctx.stroke();
    x += 28 + text(line.label, x + 28, 122, `15px ${sans}`, "--ink-secondary") + 24;
  }

  const from = toTimestamp(model.fromISO);
  const span = toTimestamp(model.untilISO) - from || 1;
  const xOf = (dateISO: string) => PLOT.left + ((toTimestamp(dateISO) - from) / span) * (PLOT.right - PLOT.left);
  const available = PLOT.bottom - PLOT.top - PANE_GAP * (model.panes.length - 1);
  const heights = model.panes.length > 1 ? [available * 0.62, available * 0.38] : [available];
  let top = PLOT.top;
  model.panes.forEach((pane, i) => {
    const height = heights[i];
    const [lo, hi] = pane.axis.domain;
    const yOf = (v: number) => top + (1 - (v - lo) / (hi - lo)) * height;
    if (texts.panes[i]) text(texts.panes[i], PAD, top - 12, `15px ${sans}`, "--ink-secondary");
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = color("--border-hairline");
    for (const tick of pane.axis.ticks) {
      ctx.beginPath();
      ctx.moveTo(PLOT.left, yOf(tick));
      ctx.lineTo(PLOT.right, yOf(tick));
      ctx.stroke();
      text(formatNumberAR(tick, pane.axis.decimals), PLOT.left - 10, yOf(tick) + 5, `14px ${mono}`, "--ink-secondary", "right");
    }
    for (const { role, points } of pane.lines) {
      const style = LINE_STYLE[role];
      ctx.strokeStyle = color(style.color);
      ctx.lineWidth = style.width;
      ctx.lineJoin = "round";
      ctx.setLineDash(style.dash ?? []);
      ctx.beginPath();
      points.forEach(([date, value], j) => (j === 0 ? ctx.moveTo(xOf(date), yOf(value)) : ctx.lineTo(xOf(date), yOf(value))));
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const { line, at, labelAt } of priceTags(pane, 20 / height)) {
      ctx.fillStyle = color(LINE_STYLE[line.role].color);
      ctx.beginPath();
      ctx.arc(xOf(at[0]), yOf(at[1]), 4, 0, 2 * Math.PI);
      ctx.fill();
      const style = LINE_STYLE[line.role];
      ctx.strokeStyle = color(style.color);
      ctx.lineWidth = 2;
      ctx.setLineDash(style.dash ? [4, 2] : []);
      ctx.beginPath();
      ctx.moveTo(PLOT.right + 8, yOf(labelAt));
      ctx.lineTo(PLOT.right + 18, yOf(labelAt));
      ctx.stroke();
      ctx.setLineDash([]);
      text(line.last, PLOT.right + 23, yOf(labelAt) + 5, `600 15px ${mono}`, "--ink-primary");
    }
    top += height + PANE_GAP;
  });
  ctx.strokeStyle = color("--border-strong");
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(PLOT.left, PLOT.bottom);
  ctx.lineTo(PLOT.right, PLOT.bottom);
  ctx.stroke();
  for (const { date, label } of model.ticks) text(label, xOf(date), PLOT.bottom + 22, `14px ${mono}`, "--ink-secondary", "center");

  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No se pudo armar la imagen"))), "image/png"));
}

/** Copia la imagen. Si el navegador no deja, la baja como archivo. */
export async function copyImage(image: Promise<Blob>, fileName: string): Promise<"Copiada" | "Descargada"> {
  try {
    // Safari exige crear el ClipboardItem en el mismo clic, con la imagen todavía en camino.
    await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
    return "Copiada";
  } catch {
    const url = URL.createObjectURL(await image);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return "Descargada";
  }
}

/** Copia texto y, donde se puede, también como tabla con formato. */
export async function copyTable({ text, html }: { text: string; html: string }): Promise<void> {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({ "text/plain": new Blob([text], { type: "text/plain" }), "text/html": new Blob([html], { type: "text/html" }) }),
    ]);
  } catch {
    await navigator.clipboard.writeText(text);
  }
}
