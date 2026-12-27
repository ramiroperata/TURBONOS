import { afterEach, describe, expect, it, vi } from "vitest";
import { eventsSinceISO, loadCompanyEvents, parseCompanyEvents } from "@/lib/equity/companyEvents";

const heading = (text: string) => `<h4 class="panel-title"><a role="button" data-toggle="collapse" href="#c"><strong>${text}</strong></a></h4>`;
const row = (date: string, time: string, text: string, id: string) =>
  `<tr>\n<td>\n ${date}\n </td><td> ${time} </td><td>${text}</td><td>${id}</td>` +
  `<td style="width:50px"><a href="https://aif2.cnv.gov.ar/presentations/publicview/aa-${id}" target="_blank"><i>add</i></a></td><td></td></tr>`;
const HEAD = "<tr><th>FECHA</th><th>HORA</th><th>DESCRIPCIÓN</th><th>DOCUMENTO</th><th>VER</th></tr>";
const page = (facts: string, rest = "") => `<html>${heading("HECHOS RELEVANTES")}<table>${HEAD}${facts}</table>${rest}</html>`;

describe("novedades de una empresa en la CNV", () => {
  it("separa la clasificación del título y conserva el título como lo cargó la empresa", () => {
    const [event] = parseCompanyEvents(page(row("3 dic. 2026", "17:08", "INFORMACIÓN SOCIETARIA - BANCO X S.A. - DEMANDA COLECTIVA - HECHO RELEVANTE", "3599724")));
    expect(event).toEqual({
      id: "3599724",
      kind: "fact",
      date: "2026-12-03",
      time: "17:08",
      title: "BANCO X S.A. - DEMANDA COLECTIVA",
      category: "Societaria",
      url: "https://aif2.cnv.gov.ar/presentations/publicview/aa-3599724",
    });
  });

  it("un hecho sin título queda sin título: no se inventa", () => {
    const [bare, typed] = parseCompanyEvents(
      page(row("4 dic. 2026", "9:05", "HECHO RELEVANTE", "2") + row("3 dic. 2026", "", "INFORMACIÓN FINANCIERA - HECHO RELEVANTE", "1"))
    );
    expect(bare).toMatchObject({ title: null, category: null, time: "09:05" });
    expect(typed).toMatchObject({ title: null, category: "Financiera", time: null });
  });

  it("lee caracteres especiales y ofertas públicas de adquisición", () => {
    const events = parseCompanyEvents(
      page(
        row("2 dic. 2026", "10:00", "Compra de acciones de &#x27;A &amp; B&#x27; - HECHO RELEVANTE", "11") +
          row("1 dic. 2026", "10:00", "OBLIGATORIA TOTAL - OFERTA POR C S.A. - HECHO RELEVANTE OPA-OPV-DUVA", "10")
      )
    );
    expect(events.map((e) => [e.title, e.category])).toEqual([
      ["Compra de acciones de 'A & B'", null],
      ["OFERTA POR C S.A.", "Oferta pública de adquisición obligatoria"],
    ]);
  });

  it("suma dividendos y asambleas y deja afuera las demás secciones", () => {
    const rest =
      heading("Aviso de Pago de Dividendos") +
      row("5 may. 2026", "12:00", "TIPO PAGO: EN EFECTIVO - ORGANO DISTRIB.: ASAMBLEA - FEC. RESOLUC.: 16-04-2026", "21") +
      heading("Convocatoria") +
      row("6 mar. 2026", "12:00", "TIPO: ORDINARIA - FEC. CONVOC.: 05-03-2026", "22") +
      heading("Actas de Directorio") +
      row("7 mar. 2026", "12:00", "ACTA", "23");
    expect(parseCompanyEvents(page("", rest)).map((e) => [e.kind, e.title])).toEqual([
      ["dividend", "Aviso de pago de dividendos en efectivo, resuelto por la asamblea el 16/04/2026"],
      ["meeting", "Convocatoria a asamblea, resuelta el 05/03/2026"],
    ]);
  });

  it("ordena por fecha y hora, lo último primero", () => {
    const facts = row("1 dic. 2026", "9:00", "B - HECHO RELEVANTE", "2") + row("1 dic. 2026", "18:30", "A - HECHO RELEVANTE", "1") + row("2 dic. 2026", "8:00", "C - HECHO RELEVANTE", "3");
    expect(parseCompanyEvents(page(facts)).map((e) => e.title)).toEqual(["C", "A", "B"]);
  });

  it("una empresa sin novedades da una lista vacía; una página con otro formato, un error", () => {
    expect(parseCompanyEvents(page(""))).toEqual([]);
    expect(() => parseCompanyEvents("<html>En mantenimiento</html>")).toThrow(/hechos relevantes/);
  });

  it("mira un año hacia atrás, desde el primer día del mes", () => {
    expect(eventsSinceISO("2026-12-27")).toBe("2025-12-01");
    expect(eventsSinceISO("2027-01-01")).toBe("2026-01-01");
  });
});

describe("lectura con la CNV caída", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sin lectura previa no hay datos; con una, la muestra y avisa que es guardada", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const down = vi.fn(async () => new Response("", { status: 502 }));
    vi.stubGlobal("fetch", down);
    expect(await loadCompanyEvents("GGAL")).toBeNull();

    vi.stubGlobal("fetch", vi.fn(async () => new Response(page(row("1 dic. 2026", "9:00", "B - HECHO RELEVANTE", "2")))));
    expect(await loadCompanyEvents("GGAL")).toMatchObject({ isStored: false, events: [{ title: "B" }] });

    // Una página en mantenimiento con código 200 tampoco borra lo que había.
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>En mantenimiento</html>")));
    expect(await loadCompanyEvents("GGAL")).toMatchObject({ isStored: true, events: [{ title: "B" }] });
    expect(await loadCompanyEvents("AAPL")).toBeNull();
  });
});
