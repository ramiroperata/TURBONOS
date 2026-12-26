import { describe, expect, it } from "vitest";
import assetInfoData from "@/data/portfolio/asset_info.json";
import { CREDIT_ISSUERS } from "@/data/credit/issuers";
import { isArgTradingDay } from "@/lib/calendarAR";
import {
  CORPORATE_ACTIONS,
  corporateActionsOf,
  EQUITY_INDICES,
  indexPeriodAt,
  LEADING_INDEX_ID,
  STOCK_LISTINGS,
  STOCKS_WITH_ADR,
  stockListing,
} from "@/lib/equity/catalog";
import { parseFeedKey } from "@/lib/portfolio/historyPayload";

/** Dígito verificador de un CUIT. */
function isValidCuit(cuit: string): boolean {
  if (!/^\d{11}$/.test(cuit)) return false;
  const digits = Array.from(cuit, Number);
  const sum = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((acc, w, i) => acc + w * digits[i], 0);
  return (11 - (sum % 11)) % 11 === digits[10];
}

describe("universe.json", () => {
  it("tiene las mismas acciones que asset_info.json, una vez y en orden", () => {
    const tickers = STOCK_LISTINGS.map((s) => s.ticker);
    expect(tickers).toEqual(Object.keys(assetInfoData.stocks).sort());
  });

  it("los CUIT cierran con su dígito verificador, no se repiten y coinciden con los de las ONs", () => {
    const withCuit = STOCK_LISTINGS.filter((s) => s.cuit !== null);
    for (const s of withCuit) expect(isValidCuit(s.cuit!), s.ticker).toBe(true);
    expect(new Set(withCuit.map((s) => s.cuit)).size).toBe(withCuit.length);
    // La CNV no lista al REIT como empresa.
    expect(STOCK_LISTINGS.filter((s) => s.cuit === null).map((s) => s.ticker)).toEqual(["REIT"]);
    const issuers = new Set(CREDIT_ISSUERS.map((i) => i.cuit));
    for (const ticker of ["YPFD", "PAMP", "TECO2", "EDN", "IRSA", "TGSU2", "LOMA", "CRES", "BMA", "CEPU", "MIRG"]) {
      expect(issuers.has(stockListing(ticker)!.cuit!), ticker).toBe(true);
    }
  });

  it("un valor nominal lleva su fuente", () => {
    for (const s of STOCK_LISTINGS) {
      expect(s.nominalValue === null, s.ticker).toBe(s.nominalValueSource === null);
      if (s.nominalValue !== null) expect(s.nominalValue, s.ticker).toBeGreaterThan(0);
      if (s.cik !== null) expect(s.cik, s.ticker).toMatch(/^\d{10}$/);
    }
  });

  it("trae los 13 ADR argentinos", () => {
    expect(STOCKS_WITH_ADR.map((s) => s.adr!.symbol).sort()).toEqual(
      ["BBAR", "BMA", "CEPU", "CRESY", "EDN", "GGAL", "IRS", "LOMA", "PAM", "SUPV", "TEO", "TGS", "YPF"]
    );
    for (const s of STOCKS_WITH_ADR) expect(Number.isInteger(s.adr!.ratio) && s.adr!.ratio > 0, s.ticker).toBe(true);
  });
});

describe("index_members.json", () => {
  it("los períodos de un índice no se pisan ni dejan huecos, y sus papeles existen", () => {
    for (const index of EQUITY_INDICES) {
      index.periods.forEach((p, i) => {
        expect(new Set(p.members).size, index.id).toBe(p.members.length);
        for (const m of p.members) expect(stockListing(m), `${index.id} ${m}`).not.toBeNull();
        const next = index.periods[i + 1];
        if (next) expect(p.to !== null && p.to < next.from, index.id).toBe(true);
        else expect(p.to, index.id).toBeNull();
      });
    }
  });

  it("el MSCI Merval arranca el 19/10/2026 con 19 papeles: entró Cresud y salieron Telecom y Comercial del Plata", () => {
    expect(indexPeriodAt(LEADING_INDEX_ID, "2026-10-16")).toBeNull();
    const first = indexPeriodAt(LEADING_INDEX_ID, "2026-10-19")!;
    expect(first.members).toHaveLength(19);
    expect(first.members).toContain("CRES");
    expect(first.members).not.toContain("TECO2");
    expect(first.members).not.toContain("COME");
  });
});

describe("corporate_actions.json", () => {
  it("cada evento es de un papel válido, cae en una rueda y no se repite", () => {
    const seen = new Set<string>();
    for (const a of CORPORATE_ACTIONS) {
      const id = `${a.key} ${a.date}`;
      expect(parseFeedKey(a.key)?.key, id).toBe(a.key);
      expect(isArgTradingDay(a.date), id).toBe(true);
      expect(seen.has(id), id).toBe(false);
      seen.add(id);
      if (a.factor === null) expect(a.kind, id).toBe("unknown");
      else expect(a.factor > 0 && a.factor !== 1, id).toBe(true);
      if (a.kind !== "unknown") expect(a.source, id).not.toBeNull();
    }
  });

  it("en un cambio de ratio, el factor sale del ratio", () => {
    for (const a of CORPORATE_ACTIONS.filter((x) => x.kind === "ratio")) {
      const { before, after } = a.ratio!;
      expect(a.factor, a.key).toBeCloseTo(before.cedears / before.shares / (after.cedears / after.shares), 9);
    }
  });

  it("los de un papel vienen del más viejo al más nuevo", () => {
    expect(corporateActionsOf("stocks:FERR").map((a) => a.date)).toEqual(["2022-02-11", "2024-11-28"]);
    expect(corporateActionsOf("stocks:YPFD").at(-1)).toMatchObject({ date: "2026-08-03", factor: 0.1 });
    expect(corporateActionsOf("stocks:NOEXISTE")).toEqual([]);
  });
});
