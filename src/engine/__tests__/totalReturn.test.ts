import { describe, expect, it } from "vitest";
import dividendsData from "@/data/equity/dividends.json";
import { COMAFI_NOTE, netCedearDividend } from "@/engine/equity/cedearDividends";
import { periodReturns } from "@/engine/equity/periodReturns";
import { cedearTotalReturnPanel, dayTotalPct, stockDividends, stockTotalReturnPanel, yearDividends } from "@/engine/equity/totalReturn";
import { assetReturns, buildReturnPanel } from "@/engine/portfolio/returnPanel";
import type { DividendNotice, DividendsFile } from "@/types/equityData";
import { historyOf, sessionsUntil } from "./equityFixtures";

const DIVIDENDS = dividendsData as DividendsFile;
const TRAN = "stocks:TRAN" as const;
const LAST = "2026-12-23";
const dates = sessionsUntil(LAST, 280);
const EX = "2026-09-03";
const ex = dates.indexOf(EX);
/** TRAN: $3.687,50 el 2/9/2026 y $3.112,50 el 3/9/2026, cierres de Data912. */
const tranCloses = dates.map((_, i) => (i < ex ? 3687.5 : 3112.5));
const same = () => 1;

const notice = (extra: Partial<DividendNotice>): DividendNotice => ({
  id: "1",
  filedDate: "2026-09-01",
  resolutionDate: null,
  recordDate: null,
  exDate: EX,
  exDateVerified: true,
  exDateSource: "record",
  paymentDate: "2026-09-10",
  kind: "cash",
  currency: "ARS",
  amountPerShare: 100,
  totalAmount: null,
  capitalPct: null,
  status: "verified",
  issue: null,
  url: "https://aif2.cnv.gov.ar/presentations/publicview/x",
  ...extra,
});

describe("F-01: retorno total de TRAN en septiembre de 2026", () => {
  const paid = DIVIDENDS.dividends.TRAN.filter((n) => n.exDate === EX);
  const panel = buildReturnPanel(historyOf(dates, { [TRAN]: tranCloses }));

  it("el aviso cargado son $570,16 con fecha ex 3/9/2026", () => {
    expect(paid).toHaveLength(1);
    expect(paid[0]).toMatchObject({ status: "verified", exDateVerified: true, currency: "ARS" });
    expect(paid[0].amountPerShare).toBeCloseTo(570.16, 2);
  });

  it("supera al precio solo en la proporción exacta del dividendo reinvertido", () => {
    const { counted } = stockDividends(panel, { notices: paid, gaps: [] }, same);
    const total = stockTotalReturnPanel(panel, TRAN, counted);
    const [price, withDividend] = [panel, total].map((p) => periodReturns(p, TRAN, "ARS", null).YTD.pct! / 100);
    expect(price).toBeCloseTo(3112.5 / 3687.5 - 1, 10);
    expect((1 + withDividend) / (1 + price)).toBeCloseTo((3112.5 + paid[0].amountPerShare!) / 3112.5, 10);
    // El día del corte el precio cayó 15,6% y quien tenía la acción perdió 0,1%.
    expect(assetReturns(total, TRAN, "ARS")[ex]).toBeCloseTo((3112.5 + paid[0].amountPerShare!) / 3687.5 - 1, 10);
  });

  it("el último punto es el precio de mercado y solo cambia lo anterior a la fecha ex", () => {
    const { counted } = stockDividends(panel, { notices: paid, gaps: [] }, same);
    const adjusted = stockTotalReturnPanel(panel, TRAN, counted).history.prices[TRAN];
    expect(adjusted.slice(ex)).toEqual(tranCloses.slice(ex));
    expect(adjusted[ex - 1]).toBeCloseTo((3687.5 * 3112.5) / (3112.5 + paid[0].amountPerShare!), 8);
  });
});

describe("F-02: lo que no entra en el retorno total", () => {
  const history = historyOf(dates, { [TRAN]: tranCloses });
  const panel = buildReturnPanel(history);
  const left = (extra: Partial<DividendNotice>) => stockDividends(panel, { notices: [notice(extra)], gaps: [] }, same);

  it("un aviso sin fecha ex confirmada no mueve ninguna rueda, y se avisa", () => {
    const { counted, leftOut } = left({ exDate: null, exDateVerified: false, exDateSource: null });
    expect(counted).toEqual([]);
    expect(leftOut).toEqual([{ date: "2026-09-10", reason: "undated" }]);
    expect(stockTotalReturnPanel(panel, TRAN, counted)).toBe(panel);
  });

  it("tampoco uno en cuarentena, uno en dólares sin MEP ni uno que solo informa Yahoo", () => {
    expect(left({ status: "quarantined" }).leftOut[0].reason).toBe("unread");
    history.fx.mep[ex] = null;
    expect(left({ currency: "USD" })).toEqual({ counted: [], leftOut: [{ date: EX, reason: "noFx" }] });
    history.fx.mep[ex] = 1000;
    expect(stockDividends(panel, { notices: [], gaps: [{ exDate: EX, amountPerShare: 5 }] }, same)).toEqual({ counted: [], leftOut: [{ date: EX, reason: "noNotice" }] });
  });

  it("uno en dólares va al MEP de su fecha ex, y el split posterior achica el importe", () => {
    history.fx.mep[ex] = 1500;
    const { counted } = stockDividends(panel, { notices: [notice({ currency: "USD", amountPerShare: 0.5 })], gaps: [] }, () => 0.1);
    history.fx.mep[ex] = 1000;
    expect(counted[0].amount).toBeCloseTo(75, 10);
  });

  it("un pago antes de la historia o anunciado para después no cuenta ni se avisa", () => {
    const none = { counted: [], leftOut: [] };
    expect(left({ exDate: "2019-01-02" })).toEqual(none);
    expect(left({ exDate: "2027-02-01" })).toEqual(none);
  });
});

