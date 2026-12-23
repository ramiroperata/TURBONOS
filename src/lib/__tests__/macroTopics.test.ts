import { afterEach, describe, expect, it, vi } from "vitest";
import { MACRO_SECTIONS, MACRO_TOPICS, seriesRowId, topicOf } from "@/components/macro/sections";
import { leaveTopic, pushTopic, topicFromUrl } from "@/components/macro/topicLocation";
import { MACRO_CATALOG } from "@/data/macro/catalog";

/** Un historial de navegador mínimo: entradas con su estado y la posición actual. */
function fakeBrowser(start: string) {
  const entries: Array<{ url: string; state: unknown }> = [{ url: start, state: null }];
  let at = 0;
  const window = {
    get location() {
      const url = new URL(entries[at].url);
      return { href: url.href, search: url.search };
    },
    history: {
      get state() {
        return entries[at].state;
      },
      pushState(state: unknown, _: string, url: string) {
        entries.splice(at + 1);
        entries.push({ url, state });
        at += 1;
      },
      replaceState(state: unknown, _: string, url: string) {
        entries[at] = { url, state };
      },
      back() {
        at = Math.max(0, at - 1);
      },
    },
  };
  vi.stubGlobal("window", window);
  return { search: () => window.location.search, size: () => entries.length };
}

afterEach(() => vi.unstubAllGlobals());

describe("temas de la vista Macro", () => {
  it("cada tarjeta del buscador y cada serie abre un tema; el monitoreo general no es un tema", () => {
    expect(MACRO_SECTIONS.filter((s) => topicOf(s.id) === null).map((s) => s.id)).toEqual(["macro-general"]);
    expect(new Set(MACRO_SECTIONS.map((s) => s.topic).filter(Boolean))).toEqual(new Set(MACRO_TOPICS.map((t) => t.id)));
    expect(MACRO_CATALOG.every((def) => topicOf(seriesRowId(def.id)) === "series")).toBe(true);
    expect(topicOf("no-existe")).toBeNull();
  });

  it("lee el tema de la URL y descarta los que no existen", () => {
    expect(topicFromUrl(new URLSearchParams("view=macro&tema=inflacion"))).toBe("inflacion");
    expect(topicFromUrl(new URLSearchParams("view=macro&tema=otro"))).toBeNull();
    expect(topicFromUrl(new URLSearchParams("view=macro"))).toBeNull();
  });

  it("volver lleva al monitoreo general aunque se haya pasado de un tema a otro", () => {
    const browser = fakeBrowser("https://app.test/?view=macro");
    pushTopic("inflacion");
    pushTopic("comercio");
    expect(browser.search()).toBe("?view=macro&tema=comercio");
    expect(browser.size()).toBe(2);
    expect(leaveTopic()).toBe("historial");
    expect(browser.search()).toBe("?view=macro");
  });

  it("si se entró con el enlace de un tema, volver no sale de la app", () => {
    const browser = fakeBrowser("https://app.test/?view=macro&tema=riesgo");
    pushTopic("reservas");
    expect(leaveTopic()).toBe("url");
    expect(browser.search()).toBe("?view=macro");
    expect(browser.size()).toBe(1);
  });
});
