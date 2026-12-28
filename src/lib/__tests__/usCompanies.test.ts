import { describe, expect, it } from "vitest";
import { US_COMPANIES } from "@/data/equity/us_companies";
import { US_CAPEX, US_CONCEPTS } from "@/data/equity/us_concepts";
import data from "@/data/equity/us_financials.json";
import { daysBetween } from "@/engine/calendar/dates";
import readingsData from "@/data/equity/us_readings.json";
import { readingAt, type UsFinancialsFile, type UsReadingsFile } from "@/engine/equity/usFundamentals";
import { newYorkSymbol, sharesFactor, splitFactor } from "@/lib/equity/cedears";
import { hasCompanyData, isCovered, usCompanyOf } from "@/lib/equity/companies";
import { COMPANY_PAPERS, companyDataOf } from "@/lib/equity/companyData";

const FILE = data as unknown as UsFinancialsFile;
const each = US_COMPANIES.map((company) => ({ company, points: FILE.companies[company.symbol] }));
const last = (symbol: string) => FILE.companies[symbol].at(-1)!;

describe("empresas de EE.UU. con CEDEAR", () => {
  it("cada CEDEAR lleva a su empresa, y no queda ninguna regla ni balance de más", () => {
    for (const { cedear, symbol } of US_COMPANIES) expect([cedear, newYorkSymbol(cedear)]).toEqual([cedear, symbol]);
    const symbols = US_COMPANIES.map((c) => c.symbol);
    expect(new Set(symbols).size).toBe(symbols.length);
    expect(Object.keys(FILE.companies).sort()).toEqual([...symbols].sort());
    expect(Object.keys(US_CONCEPTS).filter((s) => !symbols.includes(s))).toEqual([]);
  });

  it("la ficha las toma, y las que no están siguen sin balances", () => {
    const papers = new Set(COMPANY_PAPERS.filter((p) => p.list === "cedears").map((p) => p.symbol));
    for (const { cedear } of US_COMPANIES) {
      expect([cedear, papers.has(cedear), hasCompanyData("cedears", cedear), isCovered("cedears", cedear)]).toEqual([cedear, true, true, true]);
      expect(companyDataOf({ list: "cedears", symbol: cedear }).us?.latest?.closeISO).toBe(last(usCompanyOf("cedears", cedear)!.symbol).closeISO);
    }
    expect(isCovered("cedears", "SPY")).toBe(false);
    expect(usCompanyOf("stocks", "AMD")).toBeNull();
    expect(companyDataOf({ list: "stocks", symbol: "GGAL" }).us).toBeNull();
  });
});

