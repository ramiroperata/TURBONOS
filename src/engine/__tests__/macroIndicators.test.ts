import { describe, expect, it } from "vitest";
import { buildMomentumRows, listDivisionMomentum, momentumOf } from "@/engine/macro/inflation";
import { buildMoneyMix, readMoneyMix } from "@/engine/macro/moneyMix";
import {
  annualizePct,
  buildRealRateMonths,
  compoundUntil,
  depositTem,
  expectedInflationPct,
  readRealRates,
  realRatePct,
  tamarTem,
} from "@/engine/macro/realRate";
import { averageOf } from "@/engine/macro/points";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import { loadMacroSeries } from "./helpers/macroFixture";

const series = loadMacroSeries();
const TODAY = "2026-12-22";

describe("tasa real", () => {
  it("la TAMAR efectiva es la que publica el BCRA", () => {
    // Serie 45, 21/12/2026: 27,98% efectiva anual para una TNA de 24,9375%.
    expect(annualizePct(tamarTem(24.9375))).toBeCloseTo(27.98, 2);
  });

  it("es un cociente, no una resta", () => {
    expect(realRatePct(2, 2)).toBe(0);
    expect(realRatePct(10, 5)).toBeCloseTo(4.7619, 4);
  });

  it("reparte la inflación esperada por los días de cada mes", () => {
    const byMonth = new Map([["2026-12", 3.1], ["2027-01", 3.1]]);
    // Un mes de 31 días a 3,1% son 3,0% en 30.
    // Por mes de 30,4 días, como una TEM: con 30 días, a la tasa se le restaba de menos.
    expect(expectedInflationPct("2026-12-10", 30, byMonth)).toBeCloseTo((Math.pow(1.031, 365 / 12 / 31) - 1) * 100, 6);
    const mixed = expectedInflationPct("2026-12-21", 30, new Map([["2026-12", 1], ["2027-01", 2]]))!;
    expect(mixed).toBeGreaterThan(1);
    expect(mixed).toBeLessThan(2);
    expect(expectedInflationPct("2026-12-21", 30, new Map([["2026-12", 1]]))).toBeNull();
  });

  it("las tasas del 22/12/2026 contra el REM y los bonos", () => {
    const market = [{ month: "2026-12", inflationMonthlyPct: 1.6 }, { month: "2027-01", inflationMonthlyPct: 2.1 }];
    const reading = readRealRates({ series, caucion: { days: 1, tna: 21, when: "22/12" }, market, todayISO: TODAY, formatDate: formatDayMonth });
    expect(reading.rows.map((r) => r.key)).toEqual(["caucion", "minorista", "tamar"]);
    expect(reading.expectedRem).toBeCloseTo(1.8, 1);
    // Rehecho a mano: el plazo fijo rinde 1,825% por mes y le gana a la inflación por 0,02 y no por 0,05.
    expect(readRealRates({ series, caucion: null, market: null, todayISO: "2026-12-23", formatDate: formatDayMonth }).rows[0].realRem).toBeCloseTo(0.02, 2);
    const [caucion, minorista, tamar] = reading.rows;
    expect(caucion.tem).toBeCloseTo(depositTem(21, 1), 8);
    expect(minorista).toMatchObject({ tna: 21.9, when: "21/12" });
    for (const row of [caucion, minorista, tamar]) {
      expect(row.realRem).toBeCloseTo(((1 + row.tem / 100) / (1 + reading.expectedRem! / 100) - 1) * 100, 8);
      expect(row.realMarket).not.toBeNull();
    }
    // El depósito grande cobra más que el chico.
    expect(tamar.realRem!).toBeGreaterThan(minorista.realRem!);
    const blind = readRealRates({ series: { ...series, "rem-inflacion": [] }, caucion: null, market: null, todayISO: TODAY, formatDate: formatDayMonth });
    expect(blind.rows.map((r) => [r.key, r.realRem, r.realMarket])).toEqual([["minorista", null, null], ["tamar", null, null]]);
  });

  it("mes a mes: contra el IPC, y con el REM donde todavía no hay IPC", () => {
    const rows = buildRealRateMonths(series);
    const at = (month: string) => rows.find((r) => r.date.startsWith(month))!;
    expect(at("2026-11").inflation).toBe(1.5);
    expect(at("2026-11").real).toBeCloseTo(realRatePct(at("2026-11").yieldPct, 1.5), 8);
    // Cada mes rinde por sus días: el año entero da la efectiva anual.
    const daily = (month: string, days: number) => Math.pow(1 + at(month).yieldPct / 100, 1 / days);
    const average = averageOf(series.tamar.filter(([d]) => d.startsWith("2026-02")))!;
    expect((Math.pow(daily("2026-02", 28), 365) - 1) * 100).toBeCloseTo(annualizePct(tamarTem(average)), 8);
    expect(at("2026-02").yieldPct).toBeLessThan(tamarTem(average));
    expect(at("2026-11").realExpected).toBeNull();
    // Diciembre no cerró: sin IPC y sin cierre del dólar.
    expect(at("2026-12")).toMatchObject({ inflation: null, real: null, devaluation: null, inUsd: null });
    expect(at("2026-12").realExpected).not.toBeNull();
    const lastTwo = [at("2026-10"), at("2026-11")];
    expect(compoundUntil(rows, "real", "2026-11-30", 2)).toBeCloseTo(((1 + lastTwo[0].real! / 100) * (1 + lastTwo[1].real! / 100) - 1) * 100, 8);
    // Diciembre no tiene IPC: no se saltea para completar los meses.
    expect(compoundUntil(rows, "real", "2026-12-31", 2)).toBeNull();
    expect(compoundUntil(rows, "real", "2026-11-30", 99)).toBeNull();
    // Octubre de 2025 trae una sola rueda en estos datos: no alcanza para un promedio.
    expect(rows[0].date).toBe("2025-12-31");
  });
});

