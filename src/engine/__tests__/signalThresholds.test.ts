import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIGNAL_THRESHOLDS,
  SIGNAL_THRESHOLDS,
  computeStrategySignals,
  signalThresholdLabel,
} from "@/engine/decisionEngine";
import {
  SIGNAL_THRESHOLD_LIMITS,
  isCustomSignalThresholds,
  resolveSignalThresholds,
  sanitizeSignalThresholds,
} from "@/lib/scenarioLimits";
import {
  createBackupPayload,
  parseAndValidateBackup,
  selectSettingsToRestore,
  serializeBackup,
} from "@/lib/portfolioBackup";
import type { StrategiesAnalytics } from "@/types/turbonos";

const emptyStrategies: StrategiesAnalytics = {
  benchmark: "scenario",
      beiRows: [],
  devalRows: [],
  carryRows: [],
  fxBasis: "mep",
  spotFxUsed: 1650,
  currentBrechaPct: 0,
  targetBrecha12mPct: 0,
  headlineBei: "",
  headlineDeval: "",
  headlineCarry: "",
};

const baseInputs = {
  valuations: [],
  quotes: {},
  strategies: emptyStrategies,
  embiBps: 800,
  canjePct: 3,
  caucion7dTna: null,
  caucion30dTna: null,
};

describe("umbrales del semáforo: defaults y compatibilidad", () => {
  it("conserva exactamente los valores históricos y el alias SIGNAL_THRESHOLDS", () => {
    expect(DEFAULT_SIGNAL_THRESHOLDS).toEqual({
      embiGo: 750,
      embiOff: 550,
      shortLegGoPct: 14,
      shortLegWatchPct: 11,
      carryMarginGoPct: 2,
      canjeHighPct: 4.5,
      canjeLowPct: 1,
      slopeExtremeBps: -150,
      mepDispersionGoPct: 0.5,
      leverageSpreadGoPct: 3,
      rotationMinEdgePct: 1,
    });
    expect(SIGNAL_THRESHOLDS).toBe(DEFAULT_SIGNAL_THRESHOLDS);
    expect(resolveSignalThresholds()).toEqual(DEFAULT_SIGNAL_THRESHOLDS);
  });
});

describe("sanitizeSignalThresholds", () => {
  it("acota fuera de rango y descarta lo no numérico", () => {
    const r = sanitizeSignalThresholds({ embiGo: 99999, shortLegGoPct: 1, carryMarginGoPct: "x", canjeHighPct: Number.NaN });
    expect(r.thresholds.embiGo).toBe(SIGNAL_THRESHOLD_LIMITS.embiGo[1]);
    // 3% queda por debajo del vigilar 11%: el par vuelve a defaults.
    expect(r.thresholds.shortLegGoPct).toBe(14);
    expect(r.thresholds.carryMarginGoPct).toBe(2);
    expect(r.thresholds.canjeHighPct).toBe(4.5);
    expect(r.warnings.length).toBeGreaterThanOrEqual(3);
  });

  it("corrige pares invertidos: EMBI, canje y tramo corto", () => {
    const r = sanitizeSignalThresholds({ embiGo: 600, embiOff: 620, canjeHighPct: 1, canjeLowPct: 2, shortLegGoPct: 12, shortLegWatchPct: 12 });
    expect(r.thresholds.embiGo).toBe(750);
    expect(r.thresholds.embiOff).toBe(550);
    expect(r.thresholds.canjeHighPct).toBe(4.5);
    expect(r.thresholds.canjeLowPct).toBe(1);
    expect(r.thresholds.shortLegGoPct).toBe(14);
    expect(r.thresholds.shortLegWatchPct).toBe(11);
    expect(r.overrides).toEqual({});
  });

  it("exige separación mínima (50 pb EMBI, 0,5 pp canje y tramo corto)", () => {
    expect(sanitizeSignalThresholds({ embiGo: 600, embiOff: 560 }).thresholds.embiGo).toBe(750);
    expect(sanitizeSignalThresholds({ embiGo: 610, embiOff: 560 }).thresholds.embiGo).toBe(610);
    expect(sanitizeSignalThresholds({ canjeHighPct: 1.4 }).thresholds.canjeHighPct).toBe(4.5);
    expect(sanitizeSignalThresholds({ canjeHighPct: 1.5 }).thresholds.canjeHighPct).toBe(1.5);
  });

  it("los overrides guardan solo lo que difiere del default", () => {
    const r = sanitizeSignalThresholds({ embiGo: 900, embiOff: 550 });
    expect(r.overrides).toEqual({ embiGo: 900 });
    expect(isCustomSignalThresholds({ embiGo: 900 })).toBe(true);
    expect(isCustomSignalThresholds({ embiGo: 750 })).toBe(false);
  });
});