describe("retorno total en otras monedas y en el día", () => {
  it("en CCL y en pesos reales suma el pago con el tipo de cambio de la fecha ex", () => {
    const history = historyOf(dates, { [TRAN]: tranCloses });
    history.fx.ccl = dates.map((_, i) => 1000 + i);
    history.cer = dates.map((_, i) => 100 + i / 10);
    const panel = buildReturnPanel(history);
    const total = stockTotalReturnPanel(panel, TRAN, [{ date: EX, amount: 570.16 }]);
    for (const [currency, scale] of [["CCL", history.fx.ccl], ["REAL", history.cer]] as const)
      expect(assetReturns(total, TRAN, currency)[ex]).toBeCloseTo((3112.5 + 570.16) / scale[ex]! / (3687.5 / scale[ex - 1]!) - 1, 10);
  });

  it("si no operó en la fecha ex, el pago entra en la rueda siguiente con precio", () => {
    const closes: Array<number | null> = [...tranCloses];
    closes[ex] = null;
    const total = stockTotalReturnPanel(buildReturnPanel(historyOf(dates, { [TRAN]: closes })), TRAN, [{ date: EX, amount: 570.16 }]);
    expect(assetReturns(total, TRAN, "ARS")[ex + 1]).toBeCloseTo((3112.5 + 570.16) / 3687.5 - 1, 10);
  });

  it("la variación del día suma el pago sobre el cierre anterior", () => {
    expect(dayTotalPct((3112.5 / 3687.5 - 1) * 100, 3112.5, 570.16)).toBeCloseTo(((3112.5 + 570.16) / 3687.5 - 1) * 100, 8);
    expect(dayTotalPct(1.5, 100, 0)).toBe(1.5);
  });
});

describe("F-03: dividendo neto de un CEDEAR", () => {
  it("US$0,235 bruto deja US$0,1486: 63,224%", () => {
    const { gross, withholding, fee, vat, net } = netCedearDividend(0.235);
    expect(Math.abs(net - 0.1486)).toBeLessThan(0.0005);
    expect(net / gross).toBeCloseTo(0.63224, 10);
    expect(withholding + fee + vat + net).toBeCloseTo(gross, 12);
    expect(COMAFI_NOTE).toContain("No incluye impuesto argentino");
  });
});

describe("F-04: retorno total de un CEDEAR", () => {
  const KO = "cedears:KO" as const;
  const history = historyOf(dates, { [KO]: dates.map(() => 33_000) });
  history.fx.ccl = dates.map((_, i) => 1000 + 2 * i);
  const series = { dates: dates.slice(0, -1), values: dates.slice(0, -1).map((_, i) => 60 + i / 20) };
  const panel = buildReturnPanel(history);

  it("sale del precio ajustado en dólares por el CCL de cada rueda, y termina en el precio de hoy", () => {
    const total = cedearTotalReturnPanel(panel, KO, series, 75)!;
    const base = dates.findLastIndex((d) => d < "2026-01-01");
    const { YTD } = periodReturns(total, KO, "ARS", null);
    expect(YTD.pct).toBeCloseTo(((75 * history.fx.ccl.at(-1)!) / (series.values[base] * history.fx.ccl[base]!) - 1) * 100, 8);
    expect(periodReturns(total, KO, "CCL", null).YTD.pct).toBeCloseTo((75 / series.values[base] - 1) * 100, 8);
    expect(total.history.prices[KO].at(-1)).toBeCloseTo(33_000, 8);
  });

  it("sin precio afuera o sin CCL la rueda queda vacía, y sin nada en común no hay serie", () => {
    const holiday = { dates: series.dates.filter((_, i) => i !== 100), values: series.values.filter((_, i) => i !== 100) };
    const total = cedearTotalReturnPanel(panel, KO, holiday, null)!;
    expect([total.history.prices[KO][100], total.history.prices[KO].at(-1)]).toEqual([null, null]);
    expect(cedearTotalReturnPanel(panel, KO, { dates: ["2001-01-02"], values: [1] }, null)).toBeNull();
  });
});

describe("lo pagado en 12 meses", () => {
  const panel = buildReturnPanel(historyOf(dates, { [TRAN]: tranCloses }));
  const year = (...notices: DividendNotice[]) => yearDividends(panel, { notices, gaps: [] }, same, LAST);

  it("suma lo de 12 meses y deja afuera lo anterior", () => {
    expect(year(notice({}), notice({ id: "2", exDate: "2025-12-22", paymentDate: "2025-12-26" }))).toEqual({ count: 1, paid: 100, leftOut: 0 });
    expect(year()).toEqual({ count: 0, paid: 0, leftOut: 0 });
  });

  it("cuenta aparte el pago que no se pudo confirmar", () => {
    expect(year(notice({}), notice({ id: "2", exDate: null, exDateVerified: false, exDateSource: null }))).toEqual({ count: 1, paid: 100, leftOut: 1 });
  });
});
