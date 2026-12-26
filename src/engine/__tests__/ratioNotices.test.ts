import { describe, expect, it } from "vitest";
import { premiumChecks, ratioEventMismatches, ratioNotices } from "@/engine/equity/ratioNotices";
import type { CedearRatiosFile, CedearRatioTerm } from "@/lib/equity/cedearRatios";
import type { CorporateAction } from "@/types/equityData";

const SOURCE = { name: "Aviso de prueba", url: "https://example.com/aviso" };

const term = (from: string | null, cedears: number, over: Partial<CedearRatioTerm> = {}): CedearRatioTerm => ({
  from,
  cedears,
  shares: 1,
  source: SOURCE,
  checkedISO: "2026-12-20",
  ...over,
});

const file = (programs: Record<string, CedearRatioTerm[]>): CedearRatiosFile => ({
  _metadata: { description: "Archivo de prueba", sources: [] },
  programs: Object.fromEntries(
    Object.entries(programs).map(([symbol, ratios]) => [symbol, { name: symbol, underlying: symbol, market: "NYSE", issuer: "comafi", kind: "accion", ratios }])
  ),
});

/** De 20 a 60 CEDEARs por acción: los precios anteriores se multiplican por 1/3. */
const change = (over: Partial<CorporateAction> = {}): CorporateAction => ({
  key: "cedears:AAA",
  date: "2026-05-29",
  kind: "ratio",
  factor: 1 / 3,
  ratio: { before: { cedears: 20, shares: 1 }, after: { cedears: 60, shares: 1 } },
  source: SOURCE,
  ...over,
});
const split = (over: Partial<CorporateAction> = {}): CorporateAction => ({ key: "cedears:BBB", date: "2026-12-10", kind: "split", factor: 0.1, source: SOURCE, ...over });

const TODAY = "2026-12-24";
const NO_RATIOS = file({});

describe("avisos", () => {
  it("trae los próximos y los de hasta 30 días atrás, por fecha", () => {
    const actions = [
      change({ date: "2027-01-15" }),
      split(),
      split({ key: "cedears:CCC", date: "2026-11-24" }),
      split({ key: "cedears:DDD", date: "2026-11-23" }),
    ];
    const notices = ratioNotices(actions, NO_RATIOS, TODAY);
    expect(notices.map((n) => [n.symbol, n.isUpcoming])).toEqual([["CCC", false], ["BBB", false], ["AAA", true]]);
    expect(notices[2]).toEqual({
      symbol: "AAA",
      kind: "ratio",
      date: "2027-01-15",
      from: { cedears: 20, shares: 1 },
      to: { cedears: 60, shares: 1 },
      factor: 1 / 3,
      source: SOURCE,
      isUpcoming: true,
    });
  });

  it("el día del cambio ya no es próximo: el precio es el nuevo", () => {
    expect(ratioNotices([change({ date: TODAY })], NO_RATIOS, TODAY)[0].isUpcoming).toBe(false);
  });

  it("un split sin cambio de ratio también avisa, y no inventa un ratio", () => {
    expect(ratioNotices([split()], NO_RATIOS, TODAY)[0]).toMatchObject({ kind: "split", from: null, to: null, factor: 0.1 });
  });

  it("los eventos de acciones locales no son avisos de CEDEARs", () => {
    expect(ratioNotices([split({ key: "stocks:BBB" })], NO_RATIOS, TODAY)).toEqual([]);
  });

  it("un cambio que compensa un split se avisa antes, sin mover el precio, y después no", () => {
    const data = file({ AAA: [term(null, 20), term("2027-01-15", 2, { offsetsSplit: true })] });
    expect(ratioNotices([], data, TODAY)).toEqual([
      { symbol: "AAA", kind: "ratio", date: "2027-01-15", from: { cedears: 20, shares: 1 }, to: { cedears: 2, shares: 1 }, factor: 1, source: SOURCE, isUpcoming: true },
    ]);
    expect(ratioNotices([], data, "2027-01-15")).toEqual([]);
  });

  it("un cambio común que está en los dos archivos avisa una sola vez", () => {
    const data = file({ AAA: [term(null, 20), term("2027-01-15", 60)] });
    expect(ratioNotices([change({ date: "2027-01-15" })], data, TODAY)).toHaveLength(1);
  });
});

