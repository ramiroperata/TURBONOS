import { NextResponse } from "next/server";
import remDefaultsData from "@/data/rem_defaults.json";
import type { MacroApiResponse, RemDefaults } from "@/types/turbonos";

export const revalidate = 43200; // 12 horas

const BCRA_MONETARIAS_URL = "https://api.bcra.gob.ar/estadisticas/v4.0/monetarias";

interface BcraVariable {
  idVariable?: number;
  descripcion?: string;
  unidadExpresion?: string;
  ultFechaInformada?: string;
  ultValorInformado?: number | string | null;
}

interface BcraResponse {
  results?: BcraVariable[];
}

function round4(val: number): number {
  return Math.round(val * 10000) / 10000;
}

function parsePositiveNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  return round4(num);
}

function buildFallbackPayload(): MacroApiResponse {
  const rem = remDefaultsData as RemDefaults;
  return {
    cer: {
      value: round4(rem.cerCurrent),
      date: rem.asOfDate,
    },
    tamarTNA: {
      value: round4(rem.monthly[0]?.tamarTNA ?? 25.0),
      date: rem.asOfDate,
    },
    updatedAt: new Date().toISOString(),
    source: "fallback",
  };
}

export async function GET() {
  const fallback = buildFallbackPayload();

  try {
    const response = await fetch(BCRA_MONETARIAS_URL, {
      headers: {
        Accept: "application/json",
        "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)",
      },
      next: { revalidate: 43200 },
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      throw new Error(`BCRA API respondió HTTP ${response.status}`);
    }

    const json = (await response.json()) as BcraResponse;
    const results = Array.isArray(json.results) ? json.results : [];

    // CER vigente (idVariable 30: Coeficiente de estabilización de referencia base 2.2.02=1)
    const cerVar =
      results.find((v) => v.idVariable === 30) ??
      results.find(
        (v) =>
          typeof v.descripcion === "string" &&
          /coeficiente de estabilizaci/i.test(v.descripcion)
      );

    // TAMAR TNA bancos privados (idVariable 44; fallback idVariable 136 o regex)
    const tamarVar =
      results.find((v) => v.idVariable === 44) ??
      results.find((v) => v.idVariable === 136) ??
      results.find(
        (v) =>
          typeof v.descripcion === "string" &&
          typeof v.unidadExpresion === "string" &&
          /tamar.*bancos privados/i.test(v.descripcion) &&
          /nominal anual/i.test(v.unidadExpresion)
      );

    const cerValue = parsePositiveNumber(cerVar?.ultValorInformado);
    const cerDate =
      typeof cerVar?.ultFechaInformada === "string" &&
      cerVar.ultFechaInformada.trim().length > 0
        ? cerVar.ultFechaInformada.trim()
        : fallback.cer.date;

    const tamarValue = parsePositiveNumber(tamarVar?.ultValorInformado);
    const tamarDate =
      typeof tamarVar?.ultFechaInformada === "string" &&
      tamarVar.ultFechaInformada.trim().length > 0
        ? tamarVar.ultFechaInformada.trim()
        : fallback.tamarTNA.date;

    const hasLiveData = cerValue !== null && tamarValue !== null;

    const payload: MacroApiResponse = {
      cer: {
        value: cerValue ?? fallback.cer.value,
        date: cerValue !== null ? cerDate : fallback.cer.date,
      },
      tamarTNA: {
        value: tamarValue ?? fallback.tamarTNA.value,
        date: tamarValue !== null ? tamarDate : fallback.tamarTNA.date,
      },
      updatedAt: new Date().toISOString(),
      source: hasLiveData ? "bcra" : "fallback",
    };

    return NextResponse.json(payload, {
      status: 200,
      headers: {
        "Cache-Control": "public, s-maxage=43200, stale-while-revalidate=3600",
      },
    });
  } catch (err) {
    console.warn(
      "[/api/macro] Fallback a rem_defaults.json:",
      err instanceof Error ? err.message : String(err)
    );

    return NextResponse.json(fallback, {
      status: 200,
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=3600",
      },
    });
  }
}
