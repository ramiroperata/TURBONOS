import { describe, expect, it } from "vitest";
import emComparablesData from "@/data/em_comparables.json";
import {
  RATING_AGENCIES,
  computeCompositeRating,
  computeEmBucketSummaries,
  computeEmPeerRows,
  notchToBucket,
  parBondModifiedDuration,
  ratingToNotch,
} from "@/engine/ecosystemEngine";
import { isValidIsoDate } from "@/lib/catalogValidation";
import type { CurveFitResult, EmComparablePeer, EmComparablesFile, SovereignRatings } from "@/types/turbonos";

const data = emComparablesData as EmComparablesFile;

const flatCurve = (y: number, from = 0.5, to = 8): CurveFitResult => ({
  points: [
    { x: from, y },
    { x: to, y },
  ],
  predict: () => y,
  spreadBpsByTicker: {},
});

const peer = (country: string, ratings: SovereignRatings, yieldPct: number, embiBps = 300): EmComparablePeer => ({
  country,
  ratings,
  ratingsAsOf: "2026-12-21",
  embiBps,
  yield5yPct: yieldPct,
  yield10yPct: yieldPct,
  note: "",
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
    const summaries = computeEmBucketSummaries(computeEmPeerRows(peers, curve), curve);
    expect(summaries.map((s) => s.bucket)).toEqual(["BB", "B"]);
    expect(summaries[0]).toMatchObject({ countries: ["A", "B"], count: 2, medianSpreadBps: 250, argVsMedianBps: 330 });
    expect(summaries[0].medianYieldPct).toBeCloseTo(7.2, 10);
    expect(summaries[0].ratingsAsOf).toBe("2026-12-21");
  });

  it("interpola la curva en la duration mediana", () => {
    const curve: CurveFitResult = { ...flatCurve(0), points: [{ x: 2, y: 8 }, { x: 6, y: 12 }] };
    const rows = computeEmPeerRows([peers[0]], curve);
    const md = parBondModifiedDuration(7, 5);
    expect(md).toBeCloseTo(4.158, 3);
    expect(rows[0].argYieldPct).toBeCloseTo(6 + md, 10);
    expect(rows[0].argSpreadBps).toBe(Math.round((md - 1) * 100));
  });

  it.each([
    ["sin curva", undefined],
    ["curva vacía", { ...flatCurve(10), points: [] }],
    ["curva que no llega a ese tramo", flatCurve(10, 0.5, 3)],
  ])("%s → null", (_label, curve) => {
    const rows = computeEmPeerRows(peers, curve);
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

  it("los rendimientos curados llevan su propia fecha", () => {
    expect(isValidIsoDate(data.yieldsAsOf)).toBe(true);
  });
});
