import { describe, expect, it } from "vitest";
import emComparablesData from "@/data/em_comparables.json";
import {
  RATING_AGENCIES,
  bulletModifiedDuration,
  computeCompositeRating,
  computeEmBucketSummaries,
  computeEmPeerRows,
  notchToBucket,
  parBondModifiedDuration,
  ratingToNotch,
  resolveEmbi,
  resolveUst5y,
  semiannualToTeaPct,
} from "@/engine/ecosystemEngine";
import { isValidIsoDate } from "@/lib/catalogValidation";
import { BCRP_EMBIG_SERIES } from "@/lib/emLiveData";
import { STATIC_UST_CURVE } from "@/lib/ustCurve";
import type {
  CurveFitResult,
  EmComparablePeer,
  EmComparablesFile,
  EmLiveData,
  SourcedValue,
  SovereignRatings,
} from "@/types/turbonos";

const data = emComparablesData as EmComparablesFile;

const flatCurve = (y: number, from = 0.5, to = 8): CurveFitResult => ({
  points: [
    { x: from, y },
    { x: to, y },
  ],
  predict: () => y,
  spreadBpsByTicker: {},
});

const UST: SourcedValue = { value: 4.8, asOf: "2026-12-18", source: "UST", live: false };

/** Eurobono de MD 4 con la TEA pedida. */
const peer = (country: string, ratings: SovereignRatings, teaPct: number, embiBps: number | null = 300): EmComparablePeer => ({
  country,
  ratings,
  ratingsAsOf: "2026-12-21",
  embiBps,
  embiSource: "Fuente EMBI",
  embiAsOf: "2026-12-17",
  yieldMethod: "EUROBOND",
  yieldUsdPct: (Math.sqrt(1 + teaPct / 100) - 1) * 200,
  yieldsSource: `Fuente ${country}`,
  yieldsAsOf: "2026-12-17",
  instrument: { name: "test", couponPct: 7, maturityDate: "2031-12-17", modifiedDuration: 4 },
  note: "",
});

const derivedPeer = (embiBps: number | null): EmComparablePeer => ({
  country: "Derivado",
  ratings: { sp: "BB" },
  ratingsAsOf: "2026-12-21",
  embiBps,
  embiSource: "Fuente EMBI",
  embiAsOf: "2026-12-17",
  embigSeries: "SERIE",
  yieldMethod: "UST_PLUS_EMBIG",
  note: "",
});

const liveData = (value: number, asOf: string): EmLiveData => ({
  updatedAt: "2026-12-21T12:00:00Z",
  embig: { SERIE: { value, asOf } },
});

describe("ratingToNotch", () => {
  it.each([
    ["AAA", "Aaa", 1],
    ["BBB-", "Baa3", 10],
    ["BB+", "Ba1", 11],
    ["BB-", "Ba3", 13],
    ["B+", "B1", 14],
    ["B-", "B3", 16],
    ["CCC+", "Caa1", 17],
    ["CC", "Ca", 20],
    ["C", "C", 21],
  ])("%s / %s → %i en las tres agencias", (letter, moodys, notch) => {
    expect(ratingToNotch("sp", letter)).toBe(notch);
    expect(ratingToNotch("fitch", letter)).toBe(notch);
    expect(ratingToNotch("moodys", moodys)).toBe(notch);
  });

  it("default es 21; tolera espacios y el menos tipográfico", () => {
    expect(ratingToNotch("sp", "D")).toBe(21);
    expect(ratingToNotch("sp", "SD")).toBe(21);
    expect(ratingToNotch("fitch", "RD")).toBe(21);
    expect(ratingToNotch("sp", " BB - ")).toBe(13);
    expect(ratingToNotch("fitch", "B−")).toBe(16);
  });

  it("código desconocido, NR o de otra agencia → null", () => {
    for (const code of ["NR", "", "XYZ", "Ba3"]) expect(ratingToNotch("sp", code)).toBeNull();
    expect(ratingToNotch("moodys", "BB-")).toBeNull();
  });
});