describe("composición monetaria", () => {
  const rows = buildMoneyMix(series);

  it("reparte el M3 privado y las partes suman 100", () => {
    for (const r of rows) expect(r.index + r.term + r.other, r.date).toBeCloseTo(100, 8);
    const december = rows.at(-1)!;
    expect(december).toMatchObject({ date: "2026-12-31", until: "2026-12-17" });
    // Con los datos del BCRA: $160,2 billones, 44,2% para gastar y 45,3% a plazo.
    expect(december.total / 1e6).toBeCloseTo(160.2, 1);
    expect(december.index).toBeCloseTo(44.2, 1);
    expect(december.term).toBeCloseTo(45.3, 1);
  });

  it("compara contra el mismo mes del año anterior, hasta el mismo día, y descuenta la inflación", () => {
    const reading = readMoneyMix(rows, series)!;
    // Diciembre va por el 17. Contra diciembre entero, con el aguinaldo cobrado, la baja parecía de 1,2 puntos.
    expect(reading.yearAgo).toMatchObject({ date: "2025-12-31", until: "2025-12-17" });
    expect(reading.yearAgo!.index).toBeCloseTo(44.5, 1);
    expect(rows.find((r) => r.date === "2025-12-31")!.index).toBeCloseTo(45.4, 1);
    // Con el mes cerrado se compara contra el mes entero.
    const closed = { ...series, "billetes-publico": series["billetes-publico"].filter(([d]) => d <= "2026-11-30") };
    const november = readMoneyMix(buildMoneyMix(closed), closed)!;
    expect(november.last).toMatchObject({ date: "2026-11-30", until: "2026-11-30" });
    expect(november.yearAgo).toEqual(rows.find((r) => r.date === "2025-11-30") ?? null);
    // El IPC de diciembre todavía no salió: la cuenta real no puede ser de diciembre.
    expect(reading.real === null || reading.real.date < "2026-12-31").toBe(true);
    // Con precios constantes el cambio real es el nominal.
    const flat = readMoneyMix(rows, { ...series, "ipc-indice": [["2025-12-31", 100], ["2026-12-31", 100]] })!;
    expect(flat.real!.total).toBeCloseTo((rows.at(-1)!.total / rows.find((r) => r.date === "2025-12-31")!.total - 1) * 100, 8);
    expect(readMoneyMix([], series)).toBeNull();
  });

  it("un día sin alguna serie no entra en el promedio", () => {
    const partial = { ...series, "plazo-fijo-uva": series["plazo-fijo-uva"].filter(([d]) => d !== "2026-12-17") };
    expect(buildMoneyMix(partial).at(-1)!.until).toBe("2026-12-16");
  });
});

describe("momentum inflacionario", () => {
  it("compara el ritmo de tres meses con el de doce", () => {
    const rows = buildMomentumRows(series["ipc-indice"], 24);
    const last = rows.at(-1)!;
    expect(rows).toHaveLength(24);
    expect(last.date).toBe("2026-11-30");
    // Septiembre, octubre y noviembre: 1,9, 2,2 y 1,5 publicados.
    expect(last.three).toBeCloseTo((Math.pow(1.019 * 1.022 * 1.015, 4) - 1) * 100, 0);
    expect(last.twelve).toBeCloseTo(series["inflacion-interanual"].at(-1)![1], 1);
    expect(momentumOf(last)).toBeCloseTo(last.three! - last.twelve!, 8);
    expect(momentumOf({ date: "", three: 1, six: 1, twelve: null })).toBeNull();
  });

  it("ordena los rubros por cuánto se aceleran", () => {
    const { rows } = listDivisionMomentum(series)!;
    expect(rows).toHaveLength(12);
    expect(rows.every((r, i) => i === 0 || rows[i - 1].gap >= r.gap)).toBe(true);
  });
});
