import { readFileSync } from "node:fs";
import path from "node:path";

export type HeavyEquityJsonFile = "us_financials.json" | "foreign_financials.json" | "us_history.json";

const cache = new Map<HeavyEquityJsonFile, unknown>();

function resolveEquityJsonPath(fileName: HeavyEquityJsonFile): string {
  switch (fileName) {
    case "us_financials.json":
      return path.join(process.cwd(), "src", "data", "equity", "us_financials.json");
    case "foreign_financials.json":
      return path.join(process.cwd(), "src", "data", "equity", "foreign_financials.json");
    case "us_history.json":
      return path.join(process.cwd(), "src", "data", "equity", "us_history.json");
  }
}

/**
 * Lee un JSON pesado de `src/data/equity/` desde disco una sola vez por proceso,
 * evitando que Turbopack empaquete varios megabytes como literales JS en los chunks de servidor.
 * Usa rutas literales para que el rastreo de archivos incluya solo estos JSON y no todo el directorio.
 */
export function readEquityJson<T>(fileName: HeavyEquityJsonFile): T {
  if (!cache.has(fileName)) {
    cache.set(fileName, JSON.parse(readFileSync(resolveEquityJsonPath(fileName), "utf8")));
  }
  return cache.get(fileName) as T;
}
