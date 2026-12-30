import { afterEach, describe, expect, it, vi } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import { historicalSettlementDate } from "@/engine/bondTrack";
import { buildReturnPanel, nativeReturns } from "@/engine/portfolio/returnPanel";
import { fetchData912Histories } from "@/lib/data912History";
import {
  adjustSplits,
  bondPayments,
  buildHistoryPayload,
  cleanCloses,
  parseFeedKey,
  type RawClose,
} from "@/lib/portfolio/historyPayload";
import { bondFlowsSince, flowAmount, type PayingBond } from "@/lib/pastBondFlows";
import { bondOfSpecies, loadHistoryBundle, storedBondCloses } from "@/lib/portfolio/priceHistory";
import type { BondCatalogItem, CorporateBondItem, DailyMarketSnapshot } from "@/types/turbonos";

const catalog = (bondsCatalogData as unknown as { bonds: BondCatalogItem[] }).bonds;
const bond = (ticker: string) => catalog.find((b) => b.ticker === ticker)!;
const day = (date: string, close: number, open?: number, volume = 100): RawClose => ({ date, close, volume, ...(open ? { open } : {}) });
const closesOf = (points: RawClose[]) => points.map((p) => p.close);

describe("pagos de una ON", () => {
  it("con primer cupón largo no inventa un pago entre la emisión y ese cupón", () => {
    // PLC3O: emitida el 30/4/2025, paga por primera vez a los nueve meses.
    expect(bondFlowsSince(bondOfSpecies("PLC3O")!.bond, "2025-01-01")[0].date).toBe("2026-01-30");
  });

  it("CS44O, rescatada al 101% el 17/7/2026: lo cobrado incluye la prima", () => {
    const flows = bondFlowsSince(bondOfSpecies("CS44D")!.bond, "2024-01-01");
    expect(flows.map((f) => f.date)).toEqual(["2024-07-17", "2025-01-17", "2025-07-17", "2026-01-17", "2026-07-17"]);
    // 2,975342474% de intereses según el aviso de rescate.
    expect(flowAmount(flows[4])).toBeCloseTo(103.975342, 5);
  });
});

describe("cleanCloses", () => {
  it("el 3/8/2023, con la fuente mal cargada, saca también un salto chico", () => {
    // T, CEDEAR: −13% el 3/8/2023 y +16% al día siguiente.
    const out = cleanCloses([day("2023-08-02", 1000), day("2023-08-03", 867), day("2023-08-04", 1008)]);
    expect(out.map((p) => p.date)).toEqual(["2023-08-02", "2023-08-04"]);
  });

  it("saca un salto de dos ruedas y uno de 99,9%", () => {
    const meli = [day("2023-11-27", 20_000), day("2023-11-28", 38_840), day("2023-11-29", 38_490), day("2023-11-30", 19_800)];
    expect(closesOf(cleanCloses(meli))).toEqual([20_000, 19_800]);
    const gd35 = [day("2021-11-03", 6700), day("2021-11-04", 6.8), day("2021-11-05", 6805)];
    expect(closesOf(cleanCloses(gd35))).toEqual([6700, 6805]);
  });

  it("conserva los movimientos reales, se reviertan o no", () => {
    // YPFD después del balotaje, y los CEDEARs antes y después de la elección de octubre de 2023.
    expect(cleanCloses([day("2023-11-17", 12_000), day("2023-11-21", 16_632), day("2023-11-22", 16_400)])).toHaveLength(3);
    expect(cleanCloses([day("2023-10-19", 1000), day("2023-10-20", 1210), day("2023-10-23", 995)])).toHaveLength(3);
    expect(cleanCloses([day("2023-11-27", 1000), day("2023-11-28", 920), day("2023-11-29", 1005)])).toHaveLength(3);
    // CELU: abrió donde había cerrado y se movió con la rueda abierta.
    expect(cleanCloses([day("2026-02-13", 303), day("2026-02-18", 187, 297), day("2026-02-19", 279)])).toHaveLength(3);
  });

  it("una rueda sin operaciones repite un cierre viejo y queda sin dato", () => {
    expect(closesOf(cleanCloses([day("2024-05-02", 10), day("2024-05-03", 10, undefined, 0), day("2024-05-06", 11)]))).toEqual([10, 11]);
  });
});

