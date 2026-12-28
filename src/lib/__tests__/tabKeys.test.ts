import { describe, expect, it, vi } from "vitest";
import { moveTab } from "@/lib/tabKeys";

const KEYS = ["a", "b", "c"] as const;

function press(key: string, current: (typeof KEYS)[number]) {
  const buttons = KEYS.map(() => ({ focus: vi.fn() }));
  const preventDefault = vi.fn();
  let opened: string | null = null;
  const event = { key, preventDefault, currentTarget: { querySelectorAll: () => buttons } } as unknown as Parameters<typeof moveTab>[0];
  moveTab(event, KEYS, current, (k) => (opened = k));
  return { opened, focused: buttons.findIndex((b) => b.focus.mock.calls.length > 0), prevented: preventDefault.mock.calls.length > 0 };
}

describe("solapas con teclado", () => {
  it.each([
    ["ArrowRight", "a", "b"],
    ["ArrowRight", "c", "a"],
    ["ArrowLeft", "a", "c"],
    ["Home", "c", "a"],
    ["End", "a", "c"],
  ] as const)("%s desde %s abre %s y le pasa el foco", (key, from, to) => {
    expect(press(key, from)).toEqual({ opened: to, focused: KEYS.indexOf(to), prevented: true });
  });

  it("deja pasar el resto de las teclas", () => {
    expect(press("Tab", "a")).toEqual({ opened: null, focused: -1, prevented: false });
  });
});
