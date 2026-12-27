import { describe, expect, it } from "vitest";
import { placePopover } from "@/lib/popoverPosition";

const VIEWPORT = { width: 390, height: 800 };
const icon = (left: number, top: number) => ({ left, right: left + 24, top, bottom: top + 24 });

describe("placePopover", () => {
  it("va abajo y centrado en el ícono si entra", () => {
    expect(placePopover(icon(188, 100), { width: 200, height: 120 }, VIEWPORT)).toEqual({ left: 100, top: 130, maxHeight: 662 });
  });

  it("pasa arriba si abajo no entra", () => {
    const { top, maxHeight } = placePopover(icon(188, 740), { width: 200, height: 120 }, VIEWPORT);
    expect(top).toBe(740 - 6 - 120);
    expect(maxHeight).toBe(726);
  });

  it("no se sale por los costados", () => {
    const size = { width: 300, height: 120 };
    expect(placePopover(icon(0, 100), size, VIEWPORT).left).toBe(8);
    expect(placePopover(icon(366, 100), size, VIEWPORT).left).toBe(390 - 300 - 8);
  });

  it("si no entra en ningún lado, se achica donde hay más lugar", () => {
    const high = placePopover(icon(188, 500), { width: 200, height: 900 }, VIEWPORT);
    expect(high).toMatchObject({ top: 8, maxHeight: 486 });
    const low = placePopover(icon(188, 200), { width: 200, height: 900 }, VIEWPORT);
    expect(low).toMatchObject({ top: 230, maxHeight: 562 });
  });
});