describe("adjustSplits", () => {
  it("YPFD 10 a 1 el 3/8/2026: usa 1/10 y no el cociente observado", () => {
    const { closes, adjustments } = adjustSplits("stocks:YPFD", [
      day("2026-07-30", 81_400),
      day("2026-07-31", 83_000),
      day("2026-08-03", 8105, 8150),
      day("2026-08-04", 7855),
    ]);
    expect(adjustments).toEqual([{ key: "stocks:YPFD", date: "2026-08-03", factor: 0.1 }]);
    expect(closes.map((c) => c.close)).toEqual([8140, 8300, 8105, 7855]);
  });

  it("un CEDEAR que cambia de ratio, y uno que agrupa", () => {
    expect(adjustSplits("cedears:MSFT", [day("2022-11-16", 9000), day("2022-11-17", 3087, 3010)]).adjustments[0].factor).toBeCloseTo(1 / 3, 12);
    const { closes, adjustments } = adjustSplits("cedears:DD", [day("2026-06-22", 14_680), day("2026-06-30", 42_360, 42_240)]);
    expect(adjustments[0].factor).toBe(3);
    expect(closes[0].close).toBe(44_040);
  });

  it("acumula dos splits del mismo papel", () => {
    const { closes } = adjustSplits("cedears:XX", [day("2024-01-02", 600), day("2024-01-03", 300, 300), day("2024-06-03", 100, 100)]);
    expect(closes.map((c) => c.close)).toEqual([100, 100, 100]);
  });

  it("una caída real no es un split aunque termine cerca de la mitad", () => {
    // GGAL después de las PASO de 2019 y CAR en 2026: abrieron lejos de la mitad.
    expect(adjustSplits("stocks:GGAL", [day("2019-08-09", 174.55), day("2019-08-12", 92.4, 105.2)]).adjustments).toEqual([]);
    expect(adjustSplits("cedears:CAR", [day("2026-04-22", 24_950), day("2026-04-23", 12_900, 24_000)]).adjustments).toEqual([]);
  });

  it("dividendo en acciones con proporción conocida, y sin conocer: la historia arranca ahí", () => {
    const come = adjustSplits("stocks:COME", [day("2025-08-12", 132.5), day("2025-08-13", 61, 60)]);
    expect(1 / come.adjustments[0].factor).toBeCloseTo(2.2443, 4);
    const semi = adjustSplits("stocks:SEMI", [day("2024-12-16", 164.25), day("2024-12-17", 43.75, 39.85), day("2024-12-18", 40.95)]);
    expect(semi.adjustments).toEqual([]);
    expect(semi.closes.map((c) => c.date)).toEqual(["2024-12-17", "2024-12-18"]);
  });

  it("corta la historia en un salto que ningún split explica", () => {
    const { closes, adjustments } = adjustSplits("stocks:XXXX", [day("2025-01-02", 1000), day("2025-01-03", 222, 222), day("2025-01-06", 225)]);
    expect(adjustments).toEqual([]);
    expect(closes).toHaveLength(2);
  });
});

