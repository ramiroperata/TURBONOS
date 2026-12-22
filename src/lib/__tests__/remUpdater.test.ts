import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import remDefaultsData from "@/data/rem_defaults.json";
import {
  checkRemFreshness,
  mergeRemDefaults,
  parseRemInput,
  serializeRemDefaults,
} from "@/lib/remUpdater";
import { REM_INPUT_LIMITS, SCENARIO_LIMITS } from "@/lib/scenarioLimits";
import type { RemDefaults } from "@/types/turbonos";

const rem = remDefaultsData as RemDefaults;

const MONTHS = ["2027-01", "2027-02", "2027-03", "2027-04", "2027-05", "2027-06", "2027-07", "2027-08", "2027-09", "2027-10", "2027-11", "2027-12"];

function csvDeval(rows = MONTHS): string {
  return ["month,inflationPct,tamarTnaPct,devalPct", ...rows.map((m, i) => `${m},${(2.1 - i * 0.05).toFixed(2)},${25 - i * 0.3},1.4`)].join("\n");
}

describe("parseRemInput", () => {
  it("JSON con las claves del archivo o las del CSV", () => {
    const json = JSON.stringify({
      referenceLabel: "REM BCRA — Enero 2027 (Mediana)",
      asOfDate: "2027-01-08",
      monthly: MONTHS.map((m, i) => ({ month: m, inflationMonthlyPct: 2 - i * 0.05, tamarTNA: 24, devalMonthlyPct: 1.3 })),
      longTerm: { inflationMonthlyPct: 1.3, tamarTNA: 20, devalMonthlyPct: 1.1 },
    });
    const r = parseRemInput(json, "json");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.path.monthly).toHaveLength(12);
    expect(r.path.monthly[0]).toEqual({ month: "2027-01", inflationMonthlyPct: 2, tamarTNA: 24, devalMonthlyPct: 1.3 });
    expect(r.path.longTerm).toEqual({ inflationMonthlyPct: 1.3, tamarTNA: 20, devalMonthlyPct: 1.1 });
    expect(r.path.asOfDate).toBe("2027-01-08");
    expect(r.path.devalSource).toBe("deval");
  });

  it("CSV con devalPct directo (coma decimal y ; también)", () => {
    const r = parseRemInput(csvDeval(), "csv");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.path.monthly[11]).toEqual({ month: "2027-12", inflationMonthlyPct: 1.55, tamarTNA: 21.7, devalMonthlyPct: 1.4 });
    const semi = csvDeval().replace(/,/g, ";").replace(/(\d)\.(\d)/g, "$1,$2");
    const r2 = parseRemInput(semi, "csv");
    expect(r2.ok).toBe(true);
    if (r2.ok) expect(r2.path.monthly[0].inflationMonthlyPct).toBe(2.1);
  });

  it("CSV con niveles A3500: d_m = E_m / E_{m−1} − 1 con E_0 = ancla", () => {
    const E0 = 1622.943;
    const levels = MONTHS.map((_, i) => Number((E0 * Math.pow(1.015, i + 1)).toFixed(3)));
    const csv = ["month,inflationPct,tamarTnaPct,fxLevelA3500", ...MONTHS.map((m, i) => `${m},2,25,${levels[i]}`)].join("\n");
    const r = parseRemInput(csv, "csv", E0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.path.devalSource).toBe("fxLevel");
    expect(r.path.monthly[0].devalMonthlyPct).toBeCloseTo((levels[0] / E0 - 1) * 100, 3);
    expect(r.path.monthly[5].devalMonthlyPct).toBeCloseTo((levels[5] / levels[4] - 1) * 100, 3);
    // Sin ancla no puede convertir.
    expect(parseRemInput(csv, "csv").ok).toBe(false);
  });

  it("rechaza meses faltantes, desordenados o repetidos", () => {
    const missing = parseRemInput(csvDeval(MONTHS.slice(0, 11)), "csv");
    expect(missing.ok).toBe(false);
    const gap = parseRemInput(csvDeval([...MONTHS.slice(0, 5), "2027-07", ...MONTHS.slice(6), "2028-01"]), "csv");
    expect(gap.ok).toBe(false);
    if (!gap.ok) expect(gap.errors.join(" ")).toContain("no consecutivos");
    const swapped = [...MONTHS];
    [swapped[2], swapped[3]] = [swapped[3], swapped[2]];
    expect(parseRemInput(csvDeval(swapped), "csv").ok).toBe(false);
  });

  it("rechaza valores fuera de rango y errores de unidad", () => {
    const annual = csvDeval().replace("2027-03,2.00", "2027-03,35");
    const r = parseRemInput(annual, "csv");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toContain("2027-03: inflationMonthlyPct = 35 fuera de rango");
    const fractions = ["month,inflationPct,tamarTnaPct,devalPct", ...MONTHS.map((m) => `${m},0.021,0.25,0.014`)].join("\n");
    const f = parseRemInput(fractions, "csv");
    expect(f.ok).toBe(false);
    if (!f.ok) {
      expect(f.errors.some((e) => e.includes("inflación parece estar en fracción"))).toBe(true);
      expect(f.errors.some((e) => e.includes("TAMAR parece estar en fracción"))).toBe(true);
    }
  });
});

