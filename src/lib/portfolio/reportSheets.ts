import { NO_DATA, type CellKind, type CellValue, type PortfolioReport } from "@/lib/portfolio/portfolioReport";
import type { Sheet, SheetCell, SheetFormat } from "@/lib/xlsxWriter";

const FORMAT: Record<CellKind, SheetFormat> = { text: "text", ars: "integer", usd: "integer", number: "decimal", pct: "pct", date: "date" };
const text = (value: string, format: SheetFormat = "text"): SheetCell => ({ value, format });
const cell = (value: CellValue, kind: CellKind): SheetCell =>
  value === null ? text(NO_DATA) : { value, format: typeof value === "number" || kind === "date" ? FORMAT[kind] : "text" };

const MIN_WIDTH = 12;
const MAX_WIDTH = 44;

/** El informe en hojas: la primera con el resumen y los avisos, y una por cada tabla. */
export function reportSheets(report: PortfolioReport): Sheet[] {
  const cut = report.facts.filter((f) => f.kind === "date" || f.kind === "pct");
  return [
    {
      name: "Resumen",
      widths: [34, 24],
      rows: [
        [text(report.title, "title")],
        [],
        ...report.facts.map((f) => [text(f.label), cell(f.value, f.kind)]),
        ...(report.warnings.length > 0 ? [[], [text("Para tener en cuenta", "bold")], ...report.warnings.map((w) => [text(w)])] : []),
      ],
    },
    ...report.sections.map((s): Sheet => ({
      name: s.name,
      // Cada hoja dice de cuándo es y cuánto cubre, por si se copia suelta.
      rows: [
        cut.flatMap((f) => [text(f.label, "bold"), cell(f.value, f.kind)]),
        [text(s.note ?? "")],
        s.columns.map((c) => text(c.header, "header")),
        ...s.rows.map((row) => row.map((value, i) => cell(value, s.columns[i].kind))),
      ],
      frozenRows: 3,
      widths: s.columns.map((c, i) =>
        c.kind === "text" ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, ...s.rows.map((r) => String(r[i] ?? "").length + 2))) : MIN_WIDTH + 4
      ),
    })),
  ];
}