describe("bondPayments", () => {
  const cerByDate = new Map<string, number>();
  const usd = { currency: "USD" as const, cerByDate, mepAt: () => null };

  it("AL30D: el pago del 9/7/2026 sale del precio en la rueda del 8", () => {
    // El 9 es feriado y el 10, puente: el pago y la liquidación del 8 caen el lunes 13.
    expect(historicalSettlementDate("2026-07-08")).toBe("2026-07-13");
    expect(bondPayments(bond("AL30"), { ...usd, fromISO: "2026-01-05", toISO: "2026-12-23" })).toEqual([
      { date: "2026-01-08", amount: 8.3 },
      { date: "2026-07-08", amount: 8.27 },
    ]);
  });

  it("AL30 en pesos cobra en dólares: al MEP de esa rueda, y sin MEP no se sabe", () => {
    const window = { currency: "ARS" as const, cerByDate, fromISO: "2026-06-01", toISO: "2026-12-23" };
    expect(bondPayments(bond("AL30"), { ...window, mepAt: () => 1500 })).toEqual([{ date: "2026-07-08", amount: 12_405 }]);
    expect(bondPayments(bond("AL30"), { ...window, mepAt: () => null })[0].amount).toBeNull();
  });

  it("TX28: reconstruye cuota e interés sobre saldo con el CER de 10 días hábiles antes", () => {
    // Residual 60 antes del 9/5/2026 (sábado, se paga el 11) y 50 antes del 9/11/2026.
    const cer = new Map([["2026-04-24", 225.439], ["2026-10-23", 450.878]]);
    const paid = bondPayments(bond("TX28"), { currency: "ARS", cerByDate: cer, mepAt: () => null, fromISO: "2026-01-05", toISO: "2026-12-23" });
    expect(paid[0]).toEqual({ date: "2026-05-08", amount: 106.75 });
    expect(paid[1]).toEqual({ date: "2026-11-05", amount: 211.25 });
  });

  it("DICP capitaliza: la cuota es 1/20 del nominal capitalizado", () => {
    const paid = bondPayments(bond("DICP"), {
      currency: "ARS",
      cerByDate: { get: () => 1.45506394 } as unknown as ReadonlyMap<string, number>,
      mepAt: () => null,
      fromISO: "2026-01-05",
      toISO: "2026-12-23",
    });
    // 126,99367 / 20 + 80% de 126,99367 × 5,83% / 2.
    expect(paid).toHaveLength(1);
    expect(paid[0].amount!).toBeCloseTo(6.34968 + 2.96149, 3);
  });

  it("sin CER o sin la tasa de entonces, la fecha queda con monto null", () => {
    const window = { currency: "ARS" as const, mepAt: () => null };
    expect(bondPayments(bond("TX28"), { ...window, cerByDate, fromISO: "2026-06-01", toISO: "2026-12-23" })).toEqual([{ date: "2026-11-05", amount: null }]);
    const par = bondPayments(bond("PARP"), {
      ...window,
      cerByDate: { get: () => 1.45506394 } as unknown as ReadonlyMap<string, number>,
      fromISO: "2019-01-02",
      toISO: "2019-12-30",
    });
    expect(par.map((p) => p.amount)).toEqual([null, 0.885]);
  });

  it("una Lecap no paga nada antes de vencer, y una ON paga su cupón desde la emisión", () => {
    expect(bondPayments(bond("S31G7"), { currency: "ARS", cerByDate, mepAt: () => null, fromISO: "2026-01-05", toISO: "2026-12-23" })).toEqual([]);
    const on: PayingBond = {
      ticker: "TEST1", issuer: "X", sector: "X", law: "ARG", couponTnaPct: 8, maturityDate: "2028-03-15", paymentsPerYear: 2,
      residualPct: 100, issueDate: "2025-06-15", dayCount: "30/360",
      cashflows: [
        { date: "2026-09-15", interest: 4, amortization: 0, amount: 4 },
        { date: "2027-03-15", interest: 4, amortization: 0, amount: 4 },
        { date: "2027-09-15", interest: 4, amortization: 0, amount: 4 },
        { date: "2028-03-15", interest: 4, amortization: 100, amount: 104 },
      ],
    } as CorporateBondItem & { cashflows: BondCatalogItem["cashflows"] };
    const paid = bondPayments(on, { ...usd, fromISO: "2025-06-20", toISO: "2026-12-23" });
    // El primero es corto: 90 días desde la emisión.
    expect(paid.map((p) => p.amount)).toEqual([2, 4, 4]);
  });
});

