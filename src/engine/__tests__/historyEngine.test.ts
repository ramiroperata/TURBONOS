import { describe, expect, it } from "vitest";
import { buildHistoryPayload, computeGgalVar95 } from "@/engine/historyEngine";
import { subArgBusinessDays } from "@/lib/calendarAR";
import { MAX_SNAPSHOTS } from "@/lib/historyStore";
import type { DailyMarketSnapshot } from "@/types/turbonos";

const snaps = (returns: Array<number | null>): DailyMarketSnapshot[] =>
  returns.map((ggalPctChange, i) => ({
    date: subArgBusinessDays("2026-12-21", i),
    capturedAt: "2026-12-21T21:15:00.000Z",
    mep: null,
    ccl: null,
    embiBps: null,
    caucion1dTna: null,
    ggalPctChange,
    familyVolumesArsM: {},
    bonds: {},
  }));

describe("VaR 95% de GGAL", () => {
  // −12, −11, …, 12: el percentil 5 de 25 observaciones es el segundo peor retorno.
  const returns25 = Array.from({ length: 25 }, (_, i) => i - 12);

  it("con 25 retornos reales es el percentil 5 empírico", () => {
    expect(computeGgalVar95(snaps(returns25))).toEqual({ ggalVar95DailyPct: -11, ggalVar95IsReal: true });
    const payload = buildHistoryPayload({
      snapshots: snaps(returns25),
      backend: "kv_cron",
      valuations: [],
      valuationDateISO: "2026-12-21",
    });
    expect(payload).toMatchObject({ ggalVar95DailyPct: -11, ggalVar95IsReal: true });
  });

  it("con menos de 20 observaciones cae a la referencia, aunque haya más snapshots sin dato", () => {
    const fallback = { ggalVar95DailyPct: -4.2, ggalVar95IsReal: false };
    expect(computeGgalVar95(snaps(returns25.slice(0, 10)))).toEqual(fallback);
    expect(computeGgalVar95(snaps([...returns25.slice(0, 19), ...Array<null>(100).fill(null)]))).toEqual(fallback);
    expect(computeGgalVar95(snaps(returns25.slice(0, 20))).ggalVar95IsReal).toBe(true);
  });

  it("la retención del histórico es de 520 ruedas", () => {
    expect(MAX_SNAPSHOTS).toBe(520);
  });
});

describe("MEP, CCL y caución guardados", () => {
  const day = (date: string, mep: number | null, caucion1dTna: number | null = null) => ({ ...snaps([null])[0], date, mep, ccl: null, caucion1dTna });

  it("devuelve el último año en orden, sin ruedas futuras ni días sin ningún dato", () => {
    const payload = buildHistoryPayload({
      snapshots: [day("2026-12-18", 1662.9), day("2025-12-01", 1450), day("2026-12-17", null), day("2026-01-05", null, 30), day("2026-12-22", 1664.2)],
      backend: "kv_cron",
      valuations: [],
      valuationDateISO: "2026-12-21",
    });
    expect(payload.marketSeries).toEqual([
      { date: "2026-01-05", mep: null, ccl: null, caucion1dTna: 30 },
      { date: "2026-12-18", mep: 1662.9, ccl: null, caucion1dTna: null },
    ]);
  });

  it("completa con cierres públicos lo que la base no tiene, y lo guardado gana", () => {
    const payload = buildHistoryPayload({
      snapshots: [day("2026-12-18", 1662.9, 22), day("2026-12-21", null, 21)],
      backend: "kv_cron",
      valuations: [],
      valuationDateISO: "2026-12-21",
      publicFx: [
        { date: "2026-12-21", mep: 1670.9, ccl: 1763.9 },
        { date: "2026-12-17", mep: 1660, ccl: 1740 },
        { date: "2026-12-18", mep: 1, ccl: 1746.4 },
        { date: "2025-12-01", mep: 1450, ccl: 1500 },
      ],
    });
    expect(payload.marketSeries).toEqual([
      { date: "2026-12-17", mep: 1660, ccl: 1740, caucion1dTna: null },
      { date: "2026-12-18", mep: 1662.9, ccl: 1746.4, caucion1dTna: 22 },
      { date: "2026-12-21", mep: 1670.9, ccl: 1763.9, caucion1dTna: 21 },
    ]);
  });
});
