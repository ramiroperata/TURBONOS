import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDetailSelection, followHistory } from "@/lib/detailSelection";
import { goToPlace } from "@/lib/viewLocation";

/** Historial como el del navegador, en lo que usan estas funciones. */
function fakeWindow(start: string) {
  const entries = [{ url: new URL(start, "https://app.test"), state: null as unknown }];
  let at = 0;
  const listeners = new Set<() => void>();
  const go = (by: number) => {
    at += by;
    listeners.forEach((l) => l());
  };
  const resolve = (url?: string) => (url ? new URL(url, entries[at].url) : entries[at].url);
  return {
    entries,
    go,
    get location() {
      return entries[at].url;
    },
    history: {
      get state() {
        return entries[at].state;
      },
      pushState: (state: unknown, _: string, url?: string) => {
        entries.splice(at + 1, Infinity, { url: resolve(url), state });
        at += 1;
      },
      replaceState: (state: unknown, _: string, url?: string) => {
        entries[at] = { url: resolve(url), state };
      },
      back: () => go(-1),
    },
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  };
}

let win: ReturnType<typeof fakeWindow>;
beforeEach(() => {
  win = fakeWindow("/");
  vi.stubGlobal("window", win);
});
afterEach(() => vi.unstubAllGlobals());

const goTo = (search: string) => goToPlace(new URL(`https://app.test/${search}`));
/** Lo que se anota en el historial espera al final del clic. */
const afterClick = () => Promise.resolve();

describe("goToPlace", () => {
  it("cada vista y cada familia suman una entrada, en orden", () => {
    ["?view=macro", "?view=monitor&family=cer", "?view=volume"].forEach(goTo);
    expect(win.entries.map((e) => e.url.search)).toEqual(["", "?view=macro", "?view=monitor&family=cer", "?view=volume"]);
  });

  it("tocar la vista en la que ya se está no suma nada, aunque la URL no la nombre", () => {
    goTo("?view=monitor");
    goTo("?view=monitor&family=ALL");
    expect(win.entries).toHaveLength(1);
    goTo("?view=strategies");
    goTo("?view=strategies&strat=signals");
    expect(win.entries).toHaveLength(2);
  });
});

describe("la ficha en el historial", () => {
  it("abrirla suma una entrada y volver la cierra", async () => {
    const detail = createDetailSelection();
    followHistory(detail);
    detail.openBond("AL30");
    await afterClick();
    expect(win.entries).toHaveLength(2);
    win.go(-1);
    expect(detail.get().ticker).toBeNull();
    win.go(1);
    expect(detail.get().ticker).toBe("AL30");
  });

  it("cerrarla con la cruz retrocede, y no deja una entrada de más", async () => {
    const detail = createDetailSelection();
    followHistory(detail);
    detail.openBond("AL30");
    await afterClick();
    detail.closeBond();
    await afterClick();
    expect(window.history.state).toBeNull();
    expect(detail.get().ticker).toBeNull();
  });

  it("de una ficha a otra no suma entradas, tampoco del emisor a su bono", async () => {
    const detail = createDetailSelection();
    followHistory(detail);
    detail.openIssuer("YPF");
    await afterClick();
    detail.closeIssuer();
    detail.openBond("YMCXO");
    await afterClick();
    detail.openBond("AL30");
    await afterClick();
    expect(win.entries).toHaveLength(2);
    win.go(-1);
    expect(detail.get()).toEqual({ ticker: null, issuer: null });
  });

  it("si desde la ficha se pasa a otra vista, volver la abre de nuevo", async () => {
    const detail = createDetailSelection();
    followHistory(detail);
    detail.openIssuer("YPF");
    await afterClick();
    detail.closeIssuer();
    goTo("?view=equity");
    await afterClick();
    expect(win.location.search).toBe("?view=equity");
    win.go(-1);
    expect(detail.get().issuer).toBe("YPF");
  });
});