describe("computeCompositeRating", () => {
  it("tres agencias: mediana", () => {
    expect(computeCompositeRating({ sp: "BB-", moodys: "B1", fitch: "B+" })).toEqual({ notch: 14, label: "B+", bucket: "B" });
  });
  it("dos agencias: la más conservadora", () => {
    expect(computeCompositeRating({ sp: "BB-", fitch: "B+" })).toEqual({ notch: 14, label: "B+", bucket: "B" });
    expect(computeCompositeRating({ sp: "BB-", moodys: "NR", fitch: "B+" }).notch).toBe(14);
  });
  it("una agencia: esa calificación", () => {
    expect(computeCompositeRating({ moodys: "Caa1" })).toEqual({ notch: 17, label: "CCC+", bucket: "CCC_OR_BELOW" });
  });
  it("sin agencias: NR", () => {
    expect(computeCompositeRating({})).toEqual({ notch: null, label: "NR", bucket: "NR" });
  });
  it("bordes de los buckets", () => {
    expect([10, 11, 13, 14, 16, 17, 21, null].map(notchToBucket)).toEqual([
      "IG", "BB", "BB", "B", "B", "CCC_OR_BELOW", "CCC_OR_BELOW", "NR",
    ]);
  });
});

describe("spread de Argentina contra la mediana del bucket", () => {
  const peers = [
    peer("A", { sp: "BB" }, 7.0, 200),
    peer("B", { sp: "BB-" }, 7.4, 300),
    peer("C", { sp: "B" }, 9.0),
    peer("D", {}, 5.0),
  ];

  it("10,50% − 7,20% = +330 pb, con sus países y sin buckets vacíos ni NR", () => {
    const curve = flatCurve(10.5);
    const summaries = computeEmBucketSummaries(computeEmPeerRows(peers, UST, null, curve), curve);
    expect(summaries.map((s) => s.bucket)).toEqual(["BB", "B"]);
    expect(summaries[0]).toMatchObject({ countries: ["A", "B"], count: 2, medianSpreadBps: 250, argVsMedianBps: 330 });
    expect(summaries[0].medianYieldPct).toBeCloseTo(7.2, 10);
    expect(summaries[0].ratingsAsOf).toBe("2026-12-21");
  });

  it("interpola la curva en la duration del comparable", () => {
    const curve: CurveFitResult = { ...flatCurve(0), points: [{ x: 2, y: 8 }, { x: 6, y: 12 }] };
    const [row] = computeEmPeerRows([peers[0]], UST, null, curve);
    expect(row.argYieldPct).toBeCloseTo(10, 10);
    expect(row.argSpreadBps).toBe(300);
  });

  it("informa fuentes, rango de fechas y qué países son derivados", () => {
    const curve = flatCurve(10.5);
    const mixed = [peers[0], { ...peers[1], yieldsAsOf: "2026-12-15" }, derivedPeer(200)];
    const [bb] = computeEmBucketSummaries(computeEmPeerRows(mixed, UST, null, curve), curve);
    expect(bb).toMatchObject({
      derivedCountries: ["Derivado"],
      sources: ["Fuente A", "Fuente B", "UST + Fuente EMBI"],
      oldestAsOf: "2026-12-15",
      newestAsOf: "2026-12-17",
    });
  });

  it("un país sin EMBI no entra en la mediana de EMBI pero sí en la de TIR", () => {
    const curve = flatCurve(10.5);
    const mixed = [peers[0], { ...peers[1], embiBps: null }];
    const [bb] = computeEmBucketSummaries(computeEmPeerRows(mixed, UST, null, curve), curve);
    expect(bb).toMatchObject({ count: 2, medianSpreadBps: 200, embiCountries: ["A"] });
  });

  it("un derivado sin EMBI queda sin TIR ni spread, y fuera del resumen", () => {
    const curve = flatCurve(10.5);
    const rows = computeEmPeerRows([derivedPeer(null)], UST, null, curve);
    expect(rows[0]).toMatchObject({ embi: null, tir: null, modifiedDuration: null, argSpreadBps: null });
    expect(computeEmBucketSummaries(rows, curve)).toEqual([]);
  });

  it.each([
    ["sin curva", undefined],
    ["curva vacía", { ...flatCurve(10), points: [] }],
    ["curva que no llega a ese tramo", flatCurve(10, 0.5, 3)],
  ])("%s → null", (_label, curve) => {
    const rows = computeEmPeerRows(peers, UST, null, curve);
    expect(rows.every((r) => r.argSpreadBps === null)).toBe(true);
    for (const s of computeEmBucketSummaries(rows, curve)) {
      expect(s.argVsMedianBps).toBeNull();
      expect(Number.isFinite(s.medianYieldPct)).toBe(true);
    }
  });
});

