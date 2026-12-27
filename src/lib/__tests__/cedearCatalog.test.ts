import { describe, expect, it } from "vitest";
import assetInfo from "@/data/portfolio/asset_info.json";
import { noticeText } from "@/components/equity/RatioNotices";
import { ratioEventMismatches, ratioNotices } from "@/engine/equity/ratioNotices";
import { CORPORATE_ACTIONS } from "@/lib/equity/catalog";
import { cedearRatioChanges, validateCedearRatios } from "@/lib/equity/cedearRatios";
import { cedearOf, cedearRatio, CEDEAR_RATIOS, newYorkSymbol } from "@/lib/equity/cedears";

const TODAY = "2026-12-27";

describe("cedear_ratios.json", () => {
  it("cada ratio tiene fuente y fecha, y coincide con los eventos que mueven el precio", () => {
    expect(validateCedearRatios(CEDEAR_RATIOS)).toEqual([]);
    expect(ratioEventMismatches(CEDEAR_RATIOS, CORPORATE_ACTIONS)).toEqual([]);
  });

  it("están los 33 cambios de noviembre de 2022, los 30 de enero de 2024 y los tres de 2026", () => {
    const byDate = Map.groupBy(cedearRatioChanges(CEDEAR_RATIOS), (c) => c.date);
    expect([...byDate].map(([date, changes]) => [date, changes.length]).sort()).toEqual([
      ["2022-11-17", 33],
      ["2024-01-24", 30],
      ["2026-05-29", 2],
      ["2026-10-23", 1],
    ]);
  });

  it("los ratios de los más operados son los publicados, antes y después de cada cambio", () => {
    const ratios = (symbol: string, ...dates: string[]) => dates.map((d) => cedearRatio(symbol, d)?.ratio);
    expect(ratios("AAPL", "2024-01-23", "2024-01-24")).toEqual([10, 20]);
    expect(ratios("SPY", "2026-05-28", "2026-05-29")).toEqual([20, 60]);
    expect(ratios("LLY", "2024-01-23", TODAY)).toEqual([8, 56]);
    expect(ratios("HWM", "2026-10-22", "2026-10-23")).toEqual([1, 52]);
    expect(ratios("BIOX", "2024-01-23", TODAY)).toEqual([0.5, 1]);
  });

  it("tiene ratio todo CEDEAR que la app conoce", () => {
    expect(Object.keys(assetInfo.cedears).filter((symbol) => !cedearOf(symbol))).toEqual([]);
  });

  it("el símbolo de Nueva York es el de la misma empresa, y no existe si cotiza en otra moneda", () => {
    expect(["AAPL", "TEN", "BA.C", "BRKB", "DISN"].map(newYorkSymbol)).toEqual(["AAPL", "TS", "BAC", "BRK.B", "DIS"]);
    expect(["ADS", "BAYN", "NOEXISTE"].map(newYorkSymbol)).toEqual([null, null, null]);
  });

  it("el aviso dice qué cambió y cuántos quedan, antes y después de la fecha", () => {
    const text = (todayISO: string, symbol: string) => ratioNotices(CORPORATE_ACTIONS, CEDEAR_RATIOS, todayISO).filter((n) => n.symbol === symbol).map(noticeText);
    expect(text("2026-11-05", "HWM")).toEqual([
      "HWM pasó de ratio 1:1 a 52:1 el 23/10/2026. El precio se dividió por 52 y por cada CEDEAR quedan 52: el valor de la tenencia no cambia.",
    ]);
    expect(text("2026-05-20", "SPY")).toEqual([
      "SPY pasa de ratio 20:1 a 60:1 el 29/05/2026. El precio se va a dividir por 3 y por cada CEDEAR quedan 3: el valor de la tenencia no cambia.",
    ]);
    expect(text("2026-05-20", "HUT")).toEqual([
      "HUT pasa de ratio 1:5 a 5:1 el 29/05/2026. El precio se va a dividir por 25 y por cada CEDEAR quedan 25: el valor de la tenencia no cambia.",
    ]);
  });
});
