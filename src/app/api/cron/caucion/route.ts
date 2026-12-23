import { NextResponse } from "next/server";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { getMarketSessionAR, isTradingOnlyDay } from "@/lib/calendarAR";
import { fetchCaucion1dTna } from "@/lib/caucionesData";
import { rejectUnauthorizedCron } from "@/lib/cronAuth";
import { upsertDailySnapshot } from "@/lib/historyStore";

export const dynamic = "force-dynamic";
/** Login, plazos y libro de IOL y, si no responde, ArgentinaDatos. */
export const maxDuration = 60;

/**
 * Guarda la caución a 1 día de la rueda, un rato antes del cierre (17 hs). Va aparte de la foto de las
 * 18:15 porque a esa hora las fuentes ya no la tienen: pasaron a la rueda siguiente. La foto completa
 * después el resto del día sin pisarla.
 */
export async function GET(req: Request) {
  const rejected = rejectUnauthorizedCron(req);
  if (rejected) return rejected;

  const date = getTodayBuenosAiresISO();
  if (getMarketSessionAR(new Date()) !== "OPEN" || isTradingOnlyDay(date)) {
    return NextResponse.json({ ok: true, skipped: true, date, reason: "Sin rueda de cauciones abierta" });
  }
  const caucion1dTna = await fetchCaucion1dTna(date);
  if (caucion1dTna === null) {
    console.error("[cron/caucion] Sin tasa a 1 día para guardar");
    return NextResponse.json({ ok: false, date, error: "Ni IOL ni ArgentinaDatos trajeron la caución a 1 día" }, { status: 502 });
  }
  const saved = await upsertDailySnapshot({
    date,
    capturedAt: new Date().toISOString(),
    mep: null,
    ccl: null,
    embiBps: null,
    caucion1dTna,
    ggalPctChange: null,
    familyVolumesArsM: {},
    bonds: {},
  });
  return NextResponse.json({ ok: saved.persisted, date, caucion1dTna, ...saved }, { status: saved.persisted ? 200 : 503 });
}