describe("computeStrategySignals con umbrales", () => {
  it("subir EMBI para entrar de 750 a 900 pb cambia la señal y marca personalizado", () => {
    const def = computeStrategySignals(baseInputs).find((s) => s.id === "compresion");
    const custom = computeStrategySignals({ ...baseInputs, thresholds: { embiGo: 900 } }).find((s) => s.id === "compresion");
    expect(def?.status).toBe("go");
    expect(def?.isCustomThreshold).toBe(false);
    expect(def?.appliedThresholdLabel).toBe("Entrar ≥ 750 pb · Salir < 550 pb");
    expect(custom?.status).toBe("watch");
    expect(custom?.isCustomThreshold).toBe(true);
    expect(custom?.appliedThresholdLabel).toBe("Entrar ≥ 900 pb · Salir < 550 pb");
    expect(custom?.trigger).toContain("900");
  });

  it("canje: bajar el umbral alto activa la señal; el resto queda sin personalizar", () => {
    const sigs = computeStrategySignals({ ...baseInputs, thresholds: { canjeHighPct: 2.5 } });
    const canje = sigs.find((s) => s.id === "canje");
    expect(canje?.status).toBe("go");
    expect(canje?.isCustomThreshold).toBe(true);
    expect(sigs.find((s) => s.id === "compresion")?.isCustomThreshold).toBe(false);
  });

  it("umbrales inválidos no rompen: se sanean antes de evaluar", () => {
    const sigs = computeStrategySignals({ ...baseInputs, thresholds: { embiGo: 400, embiOff: 700 } });
    expect(sigs.find((s) => s.id === "compresion")?.appliedThresholdLabel).toBe(signalThresholdLabel("compresion", DEFAULT_SIGNAL_THRESHOLDS));
  });
});

describe("respaldo JSON con umbrales", () => {
  it("round-trip con signalThresholds", () => {
    const payload = createBackupPayload({ portfolioTrades: [], signalThresholds: { embiGo: 900, canjeHighPct: 5 } });
    expect(payload.signalThresholds).toEqual({ embiGo: 900, canjeHighPct: 5 });
    const res = parseAndValidateBackup(serializeBackup(payload));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.signalThresholds).toEqual({ embiGo: 900, canjeHighPct: 5 });
  });

  it("backups viejos sin el campo cargan sin error y sin umbrales", () => {
    const payload = createBackupPayload({ portfolioTrades: [] });
    expect(payload.signalThresholds).toBeUndefined();
    const res = parseAndValidateBackup(serializeBackup(payload));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.signalThresholds).toBeUndefined();
      expect(res.warnings).toEqual([]);
    }
  });

  it("umbrales corruptos en el backup se sanean con aviso", () => {
    const raw = JSON.parse(serializeBackup(createBackupPayload({ portfolioTrades: [] })));
    raw.signalThresholds = { embiGo: 300, embiOff: 900, carryMarginGoPct: 50 };
    const res = parseAndValidateBackup(JSON.stringify(raw));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.signalThresholds).toEqual({ carryMarginGoPct: 20 });
      expect(res.warnings.some((w) => w.startsWith("Semáforo:"))).toBe(true);
    }
    raw.signalThresholds = [1, 2];
    const bad = parseAndValidateBackup(JSON.stringify(raw));
    expect(bad.ok && bad.warnings.some((w) => w.includes("formato inválido"))).toBe(true);
  });

  it("Fusionar con la casilla destildada no toca los umbrales; tildada los restaura", () => {
    const payload = createBackupPayload({
      portfolioTrades: [],
      globalScenario: { discountRateUSD: 9 },
      signalThresholds: { embiGo: 900 },
    });
    const res = parseAndValidateBackup(serializeBackup(payload));
    if (!res.ok) throw new Error("backup inválido");
    expect(selectSettingsToRestore(res.data, false)).toEqual({});
    const on = selectSettingsToRestore(res.data, true);
    expect(on.signalThresholds).toEqual({ embiGo: 900 });
    expect(on.globalScenario).toBeDefined();
    // Un respaldo sin umbrales nunca pisa los actuales, aunque la casilla esté tildada.
    const old = parseAndValidateBackup(serializeBackup(createBackupPayload({ portfolioTrades: [] })));
    if (!old.ok) throw new Error("backup inválido");
    expect("signalThresholds" in selectSettingsToRestore(old.data, true)).toBe(false);
  });
});
