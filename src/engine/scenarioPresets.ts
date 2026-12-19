import {
  DEFAULT_LONG_TERM_TAMAR_SPREAD_BPS,
  DEFAULT_TARGET_REAL_RATE_PCT,
  createGlobalFromRem,
} from "@/engine/dcfEngine";
import type {
  LiveFxSnapshot,
  RemDefaults,
  ScenarioAssumptions,
  ScenarioPresetDefinition,
  ScenarioPresetId,
} from "@/types/turbonos";

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function taper(start: number, end: number, idx: number, len: number): number {
  if (len <= 1) return round1(start);
  const t = idx / (len - 1);
  return round1(start + (end - start) * t);
}

export const SCENARIO_PRESETS: ScenarioPresetDefinition[] = [
  {
    id: "rem_base",
    label: "REM Base",
    shortDescription: "Mediana BCRA con descuento flat estándar",
    build: (rem) => createGlobalFromRem(rem),
  },
  {
    id: "desinflacion",
    label: "Desinflación Rápida",
    shortDescription: "IPC hacia 0,8%/m, compresión de tasas y brecha 2%",
    build: (rem) => ({
      cerCurrent: rem.cerCurrent,
      fxA3500Current: rem.fxA3500Current,
      discountRateTNA: 22.0,
      discountRateUSD: 8.5,
      discountCurveMode: "flat",
      targetRealRatePct: 5.0,
      longTermTamarSpreadBps: 150,
      mepBrechaTarget12mPct: 2.0,
      monthly: rem.monthly.map((pt, idx, arr) => ({
        month: pt.month,
        inflationMonthlyPct: taper(1.6, 0.8, idx, arr.length),
        tamarTNA: taper(24.0, 15.0, idx, arr.length),
        devalMonthlyPct: taper(1.0, 0.5, idx, arr.length),
      })),
      longTerm: {
        inflationMonthlyPct: 0.7,
        tamarTNA: 14.0,
        devalMonthlyPct: 0.5,
      },
    }),
  },
  {
    id: "rebrote_inflacion",
    label: "Rebrote Inflacionario",
    shortDescription: "IPC acelerando 3,0% → 4,2%/m, suba de TAMAR y brecha 15%",
    build: (rem) => ({
      cerCurrent: rem.cerCurrent,
      fxA3500Current: rem.fxA3500Current,
      discountRateTNA: 42.0,
      discountRateUSD: 12.5,
      discountCurveMode: "flat",
      targetRealRatePct: 7.0,
      longTermTamarSpreadBps: 300,
      mepBrechaTarget12mPct: 15.0,
      monthly: rem.monthly.map((pt, idx, arr) => ({
        month: pt.month,
        inflationMonthlyPct: taper(3.0, 4.2, idx, arr.length),
        tamarTNA: taper(32.0, 42.0, idx, arr.length),
        devalMonthlyPct: taper(2.5, 3.5, idx, arr.length),
      })),
      longTerm: {
        inflationMonthlyPct: 3.5,
        tamarTNA: 40.0,
        devalMonthlyPct: 3.2,
      },
    }),
  },
  {
    id: "salto_cambiario",
    label: "Salto Cambiario",
    shortDescription: "Corrección A3500 (+12% / +6%), pass-through y brecha comprimida",
    build: (rem) => ({
      cerCurrent: rem.cerCurrent,
      fxA3500Current: rem.fxA3500Current,
      discountRateTNA: 36.0,
      discountRateUSD: 11.5,
      discountCurveMode: "flat",
      targetRealRatePct: 6.5,
      longTermTamarSpreadBps: 250,
      mepBrechaTarget12mPct: 3.0,
      monthly: rem.monthly.map((pt, idx, arr) => {
        const deval =
          idx === 0
            ? 12.0
            : idx === 1
              ? 6.0
              : taper(2.2, 1.8, idx - 2, Math.max(1, arr.length - 2));
        const ipc =
          idx === 0
            ? 3.5
            : idx === 1
              ? 4.8
              : idx === 2
                ? 3.6
                : taper(2.5, 1.9, idx - 3, Math.max(1, arr.length - 3));
        const tamar =
          idx <= 1
            ? taper(34.0, 38.0, idx, 2)
            : taper(36.0, 28.0, idx - 2, Math.max(1, arr.length - 2));
        return {
          month: pt.month,
          inflationMonthlyPct: ipc,
          tamarTNA: tamar,
          devalMonthlyPct: deval,
        };
      }),
      longTerm: {
        inflationMonthlyPct: 1.6,
        tamarTNA: 24.0,
        devalMonthlyPct: 1.6,
      },
    }),
  },
  {
    id: "compresion_embi",
    label: "Compresión EMBI 400 pb",
    shortDescription: "Riesgo país bajo, USD 8,2% TEA, brecha 1,5% y tasas ARS bajando",
    build: (rem) => ({
      cerCurrent: rem.cerCurrent,
      fxA3500Current: rem.fxA3500Current,
      discountRateTNA: 24.0,
      discountRateUSD: 8.2,
      discountCurveMode: "flat",
      targetRealRatePct: 5.5,
      longTermTamarSpreadBps: 150,
      mepBrechaTarget12mPct: 1.5,
      monthly: rem.monthly.map((pt) => ({
        month: pt.month,
        inflationMonthlyPct: round1(Math.max(0.8, pt.inflationMonthlyPct - 0.3)),
        tamarTNA: round1(Math.max(12.0, pt.tamarTNA - 3.0)),
        devalMonthlyPct: round1(Math.max(0.5, pt.devalMonthlyPct - 0.2)),
      })),
      longTerm: {
        inflationMonthlyPct: round1(
          Math.max(0.8, rem.longTerm.inflationMonthlyPct - 0.3)
        ),
        tamarTNA: round1(Math.max(12.0, rem.longTerm.tamarTNA - 3.0)),
        devalMonthlyPct: round1(
          Math.max(0.5, rem.longTerm.devalMonthlyPct - 0.2)
        ),
      },
    }),
  },
];

export function applyScenarioPreset(
  presetId: ScenarioPresetId,
  rem: RemDefaults,
  liveFx: LiveFxSnapshot
): ScenarioAssumptions {
  const preset =
    SCENARIO_PRESETS.find((p) => p.id === presetId) ?? SCENARIO_PRESETS[0];
  const built = preset.build(rem, liveFx);
  return {
    ...built,
    discountCurveMode: built.discountCurveMode ?? "flat",
    targetRealRatePct: built.targetRealRatePct ?? DEFAULT_TARGET_REAL_RATE_PCT,
    longTermTamarSpreadBps:
      built.longTermTamarSpreadBps ?? DEFAULT_LONG_TERM_TAMAR_SPREAD_BPS,
  };
}
