import { NextResponse } from "next/server";
import { historyParts, loadEquityHistory, type EquityHistoryRequest } from "@/lib/equity/historyFeed";
import { parseFeedKey } from "@/lib/portfolio/historyPayload";
import { withRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Qué se pidió, o por qué no se entiende. */
function readRequest(params: URLSearchParams): EquityHistoryRequest | string {
  const rawKey = params.get("key");
  if (rawKey !== null) {
    const parsed = parseFeedKey(rawKey);
    return parsed && parsed.kind !== "bonds" ? { key: parsed.key } : "La clave tiene que ser como stocks:GGAL o cedears:AAPL";
  }
  const list = params.get("list");
  if (list !== "stocks" && list !== "cedears") return "Pedí list=stocks, list=cedears o key=stocks:GGAL";
  const rawPart = params.get("part") ?? "0";
  const parts = historyParts(list);
  const part = /^\d{1,3}$/.test(rawPart) ? Number(rawPart) : parts;
  return part < parts ? { list, part } : `La parte tiene que ir de 0 a ${parts - 1}`;
}

async function handleGet(req: Request) {
  const request = readRequest(new URL(req.url).searchParams);
  if (typeof request === "string") return NextResponse.json({ error: request }, { status: 400 });
  const payload = await loadEquityHistory(request);
  if (!payload) {
    return NextResponse.json(
      { error: "La historia de precios no está disponible" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  // Con algo faltante, caché corta: una caída breve de una fuente no debe durar horas.
  const cacheControl = payload.isPartial
    ? "public, s-maxage=60, stale-while-revalidate=120"
    : "public, s-maxage=1800, stale-while-revalidate=21600";
  return NextResponse.json(payload, { headers: { "Cache-Control": cacheControl } });
}

/** Rate limit por IP: 60 consultas cada 60 s (ver src/lib/rateLimit.ts). Los CEDEARs son varias por carga. */
export const GET = withRateLimit({ routeKey: "equity-history", limit: 60, windowSec: 60 }, handleGet);
