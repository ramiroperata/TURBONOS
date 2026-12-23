import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

function isValidBearerToken(authHeader: string | null, secret: string): boolean {
  if (!authHeader) return false;
  const expected = Buffer.from(`Bearer ${secret}`, "utf8");
  const received = Buffer.from(authHeader, "utf8");
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

/**
 * Las tareas programadas escriben en la base: solo corren con el `CRON_SECRET` que manda Vercel.
 * Devuelve la respuesta de rechazo, o null si el pedido puede seguir.
 */
export function rejectUnauthorizedCron(req: Request): NextResponse | null {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    if (process.env.NODE_ENV === "development") return null;
    return NextResponse.json({ ok: false, error: "CRON_SECRET not configured" }, { status: 500 });
  }
  if (!isValidBearerToken(req.headers.get("authorization"), cronSecret)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  return null;
}
