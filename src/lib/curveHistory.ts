import { writeCurveSnapshot } from "@/lib/historyStore";
import { isUnreliableQuote } from "@/lib/quoteMid";
import type {
  BondValuation,
  CurveCalibrationQuality,
  DiscountCurveNode,
  DiscountTermStructureSummary,
  LiveFxSnapshot,
  RemDefaults,
} from "@/types/turbonos";

/**
 * Foto diaria compacta de las curvas calibradas (ARS nominal/TAMAR, CER real y USD Ley NY/ARG)
 * junto con las anclas macro del día. Permite separar en el futuro efecto curva (rolldown y
 * desplazamiento) de efecto spread crediticio sin depender de fuentes externas que no archivan
 * parámetros calibrados.
 */

export interface CompactCurveNode {
  days: number;
  spotTeaPct: number;
  source: DiscountCurveNode["source"];
}

export interface CerCurveNode {
  ticker: string;
  days: number;
  realTirPct: number;
}

export interface DailyCurveSnapshot {
  schemaVersion: 1;
  date: string;
  capturedAt: string;
  macroSource: string;
  anchors: {
    cer: number | null;
    a3500: number | null;
    tamarTna: number | null;
    mep: number | null;
    ccl: number | null;
  };
  ars: {
    quality: CurveCalibrationQuality | null;
    usedTickers: string[];
    maxLecapDays: number;
    extrapolationStartDays: number | null;
    extrapolationStartDate: string | null;
    lastLiquidMarketTicker: string | null;
    longEndSpreadBps: number | null;
    marketLongEndSpreadBps: number | null;
    longEndFarSpreadBps: number | null;
    longEndFarFrom: string | null;
    points: CompactCurveNode[];
  };
  cer: {
    points: CerCurveNode[];
  };
  usd: {
    quality: CurveCalibrationQuality | null;
    method: DiscountTermStructureSummary["usdNyCurveMethod"] | null;
    usedTickers: string[];
    argLawSpreadBps: number;
    argLawStep: DiscountTermStructureSummary["argLawStep"] | null;
    boprealSpreadBps: number | null;
    nyPoints: CompactCurveNode[];
    argPoints: CompactCurveNode[];
  };
}

export interface CaptureCurveResult {
  ok: boolean;
  arsNodes: number;
  cerNodes: number;
  usdNodes: number;
  arsQuality: CurveCalibrationQuality | null;
  usdQuality: CurveCalibrationQuality | null;
  backend?: "kv_cron" | "local_store";
  totalDays?: number | null;
  error?: string;
}

export interface BuildDailyCurveSnapshotParams {
  dateISO: string;
  capturedAt: string;
  summary: DiscountTermStructureSummary;
  valuations: readonly BondValuation[];
  rem: RemDefaults;
  liveFx: LiveFxSnapshot;
  macroSource: string;
}

function roundOrNull(v: number | null | undefined, digits: number): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Number(v.toFixed(digits)) : null;
}

function compactNodes(nodes: readonly DiscountCurveNode[]): CompactCurveNode[] {
  return nodes
    .filter((n) => n.days > 0 && Number.isFinite(n.spotTeaPct))
    .map((n) => ({
      days: Math.round(n.days),
      spotTeaPct: Number(n.spotTeaPct.toFixed(3)),
      source: n.source,
    }));
}

