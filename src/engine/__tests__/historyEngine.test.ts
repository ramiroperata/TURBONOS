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