describe("dataset de comparables EM", () => {
  const entries = [["Argentina", data.argentina] as const, ...data.peers.map((p) => [p.country, p] as const)];

  it.each(entries)("%s: fecha válida y códigos reconocidos", (_country, info) => {
    expect(isValidIsoDate(info.ratingsAsOf)).toBe(true);
    for (const agency of RATING_AGENCIES) {
      const code = info.ratings[agency];
      if (code !== undefined) expect(ratingToNotch(agency, code), `${agency} ${code}`).not.toBeNull();
    }
    expect(computeCompositeRating(info.ratings).bucket).not.toBe("NR");
  });

  it.each(entries)("%s: la perspectiva general es la mayoritaria", (_country, info) => {
    const votes = Object.values(info.outlooks ?? {}).filter((o) => o === info.outlook);
    expect(votes.length).toBeGreaterThanOrEqual(2);
  });

  it.each(data.peers.map((p) => [p.country, p] as const))("%s: EMBI y TIR con fuente y fecha", (_country, p) => {
    if (p.embiBps !== null) {
      expect(p.embiSource).toBeTruthy();
      expect(isValidIsoDate(p.embiAsOf)).toBe(true);
    }
    if (p.yieldMethod === "EUROBOND") {
      expect(p.yieldsSource).toBeTruthy();
      expect(isValidIsoDate(p.yieldsAsOf)).toBe(true);
      expect(isValidIsoDate(p.instrument.maturityDate)).toBe(true);
    } else {
      expect(BCRP_EMBIG_SERIES.map((s) => s.code)).toContain(p.embigSeries);
    }
    expect(computeEmPeerRows([p], resolveUst5y(STATIC_UST_CURVE), null, null)[0].tir).not.toBeNull();
  });
});

describe("TIR y EMBI con procedencia", () => {
  it("semestral a TEA: 8% → 8,16%", () => {
    expect(semiannualToTeaPct(8)).toBeCloseTo(8.16, 10);
  });

  it("duration de un bullet: coincide con la fórmula a la par y es null si venció", () => {
    // 2026→2031 tiene un bisiesto: 5 años de 365,25 días con error de horas.
    expect(bulletModifiedDuration(7, 7, "2031-12-17", "2026-12-17")).toBeCloseTo(parBondModifiedDuration(7, 5), 2);
    expect(bulletModifiedDuration(7, 7, "2026-12-17", "2026-12-17")).toBeNull();
  });

  it("derivada: Treasury + EMBIG, en TEA, con el corte del componente más viejo", () => {
    const [row] = computeEmPeerRows([derivedPeer(200)], UST, null, null);
    expect(row.tir?.value).toBeCloseTo(semiannualToTeaPct(6.8), 10);
    expect(row.tir).toMatchObject({ asOf: "2026-12-17", source: "UST + Fuente EMBI", live: false });
    expect(row.modifiedDuration).toBeCloseTo(parBondModifiedDuration(6.8, 5), 10);
  });

  it("el vivo reemplaza al guardado y arrastra su fuente y fecha", () => {
    const live = liveData(180, "2026-12-18");
    const ust = resolveUst5y({
      points: [{ years: 3, label: "3Y", yieldPct: 4.9 }, { years: 7, label: "7Y", yieldPct: 5.1 }],
      source: "US_TREASURY_OFFICIAL",
      asOfDate: "2026-12-21",
    });
    expect(ust).toMatchObject({ asOf: "2026-12-21", live: true });
    expect(ust.value).toBeCloseTo(5, 10);
    const [row] = computeEmPeerRows([derivedPeer(200)], ust, live, null);
    expect(row.embi).toEqual({ value: 180, asOf: "2026-12-18", source: "BCRP (EMBIG)", live: true });
    expect(row.tir?.value).toBeCloseTo(semiannualToTeaPct(6.8), 10);
    expect(row.tir?.live).toBe(true);
  });

  it("sin API, o con un vivo más viejo, queda el guardado", () => {
    const stored = { value: 200, asOf: "2026-12-17", source: "Fuente EMBI", live: false };
    expect(resolveEmbi(derivedPeer(200), null)).toEqual(stored);
    expect(resolveEmbi(derivedPeer(200), liveData(180, "2026-12-10"))).toEqual(stored);
    expect(resolveUst5y(STATIC_UST_CURVE)).toMatchObject({ asOf: STATIC_UST_CURVE.asOfDate, live: false });
  });
});
