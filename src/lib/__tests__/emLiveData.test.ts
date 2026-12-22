import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildBcrpEmbigUrl,
  fetchEmLiveData,
  parseBcrpDay,
  parseBcrpEmbig,
  parseTreasury5y,
} from "@/lib/emLiveData";

const embigName = (country: string) => `Diferencial de rendimientos EMBIG (pbs) - ${country}`;

/** Columnas en otro orden que el pedido, "n.d." en el último día y aviso HTML al final. */
const BCRP_BODY = `${JSON.stringify({
  config: {
    title: "EMBIG",
    series: [
      { name: embigName("Ecuador"), dec: "0" },
      { name: embigName("Argentina"), dec: "0" },
      { name: embigName("Brasil"), dec: "0" },
    ],
  },
  periods: [
    { name: "16.Dic.26", values: ["597", "810", "215"] },
    { name: "17.Dic.26", values: ["566", "806", "208"] },
    { name: "18.Dic.26", values: ["n.d.", "805", "n.d."] },
  ],
})}<br />\n<b>Warning</b>: aviso de PHP`;

const TREASURY_CSV = `Date,"1 Mo","5 Yr","10 Yr"
12/18/2026,4.31,4.82,4.98
12/17/2026,4.30,4.83,4.99
12/16/2026,4.30,,4.99`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("EMBIG del BCRP", () => {
  it("fechas en español, incluido 'Set'", () => {
    expect(parseBcrpDay("18.Dic.26")).toBe("2026-12-18");
    expect(parseBcrpDay("01.Set.26")).toBe("2026-09-01");
    expect(parseBcrpDay("31.Feb.26")).toBeNull();
    expect(parseBcrpDay("Dic.26")).toBeNull();
  });

  it("toma el último valor de cada serie por nombre, no por posición", () => {
    expect(parseBcrpEmbig(BCRP_BODY)).toEqual({
      PD43664XD: { value: 805, asOf: "2026-12-18" },
      PD43665XD: { value: 208, asOf: "2026-12-17" },
      PD43666XD: { value: 566, asOf: "2026-12-17" },
    });
  });

  it("una respuesta sin series no inventa datos", () => {
    expect(parseBcrpEmbig("{}")).toEqual({});
  });

  it("el rango es fijo dentro del mes y cruza el año", () => {
    expect(buildBcrpEmbigUrl("2026-12-21")).toContain("PD43664XD-PD43665XD-PD43666XD/json/2026-11-1/2026-12-31");
    expect(buildBcrpEmbigUrl("2027-01-04")).toContain("/2026-12-1/2027-1-31");
  });
});

describe("Treasury a 5 años", () => {
  it("último día con dato; null si falta la columna o no hay ruedas", () => {
    expect(parseTreasury5y(TREASURY_CSV)).toEqual({ value: 4.82, asOf: "2026-12-18" });
    expect(parseTreasury5y('Date,"5 Yr"')).toBeNull();
    expect(parseTreasury5y("<html></html>")).toBeNull();
  });
});

describe("fetchEmLiveData", () => {
  it("una fuente caída no arrastra a la otra", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", async (url: string) =>
      url.includes("bcrp") ? new Response("", { status: 503 }) : new Response(TREASURY_CSV)
    );
    const data = await fetchEmLiveData("2026-12-21");
    expect(data.embig).toEqual({});
    expect(data.ust5y).toEqual({ value: 4.82, asOf: "2026-12-18" });
  });

  it("en enero usa el archivo del año anterior si el nuevo está vacío", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("bcrp")) return new Response(BCRP_BODY);
      return new Response(url.includes("/2027/") ? 'Date,"5 Yr"' : TREASURY_CSV);
    });
    const data = await fetchEmLiveData("2027-01-01");
    expect(data.ust5y?.asOf).toBe("2026-12-18");
    expect(data.embig.PD43665XD.value).toBe(208);
  });
});
