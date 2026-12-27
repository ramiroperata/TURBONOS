import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearStorageWriteError,
  getLastStorageWriteError,
  parsePortfolioTrades,
  savePortfolio,
  savePortfolioTrades,
  subscribeStorage,
  writeKey,
} from "@/lib/storage";

const makeStorage = (impl?: Partial<Storage>): Storage => {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => data.get(k) ?? null,
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (k: string) => {
      data.delete(k);
    },
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    ...impl,
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
  clearStorageWriteError();
});

describe("storage de Cartera", () => {
  it("parsePortfolioTrades devuelve fxMepAtTrade null si falta (nunca 1500) y preserva fxCclAtTrade", () => {
    const raw = JSON.stringify([
      {
        id: "t1",
        date: "2024-03-10",
        side: "BUY",
        ticker: "AL30",
        species: "ccl",
        nominalVN: 1000,
        pricePer100: 50,
        feePct: 0.5,
        fxCclAtTrade: 1080,
      },
      {
        id: "t2",
        date: "2024-03-11",
        side: "BUY",
        ticker: "GD30",
        species: "mep",
        nominalVN: 500,
        pricePer100: 52,
        feePct: 0,
        fxMepAtTrade: -10,
      },
    ]);
    const parsed = parsePortfolioTrades(raw);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ id: "t1", fxMepAtTrade: null, fxCclAtTrade: 1080 });
    expect(parsed[1]).toMatchObject({ id: "t2", fxMepAtTrade: null });
    expect(parsed[1].fxCclAtTrade).toBeUndefined();
  });

  it("expone QuotaExceededError y notifica suscriptores en writeKey, savePortfolio y savePortfolioTrades", () => {
    const quotaError = Object.assign(new Error("full"), { name: "QuotaExceededError" });
    const mockStorage = makeStorage({
      setItem: () => {
        throw quotaError;
      },
    });
    vi.stubGlobal("window", {
      localStorage: mockStorage,
      addEventListener: () => {},
      removeEventListener: () => {},
    });

    const events: number[] = [];
    const unsubscribe = subscribeStorage(() => events.push(events.length));

    expect(writeKey("turbonos:v1:portfolio_assets", "{}")).toBe(false);
    expect(getLastStorageWriteError()).toMatchObject({
      key: "turbonos:v1:portfolio_assets",
      kind: "quota",
    });

    expect(savePortfolio([])).toBe(false);
    expect(getLastStorageWriteError()).toMatchObject({
      key: "turbonos:v1:portfolio",
      kind: "quota",
    });

    expect(savePortfolioTrades([])).toBe(false);
    expect(getLastStorageWriteError()).toMatchObject({
      key: "turbonos:v2:portfolio_trades",
      kind: "quota",
    });
    expect(events.length).toBe(3);

    clearStorageWriteError();
    expect(getLastStorageWriteError()).toBeNull();
    expect(events.length).toBe(4);

    // Al volver a poder escribir, también retorna true y mantiene limpio el error.
    vi.stubGlobal("window", {
      localStorage: makeStorage(),
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    expect(writeKey("turbonos:v1:portfolio_assets", "{}")).toBe(true);
    expect(getLastStorageWriteError()).toBeNull();

    unsubscribe();
  });
});
