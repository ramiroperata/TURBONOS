import { NextResponse } from "next/server";
import { rejectUnauthorizedCron } from "@/lib/cronAuth";
import { captureEquityClass } from "@/lib/equity/capture";

export const dynamic = "force-dynamic";
/** Tres intentos a Data912, IOL de respaldo y la base. */
export const maxDuration = 60;

/**
 * Guarda las puntas, el volumen y las especies D y C de acciones y CEDEARs. Corre tres veces con la rueda
 * abierta, porque al cerrar las puntas se borran, y una después de las 18:00, para el cierre y el volumen
 * del día. Va aparte de la foto de las 18:15 para que ninguna frene a la otra.
 */
export async function GET(req: Request) {
  const rejected = rejectUnauthorizedCron(req);
  if (rejected) return rejected;

  const now = new Date();
  const [stocks, cedears] = await Promise.all([captureEquityClass("stock", now), captureEquityClass("cedear", now)]);
  const failed = [stocks, cedears].filter((r) => r.status === "failed");
  const status = failed.length === 0 ? 200 : failed.some((r) => r.stage === "store") ? 503 : 502;
  return NextResponse.json({ ok: failed.length === 0, at: now.toISOString(), stocks, cedears }, { status });
}
