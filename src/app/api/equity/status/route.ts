import { NextResponse } from "next/server";
import { readLastEquitySample, type SampleClass } from "@/lib/equity/snapshotStore";
import { withRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

/** Cuándo fue la última muestra guardada y qué trajo. Sin precios: sirve para vigilar la captura. */
async function lastCapture(assetClass: SampleClass) {
  try {
    const sample = await readLastEquitySample(assetClass);
    if (!sample) return { ok: true, last: null };
    const { date, at, session, sources, columns, rows } = sample;
    const count = (...names: typeof columns) =>
      Object.values(rows).filter((row) => names.some((name) => (row[columns.indexOf(name)] ?? 0) > 0)).length;
    return {
      ok: true,
      last: { date, at, session, sources, species: Object.keys(rows).length, withBook: count("bid", "ask"), withVolume: count("volume") },
    };
  } catch (err) {
    console.warn(`[equity/status] ${assetClass}:`, String(err));
    return { ok: false, last: null };
  }
}

async function handleGet() {
  const [stocks, cedears, bonds, corporates] = await Promise.all([
    lastCapture("stock"),
    lastCapture("cedear"),
    lastCapture("bond"),
    lastCapture("corporate"),
  ]);
  return NextResponse.json(
    { stocks, cedears, bonds, corporates },
    { status: [stocks, cedears, bonds, corporates].every((c) => c.ok) ? 200 : 503, headers: { "Cache-Control": "public, s-maxage=60" } }
  );
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "equity-status", limit: 30, windowSec: 60 }, handleGet);
