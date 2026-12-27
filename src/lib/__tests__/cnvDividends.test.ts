import { describe, expect, it } from "vitest";
import dividendsData from "@/data/equity/dividends.json";
import readingsData from "@/data/equity/dividend_readings.json";
import {
  applyReadings,
  buildDividend,
  dateOf,
  dropRepeated,
  exDateFromRecord,
  parseDividendForm,
  parseDividendText,
  readFormNumber,
  type DividendContext,
} from "@/lib/equity/cnvDividends";
import { STOCK_LISTINGS } from "@/lib/equity/catalog";
import { perShareFactor } from "@/lib/equity/splits";
import type { DividendNotice, DividendReading, DividendsFile } from "@/types/equityData";

const FILE = dividendsData as DividendsFile;
const READINGS = readingsData.readings as DividendReading[];
const REF = { id: "3544275", filedISO: "2026-07-14", url: "https://aif2.cnv.gov.ar/presentations/publicview/x" };
/** Como viene en la página de la CNV: el formulario va escapado adentro del HTML. */
const form = (fields: Record<string, string>) =>
  parseDividendForm(
    Object.entries({ FechaDeResolucion: "2026-07-13T03:00:00.000Z", TipoDeDividendo: "2", MonedaDelDividendo: "7", ...fields })
      .map(([id, value]) => `&lt;propiedad id=&quot;${id}&quot; claveinformativa=&quot;${id}&quot;&gt;${value}&lt;/propiedad&gt;`)
      .join("")
  );
const context: DividendContext = { nominalValue: 1, shares: null, market: [], priceBefore: () => 2000, fxAt: () => 1500 };
const build = (fields: Record<string, string>, text: string, extra: Partial<DividendContext> = {}) =>
  buildDividend(REF, form(fields), parseDividendText(text, REF.filedISO), { ...context, ...extra })!;
const RECORD = "Fecha de registro: 17 de julio de 2026. A partir del 23 de julio de 2026 se pondrá a disposición.";

describe("lectura del aviso", () => {
  it("el punto del formulario es decimal, salvo que haya más de uno", () => {
    expect([readFormNumber("17.569"), readFormNumber("100.000.000.000"), readFormNumber("2.250,5"), readFormNumber("")]).toEqual([17.569, 1e11, null, null]);
  });

  it("saca del texto el monto por acción, la fecha de registro y la de pago", () => {
    const text = parseDividendText(`Se pagarán $175,69 por acción. ${RECORD}`, REF.filedISO);
    expect(text.perShare).toEqual([{ value: 175.69, currency: "ARS" }]);
    expect(text.recordDate).toBe("2026-07-17");
    expect(text.paymentDates).toContain("2026-07-23");
  });

  it("la fecha ex es la de registro con liquidación a 24 hs, y el hábil anterior con 48 hs", () => {
    expect(exDateFromRecord("2026-09-07")).toBe("2026-09-07");
    expect(exDateFromRecord("2023-10-27")).toBe("2023-10-26");
  });
});

describe("F-02: cuarentena", () => {
  it("METR «17.569»: el porcentaje no coincide con el monto por acción", () => {
    const bad = build({ PorcentajeSobreElValorNonimal: "17.569", MontoDelDividendo: "100.000.000.000" }, `Se pagarán $175,69 por acción. ${RECORD}`);
    expect(bad).toMatchObject({ status: "quarantined", amountPerShare: null });
    expect(bad.issue).toMatch(/no coincide/);
    // Bien cargado, el mismo aviso pasa.
    expect(build({ PorcentajeSobreElValorNonimal: "17569" }, `Se pagarán $175,69 por acción. ${RECORD}`)).toMatchObject({ status: "verified", amountPerShare: 175.69, exDate: "2026-07-17" });
  });

  it("MIRG «5»: el total sobre las acciones no da el porcentaje", () => {
    expect(build({ PorcentajeSobreElValorNonimal: "5", MontoDelDividendo: "1000000000" }, RECORD, { shares: 180_000_000 }).status).toBe("quarantined");
  });

  it("un pago mayor a 25% del precio espera confirmación", () => {
    const big = build({ PorcentajeSobreElValorNonimal: "60000" }, `Se pagarán $600 por acción. ${RECORD}`);
    expect(big.status).toBe("quarantined");
    expect(big.issue).toMatch(/25% del precio/);
  });

  it("sin fecha de registro ni un pago igual en Yahoo, queda sin fecha ex", () => {
    const text = "Se pagarán $175,69 por acción a partir del 23 de julio de 2026.";
    expect(build({ PorcentajeSobreElValorNonimal: "17569" }, text)).toMatchObject({ status: "verified", exDate: null, exDateVerified: false });
    expect(build({ PorcentajeSobreElValorNonimal: "17569" }, text, { market: [{ exDate: "2026-07-17", perShare: 175.69 }] })).toMatchObject({ exDate: "2026-07-17", exDateSource: "market" });
  });
});

