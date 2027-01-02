import { NextResponse } from "next/server";
import { rejectUnauthorizedCron } from "@/lib/cronAuth";
import { captureSampleClass } from "@/lib/equity/capture";

export const dynamic = "force-dynamic";
/** Tres intentos a Data912, el respaldo y la base. */
export const maxDuration = 60;

/**
 * Guarda último, volumen y puntas con su tamaño de todos los bonos, letras y ONs. Corre tres veces con la
 * rueda abierta, porque las puntas que quedan después ya no son operables, y una pasadas las 17, para el
 * cierre. La última en rueda va a las 16 en punto: Vercel puede demorarla casi una hora. Las
 * tasas y las señales no se guardan: salen de estos precios, con la regla que esté vigente al calcularlas.
 */
export async function GET(req: Request) {
  const rejected = rejectUnauthorizedCron(req);
  if (rejected) return rejected;

  const now = new Date();
  const [bonds, corporates] = await Promise.all([captureSampleClass("bond", now), captureSampleClass("corporate", now)]);
  const failed = [bonds, corporates].filter((r) => r.status === "failed");
  const status = failed.length === 0 ? 200 : failed.some((r) => r.stage === "store") ? 503 : 502;
  return NextResponse.json({ ok: failed.length === 0, at: now.toISOString(), bonds, corporates }, { status });
}
