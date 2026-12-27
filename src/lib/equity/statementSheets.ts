import { statementsTable, type StatementMode, type Statements } from "@/engine/equity/statements";
import { NO_DATA } from "@/lib/portfolio/portfolioReport";
import type { Sheet, SheetCell } from "@/lib/xlsxWriter";

const SHEETS: ReadonlyArray<{ mode: StatementMode; name: string }> = [
  { mode: "ttm", name: "12 meses" },
  { mode: "annual", name: "Ejercicios" },
  { mode: "quarter", name: "Trimestres" },
];
/** Las filas de arriba, que dicen el cierre, el período, la moneda y la fuente. */
const HEAD_ROWS = 4;

/** Los estados contables en hojas de Excel: una por cada forma de medir el período. */
export const statementSheets = (statements: Statements, company: string, source: string): Sheet[] =>
  SHEETS.filter(({ mode }) => statements.periods[mode].length > 0).map(({ mode, name }) => {
    const rows = statementsTable(statements, mode, company, source);
    return {
      name,
      rows: rows.map((row, i) =>
        row.map((value, j): SheetCell => {
          if (i === 0) return { value: value ?? "", format: "header" };
          return { value: value ?? NO_DATA, format: typeof value === "number" ? "decimal" : j === 1 && i < HEAD_ROWS ? "bold" : "text" };
        })
      ),
      widths: rows[0].map((_, j) => (j === 0 ? 18 : j === 1 ? 40 : 26)),
      frozenRows: HEAD_ROWS,
    };
  });