describe("cruce de ratios y eventos", () => {
  const DATA = file({ AAA: [term(null, 20), term("2026-05-29", 60)], BBB: [term("2024-01-02", 5)] });

  it("coinciden: el split de un CEDEAR sin cambio de ratio no necesita tramo", () => {
    expect(ratioEventMismatches(DATA, [change(), split()])).toEqual([]);
  });

  it("falta el evento, o está en otra fecha", () => {
    expect(ratioEventMismatches(DATA, [])).toEqual([expect.stringContaining("no tiene su evento")]);
    expect(ratioEventMismatches(DATA, [change({ date: "2026-06-01" })])).toEqual([
      expect.stringContaining("AAA, 2026-05-29: el cambio de 20:1 a 60:1 no tiene su evento"),
      expect.stringContaining("cedears:AAA, 2026-06-01: el evento no tiene su cambio"),
    ]);
  });

  it("cargado como split no vale: la pantalla no sabría que el ratio cambió", () => {
    expect(ratioEventMismatches(DATA, [change({ kind: "split", ratio: undefined })])).toEqual([expect.stringContaining("no tiene su evento")]);
  });

  it("un evento de ratio sobre el primer tramo o sobre un papel sin programa no tiene de dónde salir", () => {
    const orphans = [change(), change({ key: "cedears:BBB", date: "2024-01-02" }), change({ key: "cedears:CCC" }), change({ key: "stocks:AAA" })];
    expect(ratioEventMismatches(DATA, orphans)).toHaveLength(3);
  });

  it("los ratios tienen que ser los mismos, aunque se escriban distinto", () => {
    const ratio = (before: number, after: number, shares = 1) => ({ before: { cedears: before, shares }, after: { cedears: after, shares } });
    expect(ratioEventMismatches(DATA, [change({ ratio: ratio(40, 120, 2) })])).toEqual([]);
    expect(ratioEventMismatches(DATA, [change({ ratio: ratio(10, 30) })])).toEqual([expect.stringContaining("de 10:1 a 30:1")]);
    expect(ratioEventMismatches(DATA, [change({ ratio: undefined })])).toEqual([expect.stringContaining("no dice el ratio")]);
  });

  it("el factor es el ratio viejo sobre el nuevo: ni al revés, ni redondeado, ni vacío", () => {
    for (const factor of [3, 0.333, 1, null]) {
      expect(ratioEventMismatches(DATA, [change({ factor })]), String(factor)).toEqual([expect.stringContaining("el factor es")]);
    }
  });

  it("si agrupa, el factor es mayor que uno", () => {
    const data = file({ AAA: [term(null, 5), term("2026-05-29", 1, { shares: 3 })] });
    const ratio = { before: { cedears: 5, shares: 1 }, after: { cedears: 1, shares: 3 } };
    expect(ratioEventMismatches(data, [change({ ratio, factor: 15 })])).toEqual([]);
  });

  it("si compensa un split el precio no salta: cualquier evento ese día corregiría de más", () => {
    const data = file({ AAA: [term(null, 20), term("2026-05-29", 2, { offsetsSplit: true })] });
    const ratio = { before: { cedears: 20, shares: 1 }, after: { cedears: 2, shares: 1 } };
    expect(ratioEventMismatches(data, [])).toEqual([]);
    expect(ratioEventMismatches(data, [change({ ratio, factor: 10 })])).toEqual([expect.stringContaining("el evento sobra")]);
    expect(ratioEventMismatches(data, [split({ key: "cedears:AAA", date: "2026-05-29" })])).toEqual([expect.stringContaining("el evento sobra")]);
  });
});

describe("primas que no cierran", () => {
  it("con operaciones manda a revisar el ratio; sin ellas, el precio es viejo", () => {
    expect(
      premiumChecks([
        // Ratio 20 en vez de 60.
        { symbol: "AAA", premiumPct: -66.7, operations: 5000 },
        { symbol: "BBB", premiumPct: 12.3, operations: 3 },
        { symbol: "CCC", premiumPct: 12.3, operations: null },
      ])
    ).toEqual([
      { symbol: "AAA", premiumPct: -66.7, check: "revisar-ratio" },
      { symbol: "BBB", premiumPct: 12.3, check: "precio-viejo" },
      { symbol: "CCC", premiumPct: 12.3, check: "precio-viejo" },
    ]);
  });

  it("no marca una prima normal ni una sin calcular", () => {
    expect(
      premiumChecks([
        { symbol: "AAA", premiumPct: 0.8, operations: 5000 },
        { symbol: "BBB", premiumPct: -10, operations: 5000 },
        { symbol: "CCC", premiumPct: null, operations: 5000 },
      ])
    ).toEqual([]);
  });
});