describe("sus balances", () => {
  it("traen un cierre por trimestre, sin saltos, con el enlace a la SEC", () => {
    // Cotizan, se separaron de otra o presentan 10-Q hace menos de tres años: están todos los cierres que hay.
    const RECENT: Record<string, number> = { ALAB: 11, CLS: 8, CRWV: 7, GEV: 11, HUT: 11, IREN: 6, KEEL: 4, LAC: 8, SATL: 8, SHOP: 8, SNDK: 8, TLN: 10 };
    // El cierre anterior a este no viene en los datos de la SEC, aunque la empresa lo presentó.
    const MISSING: Record<string, string> = { CAH: "2026-06-30", SPGI: "2025-03-31" };
    for (const { company, points } of each) {
      expect([company.symbol, points.length >= (RECENT[company.symbol] ?? 12)]).toEqual([company.symbol, true]);
      for (const p of points) {
        expect(p.url).toMatch(/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/\d{18}\//);
        expect(p.filedISO > p.closeISO).toBe(true);
      }
      points.slice(1).forEach((p, i) => {
        const days = daysBetween(points[i].closeISO, p.closeISO);
        const most = MISSING[company.symbol] === p.closeISO ? 200 : 125;
        expect([company.symbol, p.closeISO, days > 75 && days < most]).toEqual([company.symbol, p.closeISO, true]);
      });
      // Un 10-Q vence a los 40 días del cierre: más de cinco meses es una actualización que no se hizo.
      expect([company.symbol, daysBetween(points.at(-1)!.closeISO, FILE._metadata.updatedISO) < 150]).toEqual([company.symbol, true]);
    }
  });

  it("en el último, lo único que falta es lo que la empresa no publica", () => {
    const FINANCIAL = ["cash", "debt", "interestExpense", "operatingIncome", "costOfRevenue", "grossProfit", "interestCost", "currentAssets", "currentLiabilities", "debtLong"];
    // Renglones que solo van a los estados. Si aparece uno nuevo, la empresa cambió de etiqueta: mirarlo en us_concepts.ts.
    const NOT_IN_STATEMENTS: Record<string, string[]> = {
      AAL: ["costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases"],
      AAP: ["shareRepurchases"],
      AAPL: ["interestCost"],
      ABNB: ["depreciation", "interestCost", "dividendsPaid"],
      ADBE: ["dividendsPaid"],
      AI: ["interestCost", "dividendsPaid", "shareRepurchases"],
      ALAB: ["interestCost", "dividendsPaid", "shareRepurchases"],
      AMD: ["dividendsPaid"],
      AMGN: ["shareRepurchases"],
      AMZN: ["dividendsPaid", "shareRepurchases"],
      ANET: ["interestCost", "dividendsPaid"],
      ANF: ["costOfRevenue", "grossProfit", "interestCost", "dividendsPaid"],
      ASTS: ["costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases"],
      BA: ["shareRepurchases"],
      BB: ["dividendsPaid"],
      BG: ["shareRepurchases"],
      BIIB: ["dividendsPaid", "shareRepurchases"],
      BKNG: ["costOfRevenue", "grossProfit"],
      BKR: ["costOfRevenue", "grossProfit"],
      BMNR: ["depreciation", "interestCost"],
      BMY: ["shareRepurchases"],
      "BRK.B": ["dividendsPaid", "shareRepurchases"],
      BX: ["costOfRevenue", "grossProfit", "shareRepurchases", "debt", "currentAssets", "currentLiabilities", "debtLong"],
      CAR: ["depreciation", "costOfRevenue", "grossProfit", "dividendsPaid"],
      CAT: ["interestCost", "debt", "debtLong"],
      CCL: ["costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases"],
      CDE: ["costOfRevenue", "grossProfit", "interestCost", "dividendsPaid", "shareRepurchases", "debt", "debtLong"],
      CEG: ["costOfRevenue", "grossProfit"],
      CLS: ["dividendsPaid"],
      COIN: ["costOfRevenue", "grossProfit", "dividendsPaid"],
      COP: ["costOfRevenue", "grossProfit"],
      CRWD: ["depreciation", "dividendsPaid", "shareRepurchases"],
      CRWV: ["costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases", "debtLong"],
      CSCO: ["depreciation"],
      CVS: ["costOfRevenue", "grossProfit", "shareRepurchases"],
      CVX: ["debtLong"],
      DAL: ["costOfRevenue", "grossProfit", "shareRepurchases"],
      DD: ["depreciation", "shareRepurchases"],
      DE: ["costOfRevenue", "grossProfit", "debt", "currentAssets", "currentLiabilities", "debtLong"],
      DECK: ["dividendsPaid"],
      DIS: ["costOfRevenue", "grossProfit", "interestCost"],
      DOCU: ["dividendsPaid"],
      DOW: ["shareRepurchases"],
      EFX: ["costOfRevenue", "grossProfit"],
      ETSY: ["dividendsPaid"],
      F: ["costOfRevenue", "grossProfit", "debt", "debtLong"],
      FISV: ["depreciation", "costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases"],
      FSLR: ["dividendsPaid", "shareRepurchases"],
      GE: ["costOfRevenue", "grossProfit", "interestCost"],
      GEV: ["interestCost"],
      GLW: ["shareRepurchases"],
      GM: ["costOfRevenue", "grossProfit", "interestCost", "debt", "debtLong"],
      GRMN: ["interestCost", "shareRepurchases"],
      GT: ["dividendsPaid", "shareRepurchases"],
      HAL: ["costOfRevenue", "grossProfit"],
      HD: ["shareRepurchases"],
      HIMS: ["interestCost", "dividendsPaid"],
      HOG: ["costOfRevenue", "grossProfit"],
      HON: ["depreciation", "interestCost"],
      HOOD: ["costOfRevenue", "grossProfit", "dividendsPaid", "debt", "debtLong"],
      HUT: ["dividendsPaid", "shareRepurchases", "debtLong"],
      HWM: ["costOfRevenue", "grossProfit", "interestCost"],
      IBKR: ["costOfRevenue", "grossProfit", "interestCost", "shareRepurchases", "debt", "currentAssets", "currentLiabilities", "debtLong"],
      IBM: ["shareRepurchases"],
      INTC: ["dividendsPaid", "shareRepurchases"],
      IREN: ["costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases"],
      ISRG: ["depreciation", "interestCost", "dividendsPaid"],
      KEEL: ["financingCashFlow", "dividendsPaid", "shareRepurchases"],
      LAC: ["depreciation", "pretaxIncome", "costOfRevenue", "grossProfit", "incomeTax", "interestCost", "dividendsPaid", "shareRepurchases", "debt", "debtLong"],
      LIN: ["costOfRevenue", "grossProfit"],
      LLY: ["interestCost"],
      LVS: ["costOfRevenue", "grossProfit"],
      MA: ["costOfRevenue", "grossProfit"],
      MCD: ["costOfRevenue", "grossProfit"],
      MELI: ["interestCost", "dividendsPaid"],
      MO: ["costOfRevenue", "grossProfit"],
      MOS: ["interestCost", "shareRepurchases"],
      MP: ["costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases"],
      MRNA: ["interestCost", "dividendsPaid", "shareRepurchases"],
      MRSH: ["costOfRevenue", "grossProfit"],
      MS: ["shareRepurchases"],
      MSTR: ["interestCost", "dividendsPaid", "shareRepurchases"],
      MUX: ["interestCost", "dividendsPaid", "shareRepurchases"],
      NEE: ["costOfRevenue", "grossProfit", "interestCost", "shareRepurchases"],
      NEM: ["costOfRevenue", "grossProfit"],
      NFLX: ["dividendsPaid"],
      NKE: ["interestCost"],
      NOW: ["interestCost", "dividendsPaid"],
      NTRA: ["costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases", "debtLong"],
      O: ["costOfRevenue", "grossProfit", "shareRepurchases", "currentAssets", "currentLiabilities", "debtLong"],
      OKLO: ["costOfRevenue", "grossProfit", "interestCost", "dividendsPaid", "shareRepurchases"],
      ONDS: ["dividendsPaid", "shareRepurchases", "debtLong"],
      ORCL: ["costOfRevenue", "grossProfit", "shareRepurchases"],
      ORLY: ["dividendsPaid"],
      OXY: ["costOfRevenue", "grossProfit"],
      PANW: ["interestCost", "dividendsPaid", "shareRepurchases"],
      PATH: ["interestCost", "dividendsPaid"],
      PBI: ["costOfRevenue", "grossProfit", "shareRepurchases"],
      PCAR: ["costOfRevenue", "grossProfit", "interestCost", "debt", "currentAssets", "currentLiabilities", "debtLong"],
      PFE: ["shareRepurchases"],
      PINS: ["interestCost", "dividendsPaid"],
      PLD: ["costOfRevenue", "grossProfit", "shareRepurchases", "currentAssets", "currentLiabilities", "debtLong"],
      PLTR: ["interestCost", "dividendsPaid", "shareRepurchases"],
      PM: ["interestCost", "shareRepurchases"],
      PSX: ["costOfRevenue", "grossProfit"],
      PYPL: ["costOfRevenue", "grossProfit"],
      RBLX: ["dividendsPaid", "shareRepurchases"],
      RGTI: ["incomeTax", "interestCost", "dividendsPaid", "shareRepurchases"],
      RIOT: ["costOfRevenue", "grossProfit", "interestCost", "dividendsPaid"],
      RKLB: ["dividendsPaid", "shareRepurchases", "debtLong"],
      ROST: ["interestCost"],
      RTX: ["costOfRevenue", "grossProfit"],
      SATL: ["costOfRevenue", "grossProfit", "interestCost", "dividendsPaid", "shareRepurchases"],
      SBUX: ["costOfRevenue", "grossProfit"],
      SCCO: ["costOfRevenue", "grossProfit", "shareRepurchases"],
      SCHW: ["depreciation"],
      SHOP: ["interestCost", "dividendsPaid", "shareRepurchases"],
      SHW: ["shareRepurchases"],
      SLB: ["costOfRevenue", "grossProfit", "shareRepurchases", "debt", "debtLong"],
      SNA: ["costOfRevenue", "grossProfit"],
      SNAP: ["dividendsPaid"],
      SNDK: ["dividendsPaid"],
      SNOW: ["dividendsPaid"],
      SPCE: ["dividendsPaid", "shareRepurchases"],
      SPGI: ["operatingCashFlow", "investingCashFlow", "financingCashFlow"],
      T: ["costOfRevenue", "grossProfit"],
      TEAM: ["dividendsPaid"],
      TJX: ["interestCost"],
      TLN: ["costOfRevenue", "grossProfit", "interestCost", "dividendsPaid"],
      TMO: ["costOfRevenue", "grossProfit"],
      TMUS: ["costOfRevenue", "grossProfit", "debt", "debtLong"],
      TRIP: ["dividendsPaid"],
      TSLA: ["dividendsPaid", "shareRepurchases", "debtLong"],
      TWLO: ["interestCost", "dividendsPaid"],
      TXN: ["interestCost"],
      UAL: ["costOfRevenue", "grossProfit", "dividendsPaid"],
      UBER: ["costOfRevenue", "grossProfit", "dividendsPaid"],
      UNH: ["costOfRevenue", "grossProfit"],
      UNP: ["costOfRevenue", "grossProfit"],
      UPST: ["costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases", "currentAssets", "currentLiabilities", "debtLong"],
      URBN: ["interestCost", "dividendsPaid"],
      V: ["costOfRevenue", "grossProfit"],
      VRTX: ["dividendsPaid"],
      VST: ["costOfRevenue", "grossProfit"],
      VZ: ["costOfRevenue", "grossProfit", "shareRepurchases"],
      WELL: ["costOfRevenue", "grossProfit", "shareRepurchases", "currentAssets", "currentLiabilities", "debtLong"],
      XOM: ["costOfRevenue", "grossProfit"],
      XRX: ["costOfRevenue", "grossProfit", "shareRepurchases"],
      XYZ: ["interestCost", "dividendsPaid", "debtLong"],
      YELP: ["costOfRevenue", "grossProfit", "interestCost", "dividendsPaid"],
      ZM: ["interestCost", "dividendsPaid"],
    };
    // La inversión de estas viene repartida en renglones propios (compra de aviones, de inmuebles, de autos para alquilar) o no se publica: no tienen flujo libre en la ficha, y se aclara por qué.
    const NO_CAPEX = ["ABNB", "AIG", "BAC", "BMNR", "CAR", "COIN", "IBKR", "JPM", "MS", "O", "PLD", "TRV", "USB", "WELL", "WFC"];
    // Pagan en acciones, pero el monto está solo en una nota del balance anual, o en ningún lado.
    const NO_STOCK_COMPENSATION = ["AAL", "AIG", "BNY", "BRK.B", "CEG", "COP", "CVX", "DAL", "DOW", "GE", "GEV", "GM", "HAL", "HWM", "MELI", "MO", "MUX", "NEE", "NEM", "OXY", "PM", "PSX", "SCCO", "T", "UAL", "USB", "VZ", "WFC", "WMT", "XOM"];
    for (const { company, points } of each) {
      const gaps = Object.entries(points.at(-1)!).flatMap(([key, value]) => (value === null ? [key] : []));
      const isFinancial = company.model === "banco" || company.model === "aseguradora";
      const allowed = [...(isFinancial ? FINANCIAL : ["interestExpense", ...(company.note?.match(/no publica resultado operativo/i) ? ["operatingIncome"] : [])]), ...(NOT_IN_STATEMENTS[company.symbol] ?? []), ...(NO_CAPEX.includes(company.symbol) ? ["capex"] : []), ...(NO_STOCK_COMPENSATION.includes(company.symbol) ? ["stockCompensation"] : [])];
      expect([company.symbol, gaps.filter((g) => !allowed.includes(g))]).toEqual([company.symbol, []]);
    }
  });

  it("son coherentes: el activo cubre al patrimonio y la caja, y nada tiene la escala corrida", () => {
    for (const { company, points } of each) {
      for (const p of points) {
        const at = `${company.symbol} ${p.closeISO}`;
        expect([at, p.assets! > p.equity! + (p.minorityInterest ?? 0)]).toEqual([at, true]);
        expect([at, (p.cash ?? 0) + p.shortInvestments! < p.assets!]).toEqual([at, true]);
        // En General Electric, la resta de dos resultados redondeados da un millón de menos. Strategy paga más por sus preferidas de lo que vende: vive de emitir acciones para comprar bitcoins.
        // General Motors recompró en 2024 las preferidas de Cruise por menos de lo que valían en el balance: la diferencia suma a lo de la acción.
        expect([at, p.preferredDividends === null || (p.preferredDividends >= -1 || company.symbol === "GM") && (p.preferredDividends === 0 || p.revenue === null || p.preferredDividends! < p.revenue || company.symbol === "MSTR")]).toEqual([at, true]);
        // BitMine tenía cuatro millones de acciones antes de emitir para comprar criptomonedas, a mediados de 2025.
        const fewest = company.symbol === "BMNR" && p.closeISO < "2025-08-31" ? 1 : 10;
        expect([at, p.shares === null || (p.shares > fewest && p.shares < 30_000)]).toEqual([at, true]);
      }
    }
  });

  it("ventas en cero, solo las que todavía no vendían", () => {
    const zero = each.filter(({ points }) => points.some((p) => p.revenue === 0)).map(({ company }) => company.symbol);
    expect(zero.sort()).toEqual(["ASTS", "LAC", "OKLO"]);
  });

  it("los números son los que publicó cada empresa", () => {
    // De sus informes anuales. El operativo de Disney es ventas menos costos: 17.551 es la suma de sus segmentos.
    expect(FILE.companies.DIS.find((p) => p.closeISO === "2025-09-27")).toMatchObject({ revenue: 94425, operatingIncome: 13832 });
    expect(FILE.companies.AAPL.find((p) => p.closeISO === "2025-09-27")).toMatchObject({ revenue: 416161, netIncome: 112010, operatingIncome: 133050, assets: 359241, equity: 73733 });
    expect(FILE.companies.MSFT.find((p) => p.closeISO === "2025-06-30")).toMatchObject({ revenue: 281724, netIncome: 101832, operatingIncome: 128528 });
    expect(FILE.companies.KO.find((p) => p.closeISO === "2024-12-31")).toMatchObject({ revenue: 47061, netIncome: 10631 });
    expect(FILE.companies.V.find((p) => p.closeISO === "2025-09-30")).toMatchObject({ revenue: 40000, netIncome: 20058, equity: 37909 });
    expect(FILE.companies.CAT.find((p) => p.closeISO === "2024-12-31")).toMatchObject({ revenue: 64809, netIncome: 10792 });
    expect(FILE.companies["BRK.B"].find((p) => p.closeISO === "2024-12-31")).toMatchObject({ netIncome: 88995, equity: 649368 });
    // En la convocatoria a la asamblea dice 1.300, redondeado.
    expect(FILE.companies.COIN.find((p) => p.closeISO === "2025-12-31")).toMatchObject({ netIncome: 1260.3 });
    // El patrimonio del balance: el estado de cambios suma después un ajuste contable por los bitcoins.
    expect(FILE.companies.MSTR.find((p) => p.closeISO === "2024-12-31")).toMatchObject({ equity: 18230, assets: 25843.7 });
    expect(FILE.companies.IBKR.find((p) => p.closeISO === "2025-12-31")).toMatchObject({ revenue: 6205 });
    // Sus cuatro trimestres sin Qnity: 1.693 + 1.681 + 1.819 + 1.868.
    expect(FILE.companies.DD.find((p) => p.closeISO === "2026-09-30")).toMatchObject({ revenue: 7061 });
    expect(FILE.companies.AXP.find((p) => p.closeISO === "2024-12-31")).toMatchObject({ revenue: 65949, netIncome: 10129 });
    expect(FILE.companies.COST.find((p) => p.closeISO === "2024-09-01")).toMatchObject({ revenue: 254453, netIncome: 7367 });
    expect(FILE.companies.HD.find((p) => p.closeISO === "2025-02-02")).toMatchObject({ revenue: 159514, netIncome: 14806 });
    expect(FILE.companies.MRK.find((p) => p.closeISO === "2024-12-31")).toMatchObject({ revenue: 64168, netIncome: 17117 });
    expect(FILE.companies.UNH.find((p) => p.closeISO === "2024-12-31")).toMatchObject({ revenue: 400278, netIncome: 14405 });
    expect(FILE.companies.WFC.find((p) => p.closeISO === "2024-12-31")).toMatchObject({ revenue: 82296, netIncome: 19722 });
  });
});

describe("lo que se lee a mano de cada presentación", () => {
  const { readings } = readingsData as UsReadingsFile;

  it("es de una empresa cargada, con período, enlace y un dato", () => {
    const symbols = new Set(US_COMPANIES.map((c) => c.symbol));
    for (const r of readings) {
      const at = `${r.symbol} ${r.fromISO}`;
      expect([at, symbols.has(r.symbol), r.fromISO <= r.toISO, r.url.startsWith("https://"), (r.shares ?? r.preferredEquity ?? r.capex ?? 0) > 0]).toEqual([at, true, true, true, true]);
      if (r.sharesAsOfISO) expect([at, r.sharesAsOfISO > r.toISO]).toEqual([at, true]);
    }
  });

  it("no hay dos lecturas del mismo dato para un cierre", () => {
    readings.forEach((a, i) =>
      readings.slice(i + 1).forEach((b) => {
        const isSame = a.symbol === b.symbol && (["shares", "preferredEquity", "capex"] as const).some((k) => a[k] !== undefined && b[k] !== undefined);
        expect([a.symbol, a.fromISO, b.fromISO, isSame && a.fromISO <= b.toISO && b.fromISO <= a.toISO]).toEqual([a.symbol, a.fromISO, b.fromISO, false]);
      })
    );
  });

  it("cada regla propia de inversión es de una empresa cargada", () => {
    expect(Object.keys(US_CAPEX).filter((s) => !US_COMPANIES.some((c) => c.symbol === s))).toEqual([]);
  });

  it("un cierre nuevo queda sin el dato hasta que se lea", () => {
    expect(readingAt(readings, "V", "2026-09-30")).toEqual({ shares: 1867, sharesAsOfISO: undefined, preferredEquity: undefined, capex: undefined });
    expect(readingAt(readings, "V", "2026-12-31").shares).toBeUndefined();
    expect(last("BAC").preferredEquity).toBe(24996);
    // 480.476 clase A por 1.500, más 1.403.805.594 clase B.
    expect(last("BRK.B")).toMatchObject({ shares: 2124.52, sharesAsOfISO: "2026-10-28", sharesBasis: "tapa" });
  });
});

describe("splits entre el balance y hoy", () => {
  it("los splits al revés achican la cantidad", () => {
    expect(sharesFactor("SPCE", "2024-05-01", "2024-06-24")).toBeCloseTo(1 / 20);
    expect(sharesFactor("KLAC", "2026-04-30", "2026-06-12")).toBeCloseTo(10);
  });

  it("multiplica las acciones por el split de la empresa", () => {
    expect(sharesFactor("NFLX", "2025-10-15", "2025-11-14")).toBe(1);
    expect(sharesFactor("NFLX", "2025-10-15", "2025-11-17")).toBeCloseTo(10);
    expect(sharesFactor("NFLX", "2025-12-31", "2026-12-28")).toBe(1);
  });

  it("también cuando el programa lo compensó en el ratio, y un cambio de ratio solo no cuenta", () => {
    const term = (from: string | null, cedears: number, offsetsSplit?: boolean) => ({ from, cedears, shares: 1, offsetsSplit, checkedISO: "2024-01-01", source: { name: "", url: "", asOf: "" } });
    expect(splitFactor([], [term(null, 20), term("2026-06-10", 2, true)], "2026-05-01", "2026-12-28")).toBe(10);
    expect(splitFactor([], [term(null, 20), term("2026-06-10", 60)], "2026-05-01", "2026-12-28")).toBe(1);
  });
});
