import { macroFeed, type MacroFeed } from "@/lib/macro/macroFeed";

export interface MacroCapture {
  /** true si todas las series se leyeron en vivo y lo nuevo quedó guardado. */
  ok: boolean;
  liveSeries: number;
  totalSeries: number;
  newPoints: number;
  correctedPoints: number;
  error?: string;
}

/**
 * Lee el tablero macro y guarda lo nuevo aunque nadie abra la vista. Nunca lanza: corre junto al
 * cierre diario de precios y no lo puede frenar.
 */
export async function captureMacro(feed: MacroFeed = macroFeed): Promise<MacroCapture> {
  let result: MacroCapture = { ok: false, liveSeries: 0, totalSeries: 0, newPoints: 0, correctedPoints: 0 };
  try {
    const { board, novelties } = await feed.load({ force: true });
    const series = Object.values(board.series);
    result = {
      ok: board.complete,
      liveSeries: series.filter((s) => s.origin === "vivo").length,
      totalSeries: series.length,
      newPoints: novelties?.newPoints ?? 0,
      correctedPoints: novelties?.correctedPoints ?? 0,
    };
    await novelties?.save();
    return result;
  } catch (err) {
    console.warn("[macro] Falló la captura diaria:", String(err));
    return { ...result, ok: false, error: String(err) };
  }
}
