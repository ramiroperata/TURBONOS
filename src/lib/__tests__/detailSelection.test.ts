import { describe, expect, it, vi } from "vitest";
import { createDetailSelection } from "@/lib/detailSelection";

describe("detailSelection", () => {
  it("abre, cambia y cierra un bono avisando a quien escucha", () => {
    const detail = createDetailSelection();
    const listener = vi.fn();
    detail.subscribe(listener);
    detail.openBond("AL30");
    expect(detail.get().ticker).toBe("AL30");
    detail.openBond("GD35");
    expect(detail.get().ticker).toBe("GD35");
    detail.closeBond();
    expect(detail.get().ticker).toBeNull();
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("el emisor y el bono se abren y cierran por separado", () => {
    const detail = createDetailSelection();
    detail.openIssuer("YPF");
    detail.openBond("YMCXO");
    detail.closeIssuer();
    expect(detail.get()).toEqual({ ticker: "YMCXO", issuer: null });
  });

  it("no avisa a quien dejó de escuchar, y cada app tiene la suya", () => {
    const [one, other] = [createDetailSelection(), createDetailSelection()];
    const listener = vi.fn();
    one.subscribe(listener)();
    one.openBond("AL30");
    expect(listener).not.toHaveBeenCalled();
    expect(other.get().ticker).toBeNull();
  });
});
