import { NextResponse } from "next/server";
import { loadReference, MAX_REFERENCE_KEYS, parseReferenceKeys } from "@/lib/equity/referenceFeed";
import { withRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** `?keys=stocks:GGAL,stocks:YPFD`: un papel, o una canasta de partes iguales. */
async function handleGet(req: Request) {
  const keys = parseReferenceKeys(new URL(req.url).searchParams.get("keys") ?? "");
  if (!keys) {
    return NextResponse.json({ error: `Pedí hasta ${MAX_REFERENCE_KEYS} papeles, como keys=stocks:GGAL,stocks:YPFD` }, { status: 400 });
  }
  const payload = await loadReference(keys);
  if (!payload) {
    return NextResponse.json({ error: "La historia de la referencia no está disponible" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  // Sin los dividendos o con algo faltante, caché corta: una caída breve no debe durar horas.
  const isShort = payload.isPartial || payload.total === null;
  return NextResponse.json(payload, {
    headers: { "Cache-Control": isShort ? "public, s-maxage=60, stale-while-revalidate=120" : "public, s-maxage=1800, stale-while-revalidate=21600" },
  });
}

/** Rate limit por IP: 40 consultas cada 60 s. Una ficha pide una para el riesgo y hasta tres para el gráfico. */
export const GET = withRateLimit({ routeKey: "equity-reference", limit: 40, windowSec: 60 }, handleGet);