describe("mergeRemDefaults", () => {
  it("solo anclas: actualiza CER/A3500 y fechas, conserva el sendero y la fecha del REM", () => {
    const r = mergeRemDefaults(rem, {
      asOfDate: "2027-01-05",
      anchors: {
        cer: { value: 905.4321, date: "2027-01-05" },
        a3500: { value: 1650.5, date: "2027-01-04" },
        tamar: { value: 26.1, date: "2027-01-04" },
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.nextRem.monthly).toEqual(rem.monthly);
    expect(r.nextRem.remSurveyDate).toBe(rem.remSurveyDate);
    const fields = r.diffSummary.map((d) => d.field);
    expect(fields).toEqual(["asOfDate", "cerCurrent", "cerAsOfDate", "fxA3500Current", "fxA3500AsOfDate", "tamarCurrent", "tamarAsOfDate"]);
    expect(r.diffSummary.find((d) => d.field === "cerCurrent")).toEqual({ field: "cerCurrent", before: 891.1316, after: 905.4321 });
    expect(r.notes.some((n) => n.includes("TAMAR spot"))).toBe(true);
    // La vigencia sigue midiendo el relevamiento, no el ancla.
    expect(checkRemFreshness(r.nextRem, "2027-01-05").asOfDate).toBe(rem.remSurveyDate);
  });

  it("sendero completo + anclas: diff por mes y remSurveyDate nuevo", () => {
    const parsed = parseRemInput(csvDeval(), "csv");
    if (!parsed.ok) throw new Error(parsed.errors.join(" "));
    const r = mergeRemDefaults(rem, {
      asOfDate: "2027-01-08",
      path: { ...parsed.path, referenceLabel: "REM BCRA — Enero 2027 (Mediana)" },
      anchors: { cer: { value: 905.4321, date: "2027-01-07" } },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.nextRem.monthly[0].month).toBe("2027-01");
    expect(r.nextRem.remSurveyDate).toBe("2027-01-08");
    const byField = new Map(r.diffSummary.map((d) => [d.field, d]));
    expect(byField.get("monthly[2026-12].tamarTNA")).toEqual({ field: "monthly[2026-12].tamarTNA", before: 24, after: null });
    expect(byField.get("monthly[2027-12].inflationMonthlyPct")).toEqual({ field: "monthly[2027-12].inflationMonthlyPct", before: null, after: 1.55 });
    expect(byField.get("referenceLabel")?.after).toBe("REM BCRA — Enero 2027 (Mediana)");
    expect(byField.has("fxA3500Current")).toBe(false);
  });

  it("rechaza anclas fuera de scenarioLimits y updates vacíos", () => {
    expect(mergeRemDefaults(rem, { asOfDate: "2027-01-05", anchors: { cer: { value: -3, date: "2027-01-05" } } }).ok).toBe(false);
    expect(mergeRemDefaults(rem, { asOfDate: "2027-01-05" }).ok).toBe(false);
  });

  it("serializar el archivo actual lo reproduce byte a byte", () => {
    const file = fs.readFileSync(path.resolve(import.meta.dirname, "../../data/rem_defaults.json"), "utf8");
    expect(serializeRemDefaults(rem)).toBe(file);
  });
});

describe("checkRemFreshness", () => {
  const at = (n: number) => new Date(Date.parse("2026-12-18T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
  it.each([
    [34, "OK"],
    [35, "OK"],
    [36, "WARN"],
    [45, "WARN"],
    [46, "STALE"],
  ] as const)("%i días → %s", (n, status) => {
    const f = checkRemFreshness({ asOfDate: "2026-12-18" }, at(n));
    expect(f).toEqual({ asOfDate: "2026-12-18", ageDays: n, status });
  });
});

describe("bordes de 0% y negativos (REM_INPUT_LIMITS)", () => {
  const csvWith = (deval: (i: number) => string, header = "devalPct") =>
    [`month,inflationPct,tamarTnaPct,${header}`, ...MONTHS.map((m, i) => `${m},2,25,${deval(i)}`)].join("\n");

  it("REM_INPUT_LIMITS queda dentro de SCENARIO_LIMITS (lo que entra por el CLI lo acepta la app)", () => {
    for (const [k, [lo, hi]] of Object.entries(REM_INPUT_LIMITS)) {
      const [slo, shi] = SCENARIO_LIMITS[k as keyof typeof REM_INPUT_LIMITS];
      expect(lo).toBeGreaterThanOrEqual(slo);
      expect(hi).toBeLessThanOrEqual(shi);
    }
  });

  it("devalPct en 0% exacto todos los meses pasa (tipo de cambio plano)", () => {
    const r = parseRemInput(csvWith(() => "0"), "csv");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.path.monthly.every((m) => m.devalMonthlyPct === 0)).toBe(true);
  });

  it("devalPct negativo en % (apreciación) pasa, y en los bordes del rango", () => {
    expect(parseRemInput(csvWith((i) => (i % 2 ? "-1.2" : "0.8")), "csv").ok).toBe(true);
    expect(parseRemInput(csvWith(() => "-30"), "csv").ok).toBe(true);
    expect(parseRemInput(csvWith(() => "60"), "csv").ok).toBe(true);
    expect(parseRemInput(csvWith(() => "-30.01"), "csv").ok).toBe(false);
    expect(parseRemInput(csvWith(() => "60.01"), "csv").ok).toBe(false);
  });

  it("devalPct en fracción se rechaza también si es negativa, con la vía de escape por niveles", () => {
    const r = parseRemInput(csvWith(() => "-0.01"), "csv");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/fracción.*fxLevelA3500/);
  });

  it("niveles A3500: × 100 exacto, meses planos dan 0 (no −0) y apreciación da negativo", () => {
    const E0 = 1000;
    const levels = [1015, 1015, 1000, 1010, 1010, 1010, 1010, 1010, 1010, 1010, 1010, 1010];
    const r = parseRemInput(csvWith((i) => String(levels[i]), "fxLevelA3500"), "csv", E0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const d = r.path.monthly.map((m) => m.devalMonthlyPct);
    expect(d[0]).toBe(1.5); // 1015/1000 − 1 = 0,015 → 1,5 (%), no 0,015 ni 150
    expect(Object.is(d[1], 0)).toBe(true);
    expect(d[2]).toBeCloseTo(-1.4778, 4);
    expect(d[3]).toBe(1);
    // Sendero casi plano por niveles: |d| < 0,05% no dispara la heurística de fracción.
    const flat = parseRemInput(csvWith((i) => String(1000 + (i + 1) * 0.3), "fxLevelA3500"), "csv", E0);
    expect(flat.ok).toBe(true);
  });

  it("niveles sin ancla: un solo error, sin repetir 'no es un número' por mes", () => {
    const r = parseRemInput(csvWith(() => "1010", "fxLevelA3500"), "csv");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.some((e) => /ancla/.test(e))).toBe(true);
      expect(r.errors.some((e) => /devalMonthlyPct no es un número/.test(e))).toBe(false);
    }
  });

  it("niveles que en realidad son devaluaciones en % se rechazan por el ancla", () => {
    const r = parseRemInput(csvWith(() => "1.5", "fxLevelA3500"), "csv", 1450);
    expect(r.ok).toBe(false);
  });

  it("largo plazo en fracción se rechaza; 0 exacto pasa", () => {
    const base = (lt: object) =>
      JSON.stringify({
        monthly: MONTHS.map((m) => ({ month: m, inflationMonthlyPct: 2, tamarTNA: 24, devalMonthlyPct: 1.3 })),
        longTerm: lt,
      });
    expect(parseRemInput(base({ inflationMonthlyPct: 0.013, tamarTNA: 20, devalMonthlyPct: 1.1 }), "json").ok).toBe(false);
    expect(parseRemInput(base({ inflationMonthlyPct: 1.3, tamarTNA: 20, devalMonthlyPct: 0.011 }), "json").ok).toBe(false);
    expect(parseRemInput(base({ inflationMonthlyPct: 1.3, tamarTNA: 20, devalMonthlyPct: 0 }), "json").ok).toBe(true);
    expect(parseRemInput(base({ inflationMonthlyPct: 1.3, tamarTNA: 20, devalMonthlyPct: -0.5 }), "json").ok).toBe(true);
  });
});
