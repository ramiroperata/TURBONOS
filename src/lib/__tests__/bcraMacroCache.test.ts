import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchLiveMacro } from "@/lib/bcraMacro";

afterEach(() => vi.unstubAllGlobals());

describe("caché de las series del BCRA", () => {
  it("el A3500 y la TAMAR se revalidan cada 15 min, que salen todos los días, y el CER sigue con 12 h", async () => {
    const revalidateBySeries: Record<string, number | undefined> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { next?: { revalidate?: number } }) => {
        const id = url.match(/monetarias\/(\d+)/)?.[1] ?? "";
        revalidateBySeries[id] = init?.next?.revalidate;
        const detalle = [
          { fecha: "2026-12-21", valor: 1627.8935 },
          { fecha: "2026-12-18", valor: 1622.943 },
        ];
        return new Response(JSON.stringify({ results: [{ detalle }] }), { status: 200 });
      })
    );

    const { payload } = await fetchLiveMacro("2026-12-21");

    expect(revalidateBySeries).toEqual({ "5": 900, "30": 43200, "44": 900 });
    expect(payload.fxA3500).toEqual({ value: 1627.8935, date: "2026-12-21" });
  });
});
