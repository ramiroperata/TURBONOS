import { describe, expect, it } from "vitest";
import {
  buildArbitrageDashboard,
  buildParityArbitrageRows,
  buildSpeciesArbitrageRows,
} from "@/engine/equity/strategiesArbitrage";

describe("strategiesArbitrage", () => {
  it("calcula dólar ejecutable punta a punta, comisiones y canje C↔D en CEDEARs contra bonos", () => {
    // Bonos: MEP = 1000, CCL = 1050 → canje bonos = +5.00%
    // CEDEAR SPY: ARS bid/ask = 20_000 / 20_100; D bid/ask = 20.5 / 20.6; C bid/ask = 20.0 / 20.1
    // Sin comisión:
    //   buyMep = 20_100 / 20.5 = 980.49 → ~1.99% más barato que MEP bonos (1000)
    //   canje MEP→Cable = ask_D / bid_C - 1 = 20.6 / 20.0 - 1 = +3.00% → 2.00 pp más barato que canje bonos (5.00%)
    //   canje Cable→MEP = bid_D / ask_C - 1 = 20.5 / 20.1 - 1 = +1.99% → peor que bonos (-3.01 pp)
    const rowsZeroFee = buildSpeciesArbitrageRows(
      [
        {
          symbol: "SPY",
          name: "SPDR S&P 500",
          ars: { last: 20_050, bid: 20_000, ask: 20_100, operations: 500 },
          mep: { last: 20.55, bid: 20.5, ask: 20.6, operations: 120 },
          ccl: { last: 20.05, bid: 20.0, ask: 20.1, operations: 40 },
          medianUsd: 2_000_000,
          isThin: false,
        },
        {
          // Ilíquido en D (< 20 ops): no debe entrar
          symbol: "ILLIQ",
          name: "Thin CEDEAR",
          ars: { last: 1000, bid: 990, ask: 1010, operations: 50 },
          mep: { last: 1, bid: 0.99, ask: 1.01, operations: 5 },
          ccl: null,
          medianUsd: 5_000,
          isThin: true,
        },
      ],
      { mep: 1000, ccl: 1050 },
      "OPEN",
      0
    );

    expect(rowsZeroFee).toHaveLength(1);
    const spy = rowsZeroFee[0];
    expect(spy.symbol).toBe("SPY");
    expect(spy.netBuyMep).toBeCloseTo(20_100 / 20.5, 4);
    expect(spy.buyMepEdgePct!).toBeGreaterThan(1.9);
    expect(spy.canjeMepToCclPct).toBeCloseTo(3.0, 4);
    expect(spy.canjeMepToCclEdgePp).toBeCloseTo(2.0, 4);
    expect(spy.canjeCclToMepPct).toBeCloseTo((20.5 / 20.1 - 1) * 100, 4);

    // Con comisión de 50 bps por pata: el costo de comprar MEP sube y la ventaja cae ~1%
    const rowsWithFee = buildSpeciesArbitrageRows(
      [
        {
          symbol: "SPY",
          name: "SPDR S&P 500",
          ars: { last: 20_050, bid: 20_000, ask: 20_100, operations: 500 },
          mep: { last: 20.55, bid: 20.5, ask: 20.6, operations: 120 },
          ccl: { last: 20.05, bid: 20.0, ask: 20.1, operations: 40 },
          medianUsd: 2_000_000,
          isThin: false,
        },
      ],
      { mep: 1000, ccl: 1050 },
      "OPEN",
      50
    );
    expect(rowsWithFee[0].netBuyMep!).toBeGreaterThan(spy.netBuyMep!);
    expect(rowsWithFee[0].canjeMepToCclPct!).toBeGreaterThan(spy.canjeMepToCclPct!);
  });

  it("calcula paridad ejecutable ARS vs NY y ordena por ventaja ejecutable", () => {
    const rows = buildParityArbitrageRows(
      [
        {
          list: "stocks",
          symbol: "GGAL",
          name: "Galicia",
          usSymbol: "GGAL",
          ratio: 10,
          arsLast: 6000,
          arsBid: 5980,
          arsAsk: 6020,
          nyLast: 50, // CCL mid = 1200 vs bono 1250 → ARS barato (~+3.8%)
          operations: 300,
          medianUsd: 5_000_000,
          isThin: false,
          priceDate: "2026-12-28",
        },
        {
          list: "cedears",
          symbol: "AAPL",
          name: "Apple",
          usSymbol: "AAPL",
          ratio: 20,
          arsLast: 12_500,
          arsBid: 12_450,
          arsAsk: 12_550,
          nyLast: 200, // CCL mid = 1250 = bono
          operations: 400,
          medianUsd: 3_000_000,
          isThin: false,
          priceDate: "2026-12-28",
        },
      ],
      1250,
      25
    );

    expect(rows).toHaveLength(2);
    expect(rows[0].symbol).toBe("GGAL");
    expect(rows[0].cheapArsEdgePct!).toBeGreaterThan(3.0);
    expect(rows[1].symbol).toBe("AAPL");
    expect(rows[1].cheapArsEdgePct!).toBeLessThan(0);

    const dash = buildArbitrageDashboard({
      species: [],
      parity: [],
      bondMep: 1200,
      bondCcl: 1260,
      session: "OPEN",
      feeBps: 50,
    });
    expect(dash.bondCanjePct).toBeCloseTo(5.0, 6);
  });
});
