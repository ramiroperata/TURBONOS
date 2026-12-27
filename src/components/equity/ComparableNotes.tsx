import type { ComparableRow, ComparablesResponse } from "@/engine/equity/comparables";
import { monthYear } from "./company/companyFormat";
import { SourceLink } from "./company/companyParts";
import { keepAmounts } from "./comparablesSpec";

/** Las notas de las empresas que se ven en una tabla, con el mismo número que llevan en su fila. */
export function CompanyNotes({ rows, numbers }: { rows: readonly ComparableRow[]; numbers: ReadonlyMap<string, number> }) {
  const noted = rows.flatMap(({ symbol, note }) => (note ? [{ symbol, note, number: numbers.get(symbol)! }] : [])).sort((a, b) => a.number - b.number);
  if (noted.length === 0) return null;
  return (
    <ol className={`gap-x-8 space-y-1 px-3 pt-2.5 text-xs leading-snug text-[var(--ink-secondary)] ${noted.length > 1 ? "@min-[62rem]:columns-2" : ""}`}>
      {noted.map(({ symbol, note, number }) => (
        <li key={symbol} className="flex break-inside-avoid gap-1.5">
          <span className="min-w-3 shrink-0 font-semibold tabular-nums text-[var(--ink-primary)]">{number}</span>
          <span>
            <span className="font-mono font-semibold text-[var(--ink-primary)]">{symbol}</span>. {keepAmounts(note.text)} <span className="text-[0.6875rem]">[{note.source}.]</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** La mora es de otra fuente, de otro mes y del banco solo: no es de la misma cuenta que las demás columnas. */
export function BankNote({ bankSystem, href }: { bankSystem: ComparablesResponse["bankSystem"]; href: string }) {
  return (
    <p className="px-3 pt-2 text-xs leading-snug text-[var(--ink-secondary)]">
      Mora y previsiones: del banco solo, según el <SourceLink href={href}>BCRA</SourceLink>
      {bankSystem && `, a ${monthYear(bankSystem.month)}`}. El resto sale del balance de la sociedad que cotiza.
    </p>
  );
}
