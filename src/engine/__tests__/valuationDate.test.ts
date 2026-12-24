import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remFile from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { getLatestSessionISO } from "@/lib/calendarAR";
import type { BondCatalogItem, MarketQuote, RemDefaults } from "@/types/turbonos";

const catalog = (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds;
const rem = remFile as unknown as RemDefaults;

/** S29E7 con el cierre real del 22/12/2026 (punta media de Data912). */
const PRICE = 108.9545;
const quotes = {
  S29E7: { ticker: "S29E7", bid: PRICE, ask: PRICE, last: PRICE, mid: PRICE, volume: 1e8, pctChange: 0 } as MarketQuote,
};
const s29e7At = (now: string) =>
  valuateCatalog({
    catalog: catalog.filter((b) => b.ticker === "S29E7"),
    rem,
    globalScenario: createGlobalFromRem(rem),
    overridesByTicker: {},
    quotes,
    priceMode: "mid",
    valuationDateISO: getLatestSessionISO(new Date(now)),
    usdPriceBasis: "mep",
  })[0];

describe("las tasas van con la rueda de los precios", () => {
  it("un cierre da la misma tasa hasta que abre la rueda siguiente, aunque cambie el día", () => {
    const close = s29e7At("2026-12-22T21:00:00Z"); // 18:00 del 22
    expect(close.settlementDate).toBe("2026-12-23");
    expect(close.impliedTEM).toBeCloseTo(2.05, 2);
    for (const now of ["2026-12-23T03:07:00Z", "2026-12-23T13:29:00Z"]) { // 00:07 y 10:29 del 23
      expect(s29e7At(now).settlementDate).toBe("2026-12-23");
      expect(s29e7At(now).impliedTEM).toBe(close.impliedTEM);
    }
    // Abierta la rueda del 23, los precios liquidan después de los feriados.
    expect(s29e7At("2026-12-23T13:30:00Z").settlementDate).toBe("2026-12-28");
  });

  it("ninguna pantalla ni ruta valúa con la fecha de hoy", () => {
    const files = ["src/app", "src/components"].flatMap((dir) =>
      readdirSync(dir, { recursive: true, encoding: "utf8" }).map((f) => join(dir, f)).filter((f) => /\.tsx?$/.test(f))
    );
    const usesToday = files.filter((f) =>
      /valuationDateISO\s*=\s*(?:useSyncExternalStore\([^;]{0,80})?getTodayBuenosAiresISO/i.test(readFileSync(f, "utf8"))
    );
    // La foto diaria corre después del cierre y solo en días de rueda: ahí hoy es la rueda.
    expect(usesToday).toEqual([join("src/app", "api/cron/snapshot/route.ts")]);
  });
});