describe("buildHistoryPayload", () => {
  const empty = { fx: [], official: [], cer: [], plazoFijo: [], tamar: [], updatedAt: "2026-12-23T21:00:00Z" };

  it("alinea todo con las ruedas de AL30 y no completa los huecos", () => {
    const payload = buildHistoryPayload({
      ...empty,
      keys: ["bonds:AL30D", "stocks:YPFD", "cedears:NADA"],
      fromISO: "2026-07-07",
      axis: [{ date: "2026-07-07" }, { date: "2026-07-08" }, { date: "2026-07-09" }, { date: "2026-07-10" }, { date: "2026-07-13" }],
      histories: {
        "bonds:AL30D": {
          currency: "USD",
          closes: [{ date: "2026-07-07", close: 64.4 }, { date: "2026-07-08", close: 55.96 }, { date: "2026-07-13", close: 56 }],
          payments: [{ date: "2026-07-08", amount: 8.27 }],
          adjustments: [],
        },
        "stocks:YPFD": {
          currency: "ARS",
          closes: [{ date: "2026-07-07", close: 80 }],
          payments: [],
          adjustments: [{ key: "stocks:YPFD", date: "2020-01-02", factor: 0.5 }],
          lastTrade: { date: "2026-07-07", volume: 1_000 },
        },
      },
      fx: [{ date: "2026-07-08", mep: 1500.1234, ccl: null }],
    });
    // El 9/7 es feriado; el 10/7, puente sin liquidación, hubo rueda.
    expect(payload.dates).toEqual(["2026-07-07", "2026-07-08", "2026-07-10", "2026-07-13"]);
    expect(payload.prices["bonds:AL30D"]).toEqual([64.4, 55.96, null, 56]);
    expect(payload.fx.mep).toEqual([null, 1500.12, null, null]);
    expect(payload.missing).toEqual(["cedears:NADA"]);
    expect(payload.lastTrades).toEqual({ "stocks:YPFD": { date: "2026-07-07", volume: 1_000 } });
    // Un split anterior a la ventana igual va: hace falta para una compra vieja.
    expect(payload.adjustments).toHaveLength(1);
    const returns = nativeReturns(buildReturnPanel(payload), "bonds:AL30D");
    expect(returns[1]!).toBeCloseTo((55.96 + 8.27) / 64.4 - 1, 10);
  });

  it("antes de que exista AL30 usa las ruedas de los papeles pedidos", () => {
    const payload = buildHistoryPayload({
      ...empty,
      keys: ["stocks:GGAL"],
      fromISO: "2021-09-01",
      axis: [{ date: "2021-09-16" }],
      histories: {
        "stocks:GGAL": { currency: "ARS", closes: [{ date: "2021-09-15", close: 1 }, { date: "2021-09-16", close: 2 }, { date: "2021-09-17", close: 3 }], payments: [], adjustments: [] },
      },
    });
    expect(payload.dates).toEqual(["2021-09-15", "2021-09-16"]);
  });

  it("calcula normalTurnover de hasta 20 ruedas previas excluyendo latestSessionISO", () => {
    const sessions = [
      "2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30",
      "2026-11-02", "2026-11-03",
    ];
    const turnoverArs = new Map<string, number>([
      ["2026-10-26", 100],
      ["2026-10-27", 200],
      ["2026-10-28", 300],
      ["2026-10-29", 400],
      ["2026-10-30", 500],
      ["2026-11-02", 600],
      ["2026-11-03", 99_999],
    ]);
    const payload = buildHistoryPayload({
      ...empty,
      keys: ["stocks:GGAL"],
      fromISO: "2026-10-26",
      axis: sessions.map((date) => ({ date })),
      latestSessionISO: "2026-11-03",
      histories: {
        "stocks:GGAL": {
          currency: "ARS",
          closes: sessions.map((date) => ({ date, close: 100 })),
          payments: [],
          adjustments: [],
          turnoverArs,
        },
      },
    });
    expect(payload.normalTurnover?.["stocks:GGAL"]).toEqual({ medianArs: 350, sessions: 6, traded: 6 });
  });
});

