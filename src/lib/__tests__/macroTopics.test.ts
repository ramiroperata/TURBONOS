import { afterEach, describe, expect, it, vi } from "vitest";
import { MACRO_NAV, MACRO_SECTIONS, MACRO_TOPICS, seriesRowId, topicOf } from "@/components/macro/sections";
import { clearDeskParams, isDeskUrl, leaveDesk, pushDesk, readSelection, writeSelection } from "@/components/macro/deskLocation";
import { leaveTopic, pushTopic, topicFromUrl } from "@/components/macro/topicLocation";
import { FIRST_SELECTION, selectRow, type Drawable } from "@/engine/macro/desk";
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
  it("cada tarjeta del buscador y cada serie abre un tema; el monitoreo general y la pantalla de mesa no son temas", () => {
    expect(MACRO_SECTIONS.filter((s) => topicOf(s.id) === null).map((s) => s.id)).toEqual(["macro-general", "macro-mesa"]);
    expect(new Set(MACRO_SECTIONS.map((s) => s.topic).filter(Boolean))).toEqual(new Set(MACRO_TOPICS.map((t) => t.id)));
    expect(MACRO_CATALOG.every((def) => topicOf(seriesRowId(def.id)) === "series")).toBe(true);
    expect(topicOf("no-existe")).toBeNull();
  });

  it("lee el tema de la URL y descarta los que no existen", () => {
    expect(topicFromUrl(new URLSearchParams("view=macro&tema=inflacion"))).toEqual({ topic: "inflacion", card: null });
    expect(topicFromUrl(new URLSearchParams("view=macro&tema=otro"))).toBeNull();
    expect(topicFromUrl(new URLSearchParams("view=macro&tema=toString"))).toBeNull();
    expect(topicFromUrl(new URLSearchParams("view=macro"))).toBeNull();
  });

  it("los enlaces de los temas que se juntaron con otro abren la misma tarjeta", () => {
    for (const old of ["comercio", "global"]) {
      const { topic, card } = topicFromUrl(new URLSearchParams(`view=macro&tema=${old}`))!;
      expect(topicOf(card!), old).toBe(topic);
    }
  });

  it("la tira tiene todos los temas menos las series, con los bonos afectados al lado de la agenda", () => {
    expect(MACRO_NAV).toHaveLength(11);
    expect(MACRO_NAV.slice(0, 2).map((t) => t.label)).toEqual(["Agenda", "Bonos afectados"]);
    expect(MACRO_TOPICS.filter((t) => !t.inNav).map((t) => t.id)).toEqual(["series"]);
  });

  it("volver lleva al monitoreo general aunque se haya pasado de un tema a otro", () => {
    const browser = fakeBrowser("https://app.test/?view=macro");
    pushTopic("inflacion");
    pushTopic("actividad");
    expect(browser.search()).toBe("?view=macro&tema=actividad");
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

describe("pantalla de mesa en la URL", () => {
  const rows = [
    { id: "ccl", frequency: "D" },
    { id: "riesgo", frequency: "D" },
    { id: "inflacion", frequency: "M" },
    { id: "nucleo", frequency: "M" },
  ] as unknown as readonly Drawable[];
  const read = (search: string) => readSelection(new URLSearchParams(search), rows);

  it("el enlace guarda el renglón, con qué se compara y el período", () => {
    const browser = fakeBrowser("https://app.test/?view=macro");
    pushDesk();
    const selection = { row: "inflacion", versus: "nucleo", months: 24 } as const;
    writeSelection(selection);
    expect(isDeskUrl(new URLSearchParams(browser.search()))).toBe(true);
    expect(read(browser.search())).toEqual(selection);
    // Elegir otro renglón no suma entradas: "atrás" sale de la pantalla de una vez.
    writeSelection({ row: "riesgo", versus: null, months: 3 });
    expect(read(browser.search())).toEqual({ row: "riesgo", versus: null, months: 3 });
    expect(browser.size()).toBe(2);
  });

  it("ignora lo que no existe y ajusta el período a lo que tiene el renglón", () => {
    expect(read("mesa=1")).toEqual(FIRST_SELECTION);
    expect(read("mesa=1&serie=otra&vs=riesgo&rango=3")).toEqual(FIRST_SELECTION);
    expect(read("mesa=1&serie=riesgo&vs=riesgo&rango=hola")).toEqual({ row: "riesgo", versus: null, months: 12 });
    expect(read("mesa=1&serie=inflacion&vs=otra&rango=1")).toEqual({ row: "inflacion", versus: null, months: 12 });
  });

  it("un tema abierto desde la mesa vuelve a la mesa, y cerrarla vuelve al monitoreo general", () => {
    const browser = fakeBrowser("https://app.test/?view=macro");
    pushDesk();
    writeSelection({ row: "riesgo", versus: null, months: 6 });
    pushTopic("riesgo");
    expect(leaveTopic()).toBe("historial");
    expect(browser.search()).toBe("?view=macro&mesa=1&serie=riesgo&rango=6");
    expect(leaveDesk()).toBe("historial");
    expect(browser.search()).toBe("?view=macro");
  });

  it("si se entró con el enlace, cerrarla no sale de la app", () => {
    const browser = fakeBrowser("https://app.test/?view=macro&mesa=1&serie=ccl&vs=riesgo&rango=6");
    expect(leaveDesk()).toBe("url");
    expect(browser.search()).toBe("?view=macro");
    const params = new URLSearchParams("view=monitor&mesa=1&serie=ccl&vs=riesgo&rango=6");
    clearDeskParams(params);
    expect(params.toString()).toBe("view=monitor");
  });

  it("al pasar de un dato diario a uno mensual cambia el período, y entre dos iguales lo conserva", () => {
    const from = { row: "ccl", versus: "riesgo", months: 3 } as const;
    expect(selectRow(rows, from, "riesgo")).toEqual({ row: "riesgo", versus: null, months: 3 });
    expect(selectRow(rows, from, "inflacion")).toEqual({ row: "inflacion", versus: "nucleo", months: 24 });
  });
});
