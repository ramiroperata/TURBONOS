"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import type { StatementSection } from "@/engine/equity/statementLines";
import { lineChangePct, linesWithData, PERIOD_GAPS, periodYearBefore, statementsCsv, type StatementMode, type Statements } from "@/engine/equity/statements";
import type { CompanyStatements } from "@/lib/equity/companyData";
import { useCompanyStatements } from "@/lib/equity/useCompany";
import { statementSheets } from "@/lib/equity/statementSheets";
import { triggerBlobDownload, triggerCsvDownload } from "@/lib/exportCsv";
import { formatDateAR } from "@/lib/format";
import { signedText } from "@/lib/macro/formatMacro";
import { writeXlsx, XLSX_TYPE } from "@/lib/xlsxWriter";
import type { EquityList } from "@/types/equity";
import { CardNote, MacroCard, Segmented, SignedNumber } from "../../macro/parts";
import { HowItWorks } from "../../macro/TrendBlock";
import { CARD, RetryNotice } from "../equityParts";
import { amountUnit, closeMonthText } from "./companyFormat";
import { LINK, SourceLink } from "./companyParts";

const MODES: ReadonlyArray<{ value: StatementMode; label: string }> = [
  { value: "ttm", label: "12 meses" },
  { value: "annual", label: "Anual" },
  { value: "quarter", label: "Trimestre" },
];
const SECTIONS: ReadonlyArray<{ value: StatementSection; label: string }> = [
  { value: "resultados", label: "Resultados" },
  { value: "balance", label: "Balance" },
  { value: "flujo", label: "Caja" },
];
const SHOWN_PERIODS = 6;

const NOTES: Record<Statements["template"], Record<StatementSection, string>> = {
  empresa: {
    resultados:
      "RECPAM: lo que ganó o perdió por la inflación sobre lo que tiene y debe en pesos. Si no hay renglón de depreciaciones, la empresa las incluye en el costo y los gastos. La planilla de la CNV no separa el resultado de asociadas: cada empresa lo pone en otros ingresos o en otros resultados.",
    balance: "La deuda es la que se usa en la valuación: si la planilla suma algo que no es deuda, esa parte va en otros pasivos.",
    flujo: "La planilla de la CNV informa la inversión en un solo total: no separa cuánto fue a bienes de uso.",
  },
  banco: {
    resultados: "RECPAM: lo que perdió por la inflación sobre lo que tiene en pesos, neto de lo que debe. Las comisiones pagadas y el cargo por incobrabilidad ya están descontados del ingreso operativo neto.",
    balance: "La planilla de la CNV junta en un renglón los pases, los derivados y otros títulos de deuda: no se puede saber cuánto es de títulos públicos.",
    flujo: "En un banco, el flujo de las operaciones incluye lo que entra y sale por depósitos y préstamos.",
  },
  sec: {
    resultados: "Con normas de EE.UU. Si falta un renglón, la empresa no lo publica aparte.",
    balance: "Las inversiones no corrientes no bajan la deuda neta.",
    flujo: "Lo que sale va en negativo.",
  },
};

const DOWNLOAD_BUTTON =
  "inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 text-[0.8125rem] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]";

/** Los estados se piden aparte del resto de la ficha: si no llegan, falta solo esta tarjeta. */
export function StatementsCard({ list, symbol, className }: { list: EquityList; symbol: string; className?: string }) {
  const { data, status, refresh } = useCompanyStatements(list, symbol);
  if (data) return <StatementsTable {...data} className={className} />;
  return (
    <div id="ficha-estados" className={className}>
      {status === "error" ? (
        <RetryNotice text={`No llegaron los estados contables de ${symbol}.`} onRetry={refresh} />
      ) : (
        <div role="status" className={`${CARD} h-96 p-4 motion-safe:animate-pulse`}>
          <span className="sr-only">Cargando los estados contables</span>
          <div className="h-5 w-56 rounded bg-[var(--surface-subtle)]" />
        </div>
      )}
    </div>
  );
}

