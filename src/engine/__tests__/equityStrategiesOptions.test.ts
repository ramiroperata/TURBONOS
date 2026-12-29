import { describe, expect, it } from "vitest";
import {
  blackScholesGreeks,
  blackScholesPrice,
  buildOptionsDashboard,
  impliedVolatility,
  parseBymaOptionSymbol,
  thirdFridayExpiryISO,
} from "@/engine/equity/strategiesOptions";

describe("strategiesOptions (BYMA + Black-Scholes)", () => {
  it("parsea tickers BYMA estándar, decimales con punto final y truncados a 10 caracteres", () => {
    const today = "2026-12-28";

    const ggal = parseBymaOptionSymbol("GFGC5600FE", today);
    expect(ggal).not.toBeNull();
    expect(ggal!.underlying).toBe("GGAL");
    expect(ggal!.kind).toBe("call");
    expect(ggal!.strike).toBe(5600);
    expect(ggal!.expiryCode).toBe("FE");
    expect(ggal!.expiryISO).toBe("2027-02-19"); // 3er viernes de febrero 2027
    expect(ggal!.daysToExpiry).toBe(53);

    // Base de 5 dígitos con sufijo truncado a 1 letra
    const ypf = parseBymaOptionSymbol("YPFC10000F", today);
    expect(ypf?.underlying).toBe("YPFD");
    expect(ypf?.strike).toBe(10000);
    expect(ypf?.expiryCode).toBe("FE");

    // Base con punto final o decimal
    const alua = parseBymaOptionSymbol("ALUC600.FE", today);
    expect(alua?.underlying).toBe("ALUA");
    expect(alua?.strike).toBe(600);

    const come = parseBymaOptionSymbol("COMC17.0FE", today);
    expect(come?.underlying).toBe("COME");
    expect(come?.strike).toBe(17);

    // Put de abril
    const put = parseBymaOptionSymbol("GFGV5000AB", today);
    expect(put?.kind).toBe("put");
    expect(put?.expiryCode).toBe("AB");
    expect(put?.expiryISO).toBe(thirdFridayExpiryISO(2027, 4));

    // Prefijo desconocido → null
    expect(parseBymaOptionSymbol("ZZZC1000FE", today)).toBeNull();
  });

  it("cumple paridad Put-Call exacta en Black-Scholes y recupera IV en round-trip", () => {
    const S = 5545;
    const K = 5600;
    const T = 53 / 365;
    const r = Math.log(1 + 0.32);
    const sigma = 0.65;

    const call = blackScholesGreeks("call", S, K, T, r, sigma)!;
    const put = blackScholesGreeks("put", S, K, T, r, sigma)!;

    // Paridad exacta: C - P = S - K * e^(-rT)
    expect(call.price - put.price).toBeCloseTo(S - K * Math.exp(-r * T), 4);
    expect(call.delta - put.delta).toBeCloseTo(1, 5);
    expect(call.gamma).toBeCloseTo(put.gamma, 6);
    expect(call.vegaPer1Pct).toBeCloseTo(put.vegaPer1Pct, 6);
    expect(call.thetaPerDay).toBeLessThan(0);

    // Round-trip solver de IV
    const solvedCall = impliedVolatility("call", call.price, S, K, T, r);
    const solvedPut = impliedVolatility("put", put.price, S, K, T, r);
    expect(solvedCall).not.toBeNull();
    expect(solvedPut).not.toBeNull();
    expect(solvedCall!).toBeCloseTo(sigma, 4);
    expect(solvedPut!).toBeCloseTo(sigma, 4);

    // Precio por debajo del intrínseco → null (violación de no-arbitraje)
    expect(impliedVolatility("call", 1, 5600, 4000, T, r)).toBeNull();
  });

  it("calcula lanzamiento cubierto ejecutable, skew IV y tasa sintética de paridad Put-Call", () => {
    const today = "2026-12-28";
    const S = 5545;
    const T = 53 / 365;
    const r = Math.log(1 + 0.30);

    const call5200 = blackScholesPrice("call", S, 5200, T, r, 0.70);
    const call5600 = blackScholesPrice("call", S, 5600, T, r, 0.65);
    const put5600 = blackScholesPrice("put", S, 5600, T, r, 0.68);

    const dash = buildOptionsDashboard({
      underlying: "GGAL",
      spot: { symbol: "GGAL", last: S, bid: S - 5, ask: S + 5 },
      options: [
        { symbol: "GFGC5200FE", bid: call5200 - 2, ask: call5200 + 2, bidSize: 10, askSize: 10, last: call5200, volume: 100, operations: 150, pctChange: 0 },
        { symbol: "GFGC5600FE", bid: call5600 - 2, ask: call5600 + 2, bidSize: 20, askSize: 20, last: call5600, volume: 300, operations: 500, pctChange: 0 },
        { symbol: "GFGV5600FE", bid: put5600 - 2, ask: put5600 + 2, bidSize: 15, askSize: 15, last: put5600, volume: 80, operations: 90, pctChange: 0 },
      ],
      todayISO: today,
      riskFreeTnaPct: 30,
      feeBps: 0,
    });

    expect(dash.expiryCode).toBe("FE");
    expect(dash.daysToExpiry).toBe(53);
    expect(dash.coveredCalls).toHaveLength(2);

    const cc5200 = dash.coveredCalls[0];
    expect(cc5200.strike).toBe(5200);
    expect(cc5200.downsideCushionPct).toBeGreaterThan(10); // ITM tiene colchón fuerte
    expect(cc5200.tnaPct).toBeGreaterThan(25);
    expect(cc5200.ivPct!).toBeCloseTo(70, 0);

    expect(dash.skew).toHaveLength(2);
    expect(dash.skew[1].callIvPct!).toBeCloseTo(65, 0);
    expect(dash.skew[1].putIvPct!).toBeCloseTo(68, 0);

    // Paridad Put-Call en 5600: con comisión 0 y puntas ajustadas, conversión cercana a la tasa r
    expect(dash.parity).toHaveLength(1);
    expect(dash.parity[0].strike).toBe(5600);
    expect(dash.parity[0].conversionTnaPct).not.toBeNull();
    expect(Number.isFinite(dash.parity[0].conversionTnaPct!)).toBe(true);
  });
});
