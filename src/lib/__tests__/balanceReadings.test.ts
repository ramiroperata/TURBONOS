import { describe, expect, it } from "vitest";
import credit from "@/data/credit/issuer_financials.json";
import equity from "@/data/equity/equity_financials.json";
import { COMPANIES } from "@/data/credit/issuers";
import type { EquityFiling } from "@/engine/equity/fundamentals";
import type { IssuerFiling } from "@/engine/issuerCredit";
import { BALANCE_READINGS, applyCorrections, historyFilings, manualFilings, type BalanceCorrection } from "@/lib/balanceReadings";
import type { DraftFiling } from "@/lib/cnvFilings";
import { STOCK_LISTINGS } from "@/lib/equity/catalog";
import { fundamentalsOf } from "@/lib/equity/fundamentals";

const saved = { ...credit.issuers, ...equity.filings } as unknown as Record<string, IssuerFiling[]>;
const savedEquity = equity.equity as unknown as Record<string, EquityFiling[]>;

const correction = (over: Partial<BalanceCorrection>): BalanceCorrection => ({
  issuer: "Emisor", field: "debtShort", everyClose: true, reason: "", values: { "2026-06-30": { reported: 120, value: 100, page: 5 } }, ...over,
});
const draft = (closeISO: string, debtShort: number) => ({ closeISO, debtShort }) as DraftFiling;

describe("aplicar una lectura", () => {
  it("reemplaza lo que trae la planilla y lo deja anotado", () => {
    const { drafts, stale } = applyCorrections("Emisor", [draft("2026-06-30", 120)], [], { corrections: [correction({})] });
    expect(drafts[0]).toMatchObject({ debtShort: 100, issues: ["leido-del-balance"] });
    expect(stale).toEqual([]);
  });

  it("si la empresa rectificó la planilla, no la pisa y avisa", () => {
    const { drafts, stale } = applyCorrections("Emisor", [draft("2026-06-30", 101)], [], { corrections: [correction({})] });
    expect(drafts[0].debtShort).toBe(101);
    expect(stale).toHaveLength(1);
  });

  it("avisa qué falta leer en un balance más nuevo, salvo que haya sido un error de una sola vez", () => {
    const rows = [draft("2026-06-30", 120), draft("2026-09-30", 130)];
    expect(applyCorrections("Emisor", rows, [], { corrections: [correction({})] }).missing).toEqual(["2026-09-30 debtShort"]);
    expect(applyCorrections("Emisor", rows, [], { corrections: [correction({ everyClose: false })] }).missing).toEqual([]);
  });

  it("no toca a otra empresa", () => {
    expect(applyCorrections("Otro", [draft("2026-06-30", 120)], [], { corrections: [correction({})] }).drafts[0].debtShort).toBe(120);
  });
});