/** Los estados contables completos. Cada columna es un cierre, el más nuevo primero. */
function StatementsTable({ statements, symbol, source, className }: CompanyStatements & { className?: string }) {
  const { template, periods, baseChangeISO, ipcMonth } = statements;
  // Después de un cambio de moneda los 12 meses mezclarían dos bases: arranca por el trimestre.
  const [mode, setMode] = useState<StatementMode>(periods.ttm.at(-1)?.gap ? "quarter" : "ttm");
  const [section, setSection] = useState<StatementSection>("resultados");
  const [showOldBase, setShowOldBase] = useState(false);

  const newest = periods.ttm.at(-1);
  if (!newest) return null;
  const base = showOldBase && baseChangeISO ? (newest.base === "USD" ? "ARS" : "USD") : newest.base;
  const inBase = periods[mode].filter((p) => p.base === base);
  const recent = inBase.slice(-SHOWN_PERIODS);
  // Un período sin resultados deja su columna, para que no parezca que los cierres son seguidos. Si falta en todos, no hay tabla.
  const shown = section === "balance" || recent.some((p) => !p.gap) ? [...recent].reverse() : [];
  const last = shown[0];
  const before = last ? periodYearBefore(periods[mode], last) : null;
  const lines = linesWithData(template, section, shown);
  const unit = amountUnit(base, base === "ARS" ? ipcMonth : null, shown.flatMap((p) => lines.map((l) => p.values[l.key] ?? null)));
  const changes = new Map(last ? lines.map(({ key }) => [key, lineChangePct(last, before, key)]) : []);
  const hasChanges = [...changes.values()].some((c) => c !== null);
  const gaps = [...new Set(recent.flatMap((p) => (p.gap && section !== "balance" ? [p.gap] : [])))];

  const downloadSheets = () => triggerBlobDownload(`${symbol}-estados.xlsx`, new Blob([writeXlsx(statementSheets(statements, symbol, source))], { type: XLSX_TYPE }));

  return (
    <MacroCard
      id="ficha-estados"
      title="Estados contables"
      note={
        <>
          En {unit.label}
          {last && (
            <>
              . <SourceLink href={last.url}>Balance al {formatDateAR(last.closeISO)}</SourceLink>
            </>
          )}
        </>
      }
      className={className}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented label="Estado" options={SECTIONS} value={section} onChange={setSection} />
        <Segmented label="Período" options={MODES} value={mode} onChange={setMode} />
        <button type="button" onClick={downloadSheets} className={DOWNLOAD_BUTTON}>
          <Download aria-hidden className="h-3.5 w-3.5" />
          Excel
        </button>
        <button type="button" onClick={() => triggerCsvDownload(`${symbol}-estados-${mode}.csv`, statementsCsv(statements, mode, symbol, source))} className={DOWNLOAD_BUTTON}>
          <Download aria-hidden className="h-3.5 w-3.5" />
          CSV
        </button>
      </div>
      {baseChangeISO && (
        <p className="mb-3 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
          Cambio de moneda funcional: desde el balance al {formatDateAR(baseChangeISO)} lleva sus cuentas en {newest.base === "USD" ? "dólares" : "pesos"} y los anteriores están en{" "}
          {newest.base === "USD" ? "pesos" : "dólares"}. No se comparan entre sí.{" "}
          <button type="button" onClick={() => setShowOldBase((v) => !v)} className={`cursor-pointer ${LINK}`}>
            {showOldBase ? "Ver los de ahora" : "Ver los anteriores"}
          </button>
        </p>
      )}
      {shown.length === 0 ? (
        <p className="py-6 text-[0.8125rem] text-[var(--ink-secondary)]">{gaps.map((g) => PERIOD_GAPS[g]).join(" ") || "Todavía no hay un período completo en esta moneda."}</p>
      ) : (
        <div tabIndex={0} role="region" aria-label="Estados contables, con desplazamiento horizontal" className="macro-scroll overflow-x-auto">
          <table className="w-full border-collapse text-[0.8125rem]">
            <caption className="sr-only">
              {SECTIONS.find((s) => s.value === section)!.label} de {symbol}, por cierre
            </caption>
            <thead>
              <tr className="border-b border-[var(--border-strong)] text-[var(--ink-secondary)]">
                <th scope="col" className="sticky left-0 z-10 min-w-40 bg-[var(--surface-panel)] py-2 pr-3 text-left font-medium @2xl:min-w-64">
                  {section === "balance" ? "Al cierre de" : mode === "ttm" ? "12 meses a" : mode === "annual" ? "Ejercicio a" : "Trimestre a"}
                </th>
                {shown.map((p, i) => (
                  <th key={p.closeISO} scope="col" className={`whitespace-nowrap py-2 pl-3 text-right font-medium ${i === 0 ? "text-[var(--ink-primary)]" : ""}`}>
                    {closeMonthText(p.closeISO)}
                  </th>
                ))}
                {hasChanges && (
                  <th scope="col" className="whitespace-nowrap py-2 pl-3 text-right font-medium">
                    Var. anual
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {lines.map(({ key, label, isTotal }) => {
                const change = changes.get(key) ?? null;
                return (
                  <tr key={key} className={isTotal ? "font-semibold" : undefined}>
                    <th scope="row" className={`sticky left-0 z-10 bg-[var(--surface-panel)] py-1.5 pr-3 text-left align-baseline text-[var(--ink-primary)] ${isTotal ? "font-semibold" : "font-normal"}`}>
                      {label}
                    </th>
                    {shown.map((p) => (
                      <td key={p.closeISO} className="whitespace-nowrap py-1.5 pl-3 text-right align-baseline font-mono tabular-nums text-[var(--ink-primary)]">
                        {p.values[key] == null ? "—" : unit.text(p.values[key])}
                      </td>
                    ))}
                    {hasChanges && (
                      <td className="whitespace-nowrap py-1.5 pl-3 text-right align-baseline font-mono font-normal tabular-nums">
                        {change === null ? "—" : Math.abs(change) >= 1000 ? <span className="font-sans text-xs text-[var(--ink-secondary)]">más de 10 veces</span> : isTotal && section === "resultados" && (last?.values[key] ?? 0) > 0 ? <SignedNumber value={change} decimals={1} suffix="%" /> : signedText(change, 1, "%")}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {shown.length > 0 && gaps.length > 0 && <CardNote>Con guion: {gaps.map((g) => PERIOD_GAPS[g].charAt(0).toLowerCase() + PERIOD_GAPS[g].slice(1)).join(" ")}</CardNote>}
      <HowItWorks>
        {mode === "quarter" &&
          base === "ARS" &&
          section !== "balance" &&
          "Trimestre: el acumulado menos el del trimestre anterior, llevado antes con el IPC a pesos del mismo mes. Sin ese paso, la inflación aparecería como crecimiento. "}
        {base === "ARS" && hasChanges && "Las variaciones son reales. "}
        {hasChanges ? "Var. anual: contra el mismo período de un año antes; en un costo, + es que creció. " : shown.length > 0 ? "Sin variación anual: el mismo período de un año antes no está o está en otra moneda. " : ""}
        {NOTES[template][section]}
      </HowItWorks>
    </MacroCard>
  );
}
