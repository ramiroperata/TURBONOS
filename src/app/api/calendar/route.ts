import { after } from "next/server";
import { loadCalendar } from "@/lib/calendar/calendarFeed";
import { withRateLimit } from "@/lib/rateLimit";

/** Con el INDEC y el BCRA caídos, los plazos de cada fuente suman unos diez segundos. */
export const maxDuration = 30;

/** El calendario cambia pocas veces por día. Con una fuente caída se vuelve a probar antes. */
const FRESH_SEC = 1800;
const RETRY_SEC = 120;

async function handleGet(): Promise<Response> {
  const { calendar, save } = await loadCalendar();
  if (save) {
    after(async () => {
      try {
        await save();
      } catch (err) {
        console.warn("[calendario] No se pudo guardar:", String(err));
      }
    });
  }
  const complete = calendar.tracking && calendar.sources.every((s) => s.ok !== false);
  return Response.json(calendar, {
    headers: { "Cache-Control": `public, s-maxage=${complete ? FRESH_SEC : RETRY_SEC}, stale-while-revalidate=${FRESH_SEC}` },
  });
}

/** Límite por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "calendar", limit: 30, windowSec: 60 }, handleGet);