describe("avisos repetidos y lecturas a mano", () => {
  const one = build({ PorcentajeSobreElValorNonimal: "17569" }, `Se pagarán $175,69 por acción. ${RECORD}`);

  it("el mismo monto en la misma semana es un solo pago, y dos cuotas iguales son dos", () => {
    const again = { ...one, id: "3560507", filedDate: "2026-08-20", exDate: "2026-07-20", recordDate: "2026-07-20", paymentDate: null };
    expect(dropRepeated([one, again]).map((n) => n.id)).toEqual([one.id]);
    const nextMonth = { ...one, id: "3560508", filedDate: "2026-08-14", exDate: "2026-08-18", recordDate: "2026-08-18", paymentDate: "2026-08-21" };
    expect(dropRepeated([one, nextMonth])).toHaveLength(2);
  });

  it("un aviso con dos pagos se parte en dos", () => {
    const read = (id: string, amountPerShare: number): DividendReading => ({ ticker: "X", id, values: { amountPerShare, recordDate: "2026-07-17" }, reason: "dos pagos", source: { name: "Aviso", url: REF.url } });
    const parts = applyReadings("X", [{ ...one, status: "quarantined", amountPerShare: null, exDate: null, exDateVerified: false }], [read("3544275", 10), read("3544275-2", 5)]);
    expect(parts.map((n) => [n.id, n.amountPerShare, n.status, n.exDate])).toEqual([["3544275", 10, "verified", "2026-07-17"], ["3544275-2", 5, "verified", "2026-07-17"]]);
  });

  it("un dividendo de BYMA anterior a sus splits se achica con los dos, aunque el precio ya venga corregido", () => {
    expect(perShareFactor("stocks:BYMA", "2022-04-25", "2024-12-31", [])).toBeCloseTo(0.02, 10);
    expect(perShareFactor("stocks:BYMA", "2024-05-10", "2024-12-31", [])).toBe(1);
  });
});

describe("dividends.json", () => {
  const all = Object.entries(FILE.dividends).flatMap(([ticker, notices]) => notices.map((n) => ({ ticker, ...n })));

  it("cada pago es de una acción del catálogo, con enlace a la CNV y número único", () => {
    const tickers = new Set(STOCK_LISTINGS.map((s) => s.ticker));
    expect(all.filter((n) => !tickers.has(n.ticker)).map((n) => n.ticker)).toEqual([]);
    expect(all.filter((n) => !n.url.startsWith("https://aif2.cnv.gov.ar/presentations/publicview/"))).toEqual([]);
    expect(new Set(all.map((n) => `${n.ticker}-${n.id}`)).size).toBe(all.length);
  });

  it("lo verificado tiene monto; lo demás dice por qué no; y la fecha ex es una rueda, antes del pago", () => {
    const wrong = all.filter((n: DividendNotice & { ticker: string }) =>
      n.status === "verified" ? !(n.amountPerShare! > 0) || n.issue !== null : !n.issue
    );
    expect(wrong.map((n) => n.id)).toEqual([]);
    expect(all.filter((n) => n.exDateVerified !== (n.exDate !== null) || (n.exDate !== null && n.paymentDate !== null && n.exDate > n.paymentDate)).map((n) => n.id)).toEqual([]);
  });

  it("ningún pago está contado dos veces", () => {
    const twice = Object.entries(FILE.dividends).flatMap(([ticker, notices]) => {
      const paid = notices.filter((n) => n.status === "verified");
      return paid.flatMap((a, i) =>
        paid.slice(i + 1).filter((b) => a.currency === b.currency && Math.abs(a.amountPerShare! / b.amountPerShare! - 1) < 0.02 && Math.abs(Date.parse(dateOf(a)) - Date.parse(dateOf(b))) <= 7 * 86_400_000).map((b) => `${ticker} ${a.id} ${b.id}`)
      );
    });
    expect(twice).toEqual([]);
  });

  it("METR, MIRG y GGAL tienen el monto leído del aviso, y cada lectura está aplicada", () => {
    const of = (ticker: string, id: string) => FILE.dividends[ticker].find((n) => n.id === id);
    expect(of("METR", "3544275")).toMatchObject({ amountPerShare: 175.69, status: "verified", exDate: "2026-07-17" });
    for (const { ticker, id, values, reason, source } of READINGS) {
      expect(of(ticker, id), `${ticker} ${id}`).toMatchObject(values);
      expect(reason && source.url, `${ticker} ${id}`).toBeTruthy();
    }
  });
});
