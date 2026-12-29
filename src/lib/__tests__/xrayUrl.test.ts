import { describe, expect, it } from "vitest";
import { initialLab } from "@/lib/research/lab";
import { xrayAssetMetadata } from "@/lib/research/xrayMeta";
import { clearXrayParams, encodeXrayParams, parseXrayParams, XRAY_URL_PARAMS } from "@/lib/research/xrayUrl";
import { MAX_RESEARCH_ASSETS } from "@/types/research";

describe("xrayUrl codec", () => {
  it("hace round-trip de cartera y parámetros en la URL", () => {
    const lab = initialLab();
    const portfolio = {
      slot: 0,
      name: "Mi mezcla 2026",
      weights: [
        { id: "yahoo:SPY" as const, pct: 60 },
        { id: "turbonos:bonds:AL30D" as const, pct: 40 },
      ],
      rebalance: "quarterly" as const,
      origin: "manual" as const,
    };
    const settings = {
      ...lab.settings,
      initialCapital: 25_000,
      benchmark: "yahoo:VT" as const,
      range: "5" as const,
    };

    const params = encodeXrayParams(portfolio, settings);
    expect(params.get("view")).toBe("investigacion");
    expect(params.get("tab")).toBe("radiografia");

    const parsed = parseXrayParams(params);
    expect(parsed.openXray).toBe(true);
    expect(parsed.portfolio?.name).toBe("Mi mezcla 2026");
    expect(parsed.portfolio?.weights).toEqual([
      { id: "yahoo:SPY", pct: 60 },
      { id: "turbonos:bonds:AL30D", pct: 40 },
    ]);
    expect(parsed.settingsPatch).toEqual({
      initialCapital: 25_000,
      benchmark: "yahoo:VT",
      range: "5",
    });
  });

  it("tolera basura, XSS, pesos inválidos, normaliza a 100% y respeta el tope de activos", () => {
    const xss = new URLSearchParams({
      c: "<script>alert(1)</script>:50,yahoo:SPY:-10,yahoo:AGG:NaN,yahoo:QQQ:0,yahoo:GLD:30,yahoo:SPY:30,malformado",
      cap: "-999",
      b: "javascript:alert(1)",
      r: "99",
      n: "  Demo  ",
    });
    const parsed = parseXrayParams(xss);
    expect(parsed.openXray).toBe(true);
    expect(parsed.portfolio?.name).toBe("Demo");
    expect(parsed.portfolio?.weights).toEqual([
      { id: "yahoo:GLD", pct: 50 },
      { id: "yahoo:SPY", pct: 50 },
    ]);
    expect(parsed.settingsPatch).toEqual({});

    const benchNone = parseXrayParams(new URLSearchParams({ tab: "radiografia", b: "none" }));
    expect(benchNone.openXray).toBe(true);
    expect(benchNone.portfolio).toBeNull();
    expect(benchNone.settingsPatch.benchmark).toBeNull();

    const tooMany = Array.from({ length: MAX_RESEARCH_ASSETS + 5 }, (_, i) => `yahoo:T${i}:1`).join(",");
    const capped = parseXrayParams(new URLSearchParams({ c: tooMany }));
    expect(capped.portfolio?.weights).toHaveLength(MAX_RESEARCH_ASSETS);
    const total = capped.portfolio!.weights.reduce((s, w) => s + w.pct, 0);
    expect(total).toBeCloseTo(100, 2);
  });

  it("clearXrayParams borra solo las claves de Radiografía", () => {
    const params = new URLSearchParams({
      view: "investigacion",
      tab: "radiografia",
      c: "yahoo:SPY:100",
      n: "Test",
      cap: "10000",
      b: "yahoo:SPY",
      r: "3",
      extra: "keep",
    });
    clearXrayParams(params);
    for (const key of XRAY_URL_PARAMS) {
      expect(params.has(key)).toBe(false);
    }
    expect(params.get("view")).toBe("investigacion");
    expect(params.get("extra")).toBe("keep");
  });
});

describe("xrayAssetMetadata", () => {
  it("clasifica soberanos, ONs/acciones/ADRs del mismo grupo económico y ETFs globales", () => {
    expect(xrayAssetMetadata("turbonos:bonds:AL30D")).toEqual({
      stressGroup: "argentina",
      issuer: "Estado Nacional / BCRA",
      economicGroup: "Estado Nacional / BCRA",
      region: "argentina",
    });

    for (const id of ["yahoo:YPF", "turbonos:bonds:YMCXD", "turbonos:stocks:YPFD"] as const) {
      const meta = xrayAssetMetadata(id);
      expect(meta.region, id).toBe("argentina");
      expect(meta.economicGroup, id).toBe("Grupo YPF");
    }

    expect(xrayAssetMetadata("yahoo:SPY")).toEqual({
      stressGroup: "equity",
      issuer: expect.any(String),
      economicGroup: null,
      region: "global",
    });
  });
});
