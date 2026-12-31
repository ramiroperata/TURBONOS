import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIMIZER } from "@/components/research/ResearchOptimizerTab";
import { DEFAULT_STRATEGY_CONFIG } from "@/engine/research/strategies";
import { initialLab } from "@/lib/research/lab";
import {
  clearLabDraft,
  isDefaultLab,
  LAB_STORAGE_KEY,
  loadLabDraft,
  parseLabDraft,
  saveLabDraft,
  type LabDraft,
} from "@/lib/research/labStorage";

function createMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

function makeDraft(overrides: Partial<LabDraft> = {}): LabDraft {
  return {
    lab: initialLab(),
    method: "ledoit_wolf",
    optimizer: DEFAULT_OPTIMIZER,
    strategy: DEFAULT_STRATEGY_CONFIG,
    preferForeignUsd: true,
    fitCandidates: ["yahoo:GLD", "yahoo:TLT"],
    fitWeightPct: 10,
    fitFunding: { kind: "pro_rata" },
    ...overrides,
  };
}

describe("labStorage", () => {
  beforeEach(() => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal("window", { localStorage });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("hace round-trip completo de LabDraft en localStorage", () => {
    const base = initialLab();
    const draft = makeDraft({
      lab: {
        ...base,
        activeSlot: 1,
        portfolios: [
          { ...base.portfolios[0], name: "Mi mezcla", weights: [{ id: "yahoo:SPY", pct: 70 }, { id: "yahoo:AGG", pct: 30 }] },
          base.portfolios[1],
        ],
        settings: { ...base.settings, initialCapital: 50_000, range: "5" },
      },
      method: "sample",
      preferForeignUsd: false,
      fitCandidates: ["yahoo:QQQ", "turbonos:bonds:AL30D"],
      fitWeightPct: 15,
      fitFunding: { kind: "replace", assetId: "yahoo:AGG" },
    });

    saveLabDraft(draft);
    const loaded = loadLabDraft();
    expect(loaded).toEqual(draft);

    clearLabDraft();
    expect(loadLabDraft()).toBeNull();
  });

  it("tolera JSON inválido, slots duplicados, pesos inválidos y límites excedidos", () => {
    expect(parseLabDraft(null)).toBeNull();
    expect(parseLabDraft("{corrupto")).toBeNull();
    expect(parseLabDraft("[]")).toBeNull();

    const tooManyCandidates = Array.from({ length: 18 }, (_, i) => `yahoo:T${i}`);
    const parsed = parseLabDraft(
      JSON.stringify({
        lab: {
          activeSlot: 99,
          portfolios: [
            {
              slot: 0,
              name: "Ok",
              rebalance: "invalido",
              origin: "raro",
              weights: [
                { id: "yahoo:SPY", pct: 60 },
                { id: "malo", pct: 20 },
                { id: "yahoo:AGG", pct: -10 },
              ],
            },
            { slot: 0, name: "Duplicada", weights: [{ id: "yahoo:QQQ", pct: 100 }] },
            { slot: 5, name: "Fuera", weights: [{ id: "yahoo:QQQ", pct: 100 }] },
          ],
          settings: { initialCapital: -5, transactionCostBps: -2, range: "99", benchmark: "invalido" },
        },
        method: "invalido",
        fitCandidates: [...tooManyCandidates, "yahoo:T0"],
        fitWeightPct: 200,
        fitFunding: { kind: "replace", assetId: "bad" },
      })
    );

    expect(parsed?.lab?.portfolios).toHaveLength(1);
    expect(parsed?.lab?.portfolios[0]).toEqual({
      slot: 0,
      name: "Ok",
      rebalance: "quarterly",
      origin: "manual",
      weights: [{ id: "yahoo:SPY", pct: 60 }],
    });
    expect(parsed?.lab?.activeSlot).toBe(0);
    expect(parsed?.lab?.settings.initialCapital).toBe(initialLab().settings.initialCapital);
    expect(parsed?.lab?.settings.transactionCostBps).toBe(initialLab().settings.transactionCostBps);
    expect(parsed?.lab?.settings.range).toBe("all");
    expect(parsed?.method).toBeUndefined();
    expect(parsed?.fitCandidates).toHaveLength(12);
    expect(parsed?.fitWeightPct).toBeUndefined();
    expect(parsed?.fitFunding).toBeUndefined();
  });

  it("no rompe si localStorage lanza errores", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("quota");
        },
        removeItem: () => {
          throw new Error("denied");
        },
      },
    });
    expect(loadLabDraft()).toBeNull();
    expect(() => saveLabDraft(makeDraft())).not.toThrow();
    expect(() => clearLabDraft()).not.toThrow();
    expect(LAB_STORAGE_KEY).toBe("turbonos:research:lab:v1");
  });

  it("isDefaultLab distingue el estado inicial de cualquier cambio", () => {
    const base = initialLab();
    expect(isDefaultLab(base)).toBe(true);
    expect(isDefaultLab({ ...base, settings: { ...base.settings, initialCapital: 25_000 } })).toBe(false);
    expect(isDefaultLab({ ...base, portfolios: [{ ...base.portfolios[0], name: "Otra" }, base.portfolios[1]] })).toBe(false);
  });
});
