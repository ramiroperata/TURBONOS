import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildBcrpEmbigUrl,
  fetchEmLiveData,
  parseBcrpDay,
  parseBcrpEmbig,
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

describe("fetchEmLiveData", () => {
  it("con el BCRP caído devuelve el EMBIG vacío, sin lanzar", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
    expect((await fetchEmLiveData("2026-12-21")).embig).toEqual({});
  });

  it("trae las tres series", async () => {
    vi.stubGlobal("fetch", async () => new Response(BCRP_BODY));
    expect(Object.keys((await fetchEmLiveData("2026-12-21")).embig)).toHaveLength(3);
  });
});
