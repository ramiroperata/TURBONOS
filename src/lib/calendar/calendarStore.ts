import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CalendarSnapshot } from "@/engine/calendar/tracking";
import { getKvConfig, kvCommand, type KvConfig } from "@/lib/kvRest";

/** Lo último que se leyó de cada fuente automática: contra eso se detectan los cambios. */
export const KV_KEY = "turbonos:calendar:v1:snapshot";
const LOCAL_FILE = path.join(process.cwd(), ".turbonos-cache", "calendar.json");

export interface CalendarBackend {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
}

const kvBackend = (kv: KvConfig): CalendarBackend => ({
  async read() {
    const reply = await kvCommand(kv, ["GET", KV_KEY]);
    return typeof reply === "string" ? reply : null;
  },
  async write(value) {
    await kvCommand(kv, ["SET", KV_KEY, value]);
  },
});

export const fileBackend = (file: string = LOCAL_FILE): CalendarBackend => ({
  async read() {
    try {
      // Solo existe en desarrollo: sin la marca, el build empaqueta todo el proyecto con la ruta.
      return await readFile(/*turbopackIgnore: true*/ file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
      throw err;
    }
  },
  async write(value) {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, value, "utf8");
    await rename(tmp, file); // escritura atómica
  },
});

export function getCalendarBackend(): CalendarBackend {
  const kv = getKvConfig();
  return kv ? kvBackend(kv) : fileBackend();
}

/** null si no hay nada guardado. Lanza si no se pudo leer o es ilegible: ahí no hay que escribir encima. */
export async function readSnapshot(backend: CalendarBackend): Promise<CalendarSnapshot | null> {
  const raw = await backend.read();
  if (raw === null) return null;
  const value = JSON.parse(raw) as Partial<CalendarSnapshot> | null;
  if (!value || typeof value.sources !== "object" || value.sources === null) throw new Error("El calendario guardado es ilegible");
  return value as CalendarSnapshot;
}