describe("lecturas guardadas", () => {
  it.each(BALANCE_READINGS.corrections.map((c) => [`${c.issuer}, ${c.field}`, c] as const))("%s: es lo que usa la app", (_, c) => {
    expect(COMPANIES.map((i) => i.name)).toContain(c.issuer);
    const rows = [...(saved[c.issuer] ?? []), ...(savedEquity[c.issuer] ?? [])] as unknown as Array<Record<string, unknown>>;
    for (const [closeISO, { value, page }] of Object.entries(c.values)) {
      expect(page).toBeGreaterThan(0);
      expect(rows.find((r) => r.closeISO === closeISO && c.field in r)?.[c.field], closeISO).toBe(value);
    }
  });

  it("ningún rubro que haya que leer en cada balance quedó sin leer en el último", () => {
    for (const { issuer, field, everyClose, values } of BALANCE_READINGS.corrections) {
      if (everyClose) expect(Object.keys(values).sort().at(-1), `${issuer}, ${field}`).toBe(saved[issuer].at(-1)!.closeISO);
    }
  });

  it("la ficha dice de dónde sale el EBITDA de las que hay que leerlo", () => {
    const read = BALANCE_READINGS.corrections.filter((c) => c.field === "ebitda" && c.everyClose).map((c) => c.issuer);
    expect(COMPANIES.filter((c) => c.isEbitdaRead).map((c) => c.name).sort()).toEqual(read.sort());
  });

  it("los balances que la CNV tiene solo en PDF están cargados y con su enlace", () => {
    for (const issuer of Object.keys(BALANCE_READINGS.filings)) {
      for (const { draft: filing } of manualFilings(issuer, () => ({ fxClose: 1, fxAverage: 1 }))) {
        const row = saved[issuer].find((f) => f.closeISO === filing.closeISO)!;
        expect(row).toMatchObject({ assets: filing.assets, equity: filing.equity, issues: ["sin-planilla"] });
        expect(row.url).toMatch(/^https:\/\/aif2\.cnv\.gov\.ar\//);
      }
    }
  });
});

/** Leído de los 23 balances en PDF. Acciones en circulación en millones; el resto, en millones de pesos. */
const SEPTEMBER_2026: Record<string, [sharesM: number, equity: number, minority: number, ownersYtd: number]> = {
  ALUA: [2800, 2655514.2, 87580.8, 136869.7],
  BBAR: [612.71, 4557015.9, 151398.5, 276879.2],
  BMA: [639.413, 6735757.9, 3781.1, 454595.9],
  BYMA: [7616.108, 728503.8, 101.4, 108873.1],
  CEPU: [1498.245, 3097019.2, 109899.1, 448963.3],
  COME: [7000, 703544.9, 20640.8, 37376.9],
  CRES: [707, 3305311, 1780775, 2655],
  ECOG: [250.18, 582765.2, 21143.6, 114093],
  EDN: [875.682, 2957755, 0, 209467],
  GGAL: [1606.254, 9832161.1, 431.2, 577460.6],
  IRSA: [837, 2548775, 145506, -10566],
  LOMA: [583.48, 1386044.9, -2915.9, 69442.4],
  METR: [569, 1530764, 2593, 134482],
  MIRG: [178.968, 539530, 9879, 45611],
  PAMP: [1340, 6266602, 19675, 731349],
  SUPV: [437.731, 1251435.8, 929.1, 1143],
  TECO2: [2154, 9385875, 112197, 837345],
  TGNO4: [439.374, 1331570.2, 0, 146980.2],
  TGSU2: [752.761, 4309636.1, 2.9, 432045.1],
  TRAN: [444.674, 1041936, 0, 230943.4],
  TXAR: [4517, 7524420, 2, 511671],
  VALO: [1146.254, 502092.1, 1386, 63481.9],
  YPFD: [3921, 21197884, 412900, 4069032],
};

/** Las no financieras: caja, inversiones corrientes, deuda financiera corriente y no corriente, en millones de pesos. */
const SEPTEMBER_2026_DEBT: Record<string, [cash: number, investments: number | null, debtShort: number, debtLong: number]> = {
  ALUA: [175558.2, 276417.8, 292396.1, 313761.3],
  CEPU: [241192.4, 271238.1, 172038.4, 861813.8],
  COME: [7222.5, 69730.8, 53671, 19056.4],
  CRES: [290223, 447752, 547958, 1442196],
  ECOG: [71469.7, 71455, 0, 0],
  EDN: [1006452, 840244, 473811, 1971137],
  IRSA: [127378, 401811, 145527, 851172],
  LOMA: [71611.3, null, 201320.7, 90776.8],
  METR: [198432, 7137, 50896, 13083],
  MIRG: [51277, 21066, 554307, 118106],
  PAMP: [807435, 762777, 112730, 4083939],
  TECO2: [368809, 842300, 1119348, 4532059],
  TGNO4: [77532.1, 210181.7, 0, 0],
  TGSU2: [392945.1, 1936070.7, 182126.9, 1837157.9],
  TRAN: [38648.9, 0, 0, 0],
  TXAR: [130946, 969013, 4, 0],
  YPFD: [3005538, 2521108, 2877975, 13784895],
};

describe("balances al 30/9/2026", () => {
  it("son todas las empresas con fundamentales", () => {
    expect(STOCK_LISTINGS.filter((s) => fundamentalsOf(s.ticker)?.latest).map((s) => s.ticker).sort()).toEqual(Object.keys(SEPTEMBER_2026).sort());
  });

  it.each(Object.entries(SEPTEMBER_2026))("%s coincide con el PDF", (ticker, [sharesM, total, minority, owners]) => {
    const listing = STOCK_LISTINGS.find((s) => s.ticker === ticker)!;
    const { name } = COMPANIES.find((c) => c.cuit === listing.cuit)!;
    const filing = saved[name].find((f) => f.closeISO === "2026-09-30")!;
    const extra = savedEquity[name].find((f) => f.closeISO === "2026-09-30")!;
    expect(extra.capital! / listing.nominalValue!).toBeCloseTo(sharesM, 3);
    expect([filing.equity, extra.minorityInterest, extra.netIncomeOwners]).toEqual([total, minority, owners]);
  });

  it.each(Object.entries(SEPTEMBER_2026_DEBT))("%s: la deuda y la caja son las del balance", (ticker, expected) => {
    const { cash, investments, debtShort, debtLong } = fundamentalsOf(ticker)!.latest!.filing;
    expect([cash, investments, debtShort, debtLong]).toEqual(expected);
  });
});

describe("balances viejos, para la historia de los múltiplos", () => {
  const filing = (closeISO: string) => ({ closeISO, filedISO: closeISO, ebitda: 50, equity: 1000 }) as IssuerFiling;
  const extra = (closeISO: string, over: Partial<EquityFiling> = {}) => ({ closeISO, capital: 100, netIncome: 40, netIncomeOwners: null, minorityInterest: null, eps: 0.4, ...over }) as EquityFiling;
  const always = { corrections: [correction({ field: "ebitda", values: { "2023-12-31": { reported: 50, value: 70, page: 1 } } })] };

  it("un rubro que siempre se corrige no se usa sin leer el balance", () => {
    expect(historyFilings({ name: "Emisor" }, [filing("2021-12-31")], [extra("2021-12-31")], always).filings[0].ebitda).toBeNull();
    expect(historyFilings({ name: "Otro" }, [filing("2021-12-31")], [extra("2021-12-31")], always).filings[0].ebitda).toBe(50);
  });

  it("el resultado de los accionistas se deduce solo si no hay otros socios que pesen", () => {
    const owners = (over: Partial<EquityFiling>) => historyFilings({ name: "Emisor" }, [filing("2021-12-31")], [extra("2021-12-31", over)], always).extras[0].netIncomeOwners;
    expect(owners({})).toBe(40);
    expect(owners({ eps: 0.3 })).toBeNull();
    expect(owners({ eps: 0.3, minorityInterest: 10 })).toBe(40);
    expect(owners({ eps: 0.3, minorityInterest: 300 })).toBeNull();
  });

  it("un capital que salta y vuelve es un error de carga", () => {
    const closes = ["2021-03-31", "2021-06-30", "2021-09-30"];
    const { extras } = historyFilings({ name: "Emisor" }, closes.map(filing), closes.map((c, i) => extra(c, { capital: i === 1 ? 900 : 100 })), always);
    expect(extras.map((e) => e.capital)).toEqual([100, 100, 100]);
  });

  it("nada antes de que la empresa ajustara por inflación", () => {
    expect(historyFilings({ name: "Emisor", historyFrom: "2020-01-01" }, [filing("2019-12-31"), filing("2020-03-31")], [], always).filings.map((f) => f.closeISO)).toEqual(["2020-03-31"]);
  });
});