export function buildDailyCurveSnapshot(params: BuildDailyCurveSnapshotParams): DailyCurveSnapshot {
  const { dateISO, capturedAt, summary, valuations, rem, liveFx, macroSource } = params;

  const cerPoints: CerCurveNode[] = valuations
    .filter(
      (v) =>
        v.bond.type === "CER" &&
        v.marketPrice !== null &&
        v.marketPrice > 0 &&
        v.realTIR !== null &&
        Number.isFinite(v.realTIR) &&
        v.daysToMaturity > 0 &&
        !isUnreliableQuote(v.quoteQuality)
    )
    .map((v) => ({
      ticker: v.bond.ticker,
      days: Math.round(v.daysToMaturity),
      realTirPct: Number(v.realTIR!.toFixed(3)),
    }))
    .sort((a, b) => a.days - b.days || a.ticker.localeCompare(b.ticker));

  return {
    schemaVersion: 1,
    date: dateISO,
    capturedAt,
    macroSource,
    anchors: {
      cer: roundOrNull(rem.cerCurrent, 4),
      a3500: roundOrNull(rem.fxA3500Current, 2),
      tamarTna: roundOrNull(rem.tamarCurrent, 2),
      mep: roundOrNull(liveFx.mep, 2),
      ccl: roundOrNull(liveFx.ccl, 2),
    },
    ars: {
      quality: summary.arsCalibration?.calibrationQuality ?? null,
      usedTickers: [...(summary.arsCalibration?.usedTickers ?? [])],
      maxLecapDays: Math.round(summary.maxLecapDays),
      extrapolationStartDays: roundOrNull(summary.extrapolationStartDays, 0),
      extrapolationStartDate: summary.extrapolationStartDate ?? null,
      lastLiquidMarketTicker: summary.lastLiquidMarketTicker ?? null,
      longEndSpreadBps: roundOrNull(summary.longEndSpreadBps, 1),
      marketLongEndSpreadBps: roundOrNull(summary.marketLongEndSpreadBps, 1),
      longEndFarSpreadBps: roundOrNull(summary.longEndFarSpreadBps, 1),
      longEndFarFrom: summary.longEndFarFrom ?? null,
      points: compactNodes(summary.arsPoints),
    },
    cer: {
      points: cerPoints,
    },
    usd: {
      quality: summary.usdCalibration?.calibrationQuality ?? null,
      method: summary.usdNyCurveMethod ?? null,
      usedTickers: [...(summary.usdCalibration?.usedTickers ?? [])],
      argLawSpreadBps: Number.isFinite(summary.argLawSpreadBps) ? Number(summary.argLawSpreadBps.toFixed(1)) : 0,
      argLawStep: summary.argLawStep ?? null,
      boprealSpreadBps: roundOrNull(summary.boprealSpreadBps, 1),
      nyPoints: compactNodes(summary.usdNyPoints),
      argPoints: compactNodes(summary.usdArgPoints),
    },
  };
}

export function isUsableCurveSnapshot(snapshot: DailyCurveSnapshot): boolean {
  return (
    snapshot.ars.usedTickers.length > 0 ||
    snapshot.usd.usedTickers.length > 0 ||
    snapshot.cer.points.length > 0
  );
}

/** Construye y persiste el snapshot diario de curvas sin lanzar excepciones hacia el cron. */
export async function captureCurveSnapshot(
  params: BuildDailyCurveSnapshotParams
): Promise<CaptureCurveResult> {
  const snapshot = buildDailyCurveSnapshot(params);
  const base = {
    arsNodes: snapshot.ars.usedTickers.length,
    cerNodes: snapshot.cer.points.length,
    usdNodes: snapshot.usd.usedTickers.length,
    arsQuality: snapshot.ars.quality,
    usdQuality: snapshot.usd.quality,
  };
  if (!isUsableCurveSnapshot(snapshot)) {
    return {
      ok: false,
      ...base,
      error: "Sin nodos líquidos calibrados para guardar curvas",
    };
  }
  try {
    const saved = await writeCurveSnapshot(snapshot);
    if (!saved.persisted) {
      const error = saved.error ?? "No se pudo guardar el snapshot de curvas";
      console.error("[cron/snapshot] Curvas sin guardar:", error);
      return { ok: false, ...base, backend: saved.backend, totalDays: saved.totalDays, error };
    }
    return { ok: true, ...base, backend: saved.backend, totalDays: saved.totalDays };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error("[cron/snapshot] Curvas sin guardar:", error);
    return { ok: false, ...base, error };
  }
}
