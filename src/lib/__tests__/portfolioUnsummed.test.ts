import { describe, expect, it } from "vitest";
import bondsCatalog from "@/data/bonds_catalog.json";
import remData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { unsummedPaymentsText } from "@/lib/portfolio/unsummedPayments";
import type { BondsCatalogFile, LiveFxSnapshot, PortfolioTrade, RemDefaults } from "@/types/turbonos";

const file = bondsCatalog as unknown as BondsCatalogFile;
const rem = remData as unknown as RemDefaults;
const TODAY = "2026-12-28";

function pendingOf(cerByDate: Record<string, number>) {
  const valuations = valuateCatalog({
    catalog: file.bonds,
    rem,
    globalScenario: createGlobalFromRem(rem),
    overridesByTicker: {},
    quotes: {},
    priceMode: "mid",
    valuationDateISO: TODAY,
  });
  const trade: PortfolioTrade = { id: "t", date: "2026-06-02", ticker: "TX28", side: "BUY", nominalVN: 100_000, pricePer100: 1800, feePct: 0, species: "ars", fxMepAtTrade: 1500 };
  return computePortfolioLedgerAnalytics({
    trades: [trade],
    legacyPositions: [],
    valuations,
    quotes: {},
    liveFx: { mep: 1500, ccl: 1550 } as LiveFxSnapshot,
    valuationDateISO: TODAY,
    indexHistory: { cerByDate },
  });
}

describe("pagos que no se pueden sumar", () => {
  it("sin el CER de esa fecha, el pago del TX28 se avisa y no suma", () => {
    const ledger = pendingOf({});
    expect(ledger.collectedCashflows).toEqual([]);
    expect(unsummedPaymentsText(ledger.pendingIndexCashflows)).toBe("Hay un pago sin sumar: TX28 del 09/11/2026. Falta el índice o el monto para calcularlo.");
  });

  it("con el CER, suma y no avisa", () => {
    const cer = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`2026-10-${String(i + 1).padStart(2, "0")}`, 850]));
    const ledger = pendingOf(cer);
    expect(ledger.collectedCashflows).toHaveLength(1);
    expect(unsummedPaymentsText(ledger.pendingIndexCashflows)).toBeNull();
  });

  it("con muchos, nombra tres y cuenta el resto", () => {
    const many = [1, 2, 3, 4, 5].map((d) => ({ ticker: "TX28", date: `2026-0${d}-09`, nominalHeld: 1, reason: "" }));
    expect(unsummedPaymentsText(many)).toMatch(/^Hay 5 pagos sin sumar: .* y 2 más\./);
  });
});