describe("precios guardados", () => {
  const snapshot = (date: string, bonds: Record<string, number>): DailyMarketSnapshot => ({
    date, capturedAt: "", mep: 1500, ccl: 1550, embiBps: null, caucion1dTna: null, ggalPctChange: null, familyVolumesArsM: {},
    bonds: Object.fromEntries(Object.entries(bonds).map(([t, price]) => [t, { price, yieldPct: null, spreadVsCurveBps: null, volumeArsM: null }])),
  });
  const stored = [snapshot("2026-12-21", { BPOA7: 101.5, S29E7: 109 }), snapshot("2026-12-22", { BPOA7: 101.6 })];

  it("un BOPREAL se guarda en dólares: sirve para la especie D y no para la de pesos ni la C", () => {
    expect(storedBondCloses(stored, bondOfSpecies("BPA7D")!)).toEqual([{ date: "2026-12-21", close: 101.5 }, { date: "2026-12-22", close: 101.6 }]);
    expect(storedBondCloses(stored, bondOfSpecies("BPOA7")!)).toEqual([]);
    expect(storedBondCloses(stored, bondOfSpecies("BPA7C")!)).toEqual([]);
    expect(storedBondCloses(stored, bondOfSpecies("S29E7")!)).toEqual([{ date: "2026-12-21", close: 109 }]);
  });
});

describe("carga con las fuentes simuladas", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const history = (rows: Array<[string, number]>) => rows.map(([date, c]) => ({ date, c, o: c, v: 10 }));

  it("un papel que Data912 no tiene no se reintenta, y un ticker raro no se pide", async () => {
    const fetchMock = vi.fn(async () => json({ Error: "no" }));
    vi.stubGlobal("fetch", fetchMock);
    const out = await fetchData912Histories([{ kind: "cedears", ticker: "PLTR" }, { kind: "bonds", ticker: "../x" }]);
    expect(out).toEqual([{ points: [], failed: false }, { points: [], failed: false }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("lee las ONs de la base, y con el BCRA caído sigue y avisa que faltó algo", async () => {
    vi.stubEnv("KV_REST_API_URL", "https://kv.test");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith("https://kv.test")) {
        const [command] = JSON.parse(String(init?.body)) as string[];
        if (command === "HKEYS") return json({ result: ["2026-12-18", "2026-12-21"] });
        return json({ result: [
          JSON.stringify({ species: { YMCXD: { price: 104, last: 103 }, OTRA: { last: 1 } } }),
          JSON.stringify({ species: { YMCXD: { last: 105 } } }),
        ] });
      }
      if (url.includes("bcra.gob.ar")) throw new Error("caído");
      if (url.endsWith("/AL30")) return json(history([["2026-12-18", 90_000], ["2026-12-21", 91_000]]));
      if (url.endsWith("/AL30D")) return json(history([["2026-12-18", 60], ["2026-12-21", 60]]));
      return json({ Error: "no" });
    }));
    const bundle = await loadHistoryBundle(["bonds:YMCXD", "bonds:YMCXO"]);
    expect(bundle.histories["bonds:YMCXD"]?.closes).toEqual([{ date: "2026-12-18", close: 104 }, { date: "2026-12-21", close: 105 }]);
    expect(bundle.histories["bonds:YMCXO"]).toBeUndefined();
    expect(bundle.fx.map((p) => p.mep)).toEqual([1500, 1516.6667]);
    expect(bundle.cer).toEqual([]);
    expect(bundle.isPartial).toBe(true);
  });
});

describe("parseFeedKey", () => {
  it("acepta papeles reales y rechaza lo que no puede ir en una dirección", () => {
    expect(parseFeedKey("cedears:ba.c")?.key).toBe("cedears:BA.C");
    for (const bad of ["AL30", "crypto:BTC", "bonds:", "bonds:../../x", "bonds:AL 30", "bonds:AL30?x=1"]) expect(parseFeedKey(bad)).toBeNull();
  });
});
