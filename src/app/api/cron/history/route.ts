import { NextResponse } from "next/server";
import bondsCatalogData from "@/data/bonds_catalog.json";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { rejectUnauthorizedCron } from "@/lib/cronAuth";
import { rebuildHistoryFromFeeds } from "@/lib/historyBackfillFeeds";
import { upsertDailySnapshotsBatch } from "@/lib/historyStore";
import type { BondsCatalogFile } from "@/types/turbonos";

export const dynamic = "force-dynamic";
/** Tres tandas de Data912 de hasta 10 s, más la lectura y la escritura en la base. */
export const maxDuration = 60;

/**
 * Completa las ruedas que falten (soberanos en dólares, TX28, DICP, MEP, CCL y EMBI) con los
 * cierres públicos. Corre todos los días hábiles después de la foto diaria, así la historia
 * queda guardada antes de que un cupón salga del catálogo. Nunca pisa lo ya guardado.
 */
export async function GET(req: Request) {
  const rejected = rejectUnauthorizedCron(req);
  if (rejected) return rejected;

  const { snapshots, stats, failures } = await rebuildHistoryFromFeeds({
    catalog: (bondsCatalogData as BondsCatalogFile).bonds,
    today: getTodayBuenosAiresISO(),
  });
  if (failures.length > 0) {
    console.warn("[cron/history] Fuentes sin datos:", failures.map((f) => `${f.source} (${f.reason})`).join(" · "));
  }
  if (snapshots.length === 0) {
    return NextResponse.json(
      { ok: false, error: "Sin ruedas para reconstruir: no se escribió nada", failures },
      { status: 502 }
    );
  }

  const saved = await upsertDailySnapshotsBatch(snapshots, "FILL_MISSING_ONLY");
  return NextResponse.json(
    {
      ok: saved.persisted,
      dateMin: stats.dateMin,
      dateMax: stats.dateMax,
      rebuiltDays: stats.totalDates,
      yieldsByTicker: stats.yieldsByTicker,
      failures,
      ...saved,
    },
    { status: saved.persisted ? 200 : 503 }
  );
}
