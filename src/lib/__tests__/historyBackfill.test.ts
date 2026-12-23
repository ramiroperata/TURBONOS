import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import { catalogFlowsValidFrom, cerRealYieldAtDate, usdYieldAtDate } from "@/engine/relativeValueEngine";
import {
  BACKFILL_SOVEREIGNS_D,
  buildFxHistory,
  buildHistoricalSnapshotsFromFeeds,
  parseData912History,
  parseEmbiHistory,
  summarizeHistoryCoverage,
} from "@/lib/historyBackfill";
import { mergeDailySnapshots, mergeStoredWithBackfill } from "@/lib/historyStore";
import type { BondCatalogItem, DailyMarketSnapshot } from "@/types/turbonos";

const catalog = (catalogFile as { bonds: BondCatalogItem[] }).bonds;
const al30 = catalog.find((b) => b.ticker === "AL30")!;

/** Todos los días corridos, incluidos fines de semana y feriados. */
function calendarDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`); t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

const days = calendarDays("2026-06-22", "2026-08-31");
const flat = (close: number) => days.map((date) => ({ date, close }));
const feeds = () => ({
  bondSeriesByTicker: {
    ...Object.fromEntries(BACKFILL_SOVEREIGNS_D.map((tk) => [tk, flat(60)])),
    AL30: flat(90_000),
    AL30C: flat(57.6),
  },
  embiSeries: days.filter((d) => d !== "2026-08-04").map((date) => ({ date, value: 700.4 })),
  catalog,
  referenceDate: "2026-08-31",
});

describe("buildFxHistory", () => {
  it("da lo mismo que se guarda en la base, sin la rueda de hoy", () => {
    const { bondSeriesByTicker, referenceDate } = feeds();
    const fx = buildFxHistory({ ars: bondSeriesByTicker.AL30, mep: flat(60), cable: bondSeriesByTicker.AL30C }, referenceDate);
    const stored = buildHistoricalSnapshotsFromFeeds({ ...feeds(), minDate: "2026-06-22" }).snapshots;
    expect(fx).toEqual(stored.map(({ date, mep, ccl }) => ({ date, mep, ccl })));
    expect(fx.at(-1)).toEqual({ date: "2026-08-28", mep: 1500, ccl: 1562.5 });
  });

  it("descarta un cierre absurdo y sigue sin las patas que falten", () => {
    const at = (date: string, close: number) => ({ date, close });
    const ars = [at("2026-08-26", 90_000), at("2026-08-27", 90_000), at("2026-08-28", 90_000)];
    const mep = [at("2026-08-26", 60), at("2026-08-27", 6)];
    expect(buildFxHistory({ ars, mep, cable: [at("2026-08-27", 57.6), at("2026-08-28", 57.6)] }, "2026-08-31")).toEqual([
      { date: "2026-08-26", mep: 1500, ccl: null },
      { date: "2026-08-28", mep: null, ccl: 1562.5 },
    ]);
    expect(buildFxHistory({ ars: [], mep, cable: [] }, "2026-08-31")).toEqual([]);
  });
});

describe("buildHistoricalSnapshotsFromFeeds", () => {
  it("genera ruedas hábiles desde el último pago, con TIR, MEP, CCL y EMBI de esa fecha", () => {
    const { snapshots, stats } = buildHistoricalSnapshotsFromFeeds(feeds());
    expect(catalogFlowsValidFrom(al30)).toBe("2026-07-13");
    expect(stats.dateMin).toBe("2026-07-13");
    // La rueda de hoy (referenceDate) es del cron
    expect(stats.dateMax).toBe("2026-08-28");
    const dates = snapshots.map((s) => s.date);
    expect(dates).not.toContain("2026-07-18"); // sábado
    expect(dates).not.toContain("2026-08-17"); // feriado
    expect(dates).toContain("2026-08-18");

    const s = snapshots[0];
    expect(s.mep).toBe(1500);
    expect(s.ccl).toBe(1562.5);
    expect(s.embiBps).toBe(700);
    expect(Object.keys(s.bonds)).toHaveLength(11);
    expect(s.bonds.AL30.price).toBe(60);
    expect(s.bonds.AL30.yieldPct).toBeCloseTo(usdYieldAtDate(al30, s.date, 60)!, 3);
    // Sin dato exacto de EMBI ese día queda null: no se arrastra el anterior
    expect(snapshots.find((x) => x.date === "2026-08-04")!.embiBps).toBeNull();
    expect(stats.embiCount).toBe(stats.totalDates - 1);
    expect(stats.yieldsByTicker).toMatchObject({ AL30: stats.totalDates, GD46: stats.totalDates });
    expect(stats.skippedOutliers).toBe(0);
  });

  it("con minDate anterior al último pago guarda precios pero nunca TIR inválidas", () => {
    const { snapshots } = buildHistoricalSnapshotsFromFeeds({ ...feeds(), minDate: "2026-06-22" });
    expect(snapshots[0].date).toBe("2026-06-22");
    const before = snapshots.filter((s) => s.date < "2026-07-13");
    expect(before.length).toBeGreaterThan(0);
    for (const s of before) {
      for (const b of Object.values(s.bonds)) {
        expect(b.price).toBe(60);
        expect(b.yieldPct).toBeNull();
      }
    }
  });

  it("descarta MEP y CCL con canje absurdo y los deja null si falta una pata", () => {
    const f = feeds();
    f.bondSeriesByTicker.AL30C = flat(57.6)
      .filter((p) => p.date !== "2026-07-15")
      .map((p) =>
        p.date === "2026-07-14" ? { ...p, close: 30 } : p.date === "2026-07-16" ? { ...p, close: 80 } : p
      );
    const { snapshots, stats } = buildHistoricalSnapshotsFromFeeds(f);
    const at = (d: string) => snapshots.find((s) => s.date === d)!;
    expect(at("2026-07-14")).toMatchObject({ mep: null, ccl: null }); // canje +100%
    expect(at("2026-07-16")).toMatchObject({ mep: null, ccl: null }); // canje −25%
    expect(at("2026-07-15")).toMatchObject({ mep: 1500, ccl: null });
    expect(stats.skippedOutliers).toBe(2);
    expect(stats.mepCount).toBe(stats.totalDates - 2);
  });

  it("sin feeds devuelve vacío", () => {
    const { snapshots, stats } = buildHistoricalSnapshotsFromFeeds({ ...feeds(), bondSeriesByTicker: {} });
    expect(snapshots).toEqual([]);
    expect(stats).toMatchObject({ totalDates: 0, dateMin: null, dateMax: null });
  });
});

describe("TX28 y DICP en TIR real", () => {
  const tx28 = catalog.find((b) => b.ticker === "TX28")!;
  const dicp = catalog.find((b) => b.ticker === "DICP")!;
  const cerDays = calendarDays("2026-06-15", "2026-12-23");
  const closes = (close: number) => cerDays.map((date) => ({ date, close }));
  const cerSeries = calendarDays("2026-06-01", "2027-01-15").map((date, i) => ({ date, value: 800 + i * 0.6 }));
  const cerFeeds = () => ({
    bondSeriesByTicker: { AL30D: closes(60), TX28: closes(1430), DICP: closes(49_000) },
    embiSeries: [],
    cerSeries,
    catalog,
    referenceDate: "2026-12-22",
  });

  it("reconstruye cada bono desde su último corte con el mismo helper que Valor Relativo", () => {
    const { snapshots, stats } = buildHistoricalSnapshotsFromFeeds({ ...cerFeeds(), minDate: "2026-06-15" });
    const cerByDate = new Map(cerSeries.map((p) => [p.date, p.value]));
    for (const [bond, close, firstDate] of [
      [tx28, 1430, "2026-11-10"],
      [dicp, 49_000, "2026-06-30"],
    ] as const) {
      const withBond = snapshots.filter((s) => s.bonds[bond.ticker] !== undefined);
      expect(withBond[0].date).toBe(firstDate);
      expect(withBond[withBond.length - 1].date).toBe("2026-12-21");
      expect(stats.yieldsByTicker[bond.ticker]).toBe(withBond.length);
      for (const s of withBond) {
        expect(s.bonds[bond.ticker].yieldPct).toBeCloseTo(cerRealYieldAtDate(bond, s.date, close, cerByDate)!, 3);
      }
    }
  });

  it("sin CER no genera TX28 ni DICP y los soberanos no cambian", () => {
    const { snapshots, stats } = buildHistoricalSnapshotsFromFeeds({ ...cerFeeds(), cerSeries: [] });
    expect(stats.yieldsByTicker).toMatchObject({ TX28: 0, DICP: 0, AL30: stats.totalDates });
    expect(stats.dateMin).toBe("2026-07-13");
    expect(snapshots.every((s) => !("TX28" in s.bonds) && !("DICP" in s.bonds))).toBe(true);
  });

  it("no pisa las TIR del cron y completa las que faltan", () => {
    const { snapshots } = buildHistoricalSnapshotsFromFeeds(cerFeeds());
    const target = snapshots.find((s) => s.date === "2026-12-10")!;
    const cron: DailyMarketSnapshot = {
      ...target,
      capturedAt: "2026-12-10T21:15:00.000Z",
      bonds: { TX28: { price: 1435, yieldPct: 9.876, spreadVsCurveBps: 12, volumeArsM: 300 } },
    };
    const merged = mergeStoredWithBackfill([cron], snapshots).find((s) => s.date === cron.date)!;
    expect(merged.capturedAt).toBe(cron.capturedAt);
    expect(merged.bonds.TX28).toEqual(cron.bonds.TX28);
    expect(merged.bonds.DICP).toEqual(target.bonds.DICP);
  });
});

describe("parseo de feeds", () => {
  it("ignora filas inválidas", () => {
    expect(
      parseData912History([{ date: "2026-08-03", c: "60.5" }, { date: "x", c: 1 }, { date: "2026-08-04", c: 0 }, null])
    ).toEqual([{ date: "2026-08-03", close: 60.5 }]);
    expect(
      parseEmbiHistory([{ fecha: "2026-08-03", valor: 700 }, { fecha: "2026-08-04", valor: 99_999 }, { valor: 1 }])
    ).toEqual([{ date: "2026-08-03", value: 700 }]);
    expect(parseData912History({ error: "x" })).toEqual([]);
  });
});

describe("mergeDailySnapshots", () => {
  const entry = (price: number | null, yieldPct: number | null, volumeArsM: number | null = null) => ({
    price,
    yieldPct,
    spreadVsCurveBps: null,
    volumeArsM,
  });
  const cron: DailyMarketSnapshot = {
    date: "2026-08-03",
    capturedAt: "2026-08-03T21:15:00.000Z",
    mep: 1490,
    ccl: null,
    embiBps: null,
    caucion1dTna: 22.5,
    ggalPctChange: -1.3,
    familyVolumesArsM: { CER: 100 },
    bonds: { AL30: entry(61, null, 5000), S31G6: entry(120, 2.1, 900), TX28: entry(1800, 8, 400) },
  };
  const other: DailyMarketSnapshot = {
    date: "2026-08-03",
    capturedAt: "2026-08-03T22:00:00.000Z",
    mep: 1500,
    ccl: 1560,
    embiBps: 700,
    caucion1dTna: null,
    ggalPctChange: null,
    familyVolumesArsM: { FIXED: 50 },
    bonds: { AL30: entry(60, 10.5), GD30: entry(62, 9.5) },
  };

  it("FILL_MISSING_ONLY respeta todo lo del cron y completa solo huecos", () => {
    const m = mergeDailySnapshots(cron, other, "FILL_MISSING_ONLY");
    expect(m).toMatchObject({ mep: 1490, ccl: 1560, embiBps: 700, caucion1dTna: 22.5, ggalPctChange: -1.3 });
    expect(m.capturedAt).toBe(cron.capturedAt);
    expect(m.familyVolumesArsM).toEqual({ CER: 100, FIXED: 50 });
    expect(m.bonds.AL30).toEqual(entry(61, 10.5, 5000));
    expect(m.bonds.S31G6).toEqual(cron.bonds.S31G6);
    expect(m.bonds.TX28).toEqual(cron.bonds.TX28);
    expect(m.bonds.GD30).toEqual(other.bonds.GD30);
  });

  it("CRON_WINS actualiza el día sin perder bonos ni campos que no vinieron", () => {
    const m = mergeDailySnapshots(cron, other, "CRON_WINS");
    expect(m).toMatchObject({ mep: 1500, ccl: 1560, embiBps: 700, caucion1dTna: 22.5, ggalPctChange: -1.3 });
    expect(m.capturedAt).toBe(other.capturedAt);
    expect(m.bonds.AL30).toEqual(entry(60, 10.5, 5000));
    expect(m.bonds.S31G6).toEqual(cron.bonds.S31G6);
  });

  it("un cero guardado es un dato, no un hueco", () => {
    const m = mergeDailySnapshots({ ...cron, ggalPctChange: 0 }, { ...other, ggalPctChange: 3 }, "FILL_MISSING_ONLY");
    expect(m.ggalPctChange).toBe(0);
  });

  it("sin rueda previa devuelve la entrante, y aplicar dos veces da el mismo estado", () => {
    expect(mergeDailySnapshots(undefined, other, "FILL_MISSING_ONLY")).toEqual(other);
    const { snapshots } = buildHistoricalSnapshotsFromFeeds(feeds());
    const once = mergeStoredWithBackfill([cron], snapshots);
    expect(mergeStoredWithBackfill(once, snapshots)).toEqual(once);
    expect(once.find((s) => s.date === cron.date)!.caucion1dTna).toBe(22.5);
  });
});

describe("summarizeHistoryCoverage", () => {
  it("informa los huecos hábiles y no cuenta feriados ni fines de semana", () => {
    const at = (date: string) => ({ date }) as DailyMarketSnapshot;
    expect(summarizeHistoryCoverage([at("2026-08-19"), at("2026-08-14"), at("2026-08-21")])).toEqual({
      count: 3,
      dateMin: "2026-08-14",
      dateMax: "2026-08-21",
      missingBusinessDays: ["2026-08-18", "2026-08-20"],
    });
    expect(summarizeHistoryCoverage([]).count).toBe(0);
  });
});
