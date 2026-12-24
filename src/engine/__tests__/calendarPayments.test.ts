import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import corporateFile from "@/data/corporate_bonds_catalog.json";
import remDefaults from "@/data/rem_defaults.json";
import { buildPaymentEvents } from "@/components/calendar/paymentEvents";
import { readPlace, writePlace } from "@/components/calendar/calendarUrl";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import type { BondCatalogItem, CorporateBondItem, RemDefaults } from "@/types/turbonos";

const catalog = catalogFile.bonds as BondCatalogItem[];
const rem = remDefaults as RemDefaults;
const TODAY = "2026-12-24";
const valuations = valuateCatalog({
  catalog,
  rem,
  globalScenario: createGlobalFromRem(rem),
  overridesByTicker: {},
  quotes: {},
  priceMode: "mid",
  valuationDateISO: TODAY,
  usdPriceBasis: "mep",
});
const events = buildPaymentEvents({
  valuations,
  catalog,
  corporates: corporateFile.bonds as unknown as CorporateBondItem[],
  range: { from: "2026-01-01", until: "2027-12-31" },
  added: new Map(),
  todayISO: TODAY,
});
const get = (id: string) => events.find((e) => e.id === id)!;

describe("Pagos en el calendario", () => {
  it("identificadores únicos, nada anterior a hoy", () => {
    expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
    expect(events.every((e) => e.date >= TODAY && e.date <= "2027-12-31")).toBe(true);
  });

  it("Bonares y Globales de enero: contractual 9/1, pago 11/1, registro 8/1", () => {
    const pay = get("pago-tesoro-usd-2027-01-11");
    expect(pay.impact.level).toBe("CRITICO");
    expect(pay.confirmation).toBe("CONFIRMADO");
    expect(pay.facts).toContainEqual({ label: "Fecha contractual", value: "09/01/2027" });
    expect(pay.tickers).toEqual(expect.arrayContaining(["AL30", "GD30", "GD35"]));
    const record = get("registro-2027-01-08");
    expect(record.operational).toContain("La última compra a 24 hs que cobra es la del 07/01/2027");
  });

  it("lo que vence el 31/12 queda tentativo: los bancos no confirmaron ese día", () => {
    const dicp = events.find((e) => e.category === "PAGOS" && e.date === "2027-01-04" && e.tickers?.includes("DICP"))!;
    expect(dicp.confirmation).toBe("TENTATIVO");
    expect(dicp.confirmationNote).toContain("31/12/2026");
  });

  it("AO27, AO28 y AO29 cobran juntos en las fechas de sus resoluciones", () => {
    const ao27 = events.filter((e) => e.category === "PAGOS" && e.tickers?.includes("AO27"));
    expect(ao27.length).toBeGreaterThan(0);
    expect(ao27.slice(0, 3).map((e) => e.date)).toEqual(["2026-12-30", "2027-01-29", "2027-02-26"]);
    for (const e of ao27.slice(0, 3)) {
      expect(e.confirmation, e.id).toBe("CONFIRMADO");
      expect(e.tickers).toEqual(expect.arrayContaining(["AO27", "AO28", "AO29"]));
    }
  });

  it("las ONs llevan renta, capital y registro de cada una", () => {
    const on = events.filter((e) => e.subcategory === "Pagos de ONs");
    expect(on.length).toBeGreaterThan(20);
    for (const e of on) for (const f of e.facts!) expect(f.value).toMatch(/^(renta|capital) .* cada 100 VN\. Registro: \d{2}\/\d{2}\/\d{4}$/);
  });
});

describe("Dirección del calendario", () => {
  it("ida y vuelta, y descarta lo inválido", () => {
    const params = new URLSearchParams("view=calendar");
    writePlace(params, { mode: "mes", date: "2027-01-04", eventId: "x" });
    expect(params.toString()).toBe("view=calendar&modo=mes&fecha=2027-01-04&evento=x");
    expect(readPlace(params)).toEqual({ mode: "mes", date: "2027-01-04", eventId: "x" });
    expect(readPlace(new URLSearchParams("modo=otro&fecha=2027-02-31"))).toEqual({ mode: "proximos", date: null, eventId: null });
  });
});
