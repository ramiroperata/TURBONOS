import { describe, expect, it, vi } from "vitest";
import { onDemand } from "../onDemand";

describe("onDemand", () => {
  it("no calcula hasta que se pide y calcula una sola vez", () => {
    const compute = vi.fn(() => ({ tir: 8.5 }));
    const get = onDemand(compute);
    expect(compute).not.toHaveBeenCalled();
    expect(get()).toBe(get());
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it("guarda también los resultados vacíos", () => {
    const compute = vi.fn(() => null);
    const get = onDemand(compute);
    get();
    expect(get()).toBeNull();
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it("si la cuenta falla, la vuelve a intentar", () => {
    const compute = vi.fn<() => number>().mockImplementationOnce(() => {
      throw new Error("sin datos");
    }).mockReturnValue(3);
    const get = onDemand(compute);
    expect(get).toThrow("sin datos");
    expect(get()).toBe(3);
  });
});
