"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { FileSpreadsheet, FileText, Printer } from "lucide-react";
import { tagHoldings } from "@/engine/portfolio/allocation";
import { knownTotalArs } from "@/engine/portfolio/portfolioState";
import { triggerBlobDownload } from "@/lib/exportCsv";
import { formatDateAR, formatPct } from "@/lib/format";
import { allocationReference } from "@/lib/portfolio/allocationReference";
import { buildPortfolioReport, cellText, printableSections, reportFileName, type CellKind, type PortfolioReport } from "@/lib/portfolio/portfolioReport";
import { reportSheets } from "@/lib/portfolio/reportSheets";
import { writeXlsx } from "@/lib/xlsxWriter";
import { DialogFrame, PLAIN_BUTTON } from "./AssetForm";
import type { PortfolioTabProps } from "./context";
import { usePortfolio } from "./PortfolioProvider";
import { useTargetPlan } from "./TargetsCard";

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const isNumeric = (kind: CellKind) => kind !== "text" && kind !== "date";

/** El informe en papel: al imprimir es lo único que se ve (`.print-report` en globals.css). */
function PrintedReport({ report, onDone }: { report: PortfolioReport; onDone: () => void }) {
  useEffect(() => {
    // El navegador propone el título de la página como nombre del PDF.
    const title = document.title;
    document.title = reportFileName(report);
    window.addEventListener("afterprint", onDone);
    window.print();
    return () => {
      window.removeEventListener("afterprint", onDone);
      document.title = title;
    };
  }, [report, onDone]);

  return createPortal(
    <article className="print-report">
      <h1>{report.title}</h1>
      <dl>
        {report.facts.map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd>{cellText(f.value, f.kind)}</dd>
          </div>
        ))}
      </dl>
      {report.warnings.length > 0 && (
        <section>
          <h2>Para tener en cuenta</h2>
          <ul>
            {report.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </section>
      )}
      {printableSections(report).map((s) => (
        <section key={s.name}>
          <h2>{s.name}</h2>
          {s.note && <p>{s.note}</p>}
          <table>
            <thead>
              <tr>
                {s.columns.map((c) => (
                  <th key={c.header} scope="col" data-numeric={isNumeric(c.kind) || undefined}>
                    {c.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((value, j) => (
                    <td key={s.columns[j].header} data-numeric={isNumeric(s.columns[j].kind) || undefined}>
                      {cellText(value, s.columns[j].kind)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </article>,
    document.body
  );
}

/** Baja la cartera como planilla o como PDF, con la fecha de los precios y cuánto cubren. */
export function ReportButton({ book, v2, catalog, moneyMarketFunds, className }: Pick<PortfolioTabProps, "book" | "v2" | "catalog"> & { moneyMarketFunds: ReadonlySet<string>; className: string }) {
  const { state } = usePortfolio();
  const plan = useTargetPlan();
  const [isOpen, setIsOpen] = useState(false);
  const [printing, setPrinting] = useState<PortfolioReport | null>(null);
  const [stopPrinting] = useState(() => () => setPrinting(null));

  const build = () =>
    buildPortfolioReport({
      portfolioName: state.portfolios.find((p) => p.id === state.activeId)?.name ?? "Principal",
      accountName: state.accounts.find((a) => a.id === state.accountId)?.label ?? null,
      book,
      totalArs: knownTotalArs(v2.snapshot, book),
      coveragePct: v2.snapshot.quality.coveragePct,
      health: v2.health,
      isInvestedOnly: v2.cashMode === "invested_only",
      rows: tagHoldings(book.holdings, allocationReference(catalog, book.dateISO, moneyMarketFunds)),
      plan,
    });
  const downloadSheet = () => {
    const report = build();
    triggerBlobDownload(`${reportFileName(report)}.xlsx`, new Blob([writeXlsx(reportSheets(report))], { type: XLSX_TYPE }));
    setIsOpen(false);
  };
  const print = () => {
    setIsOpen(false);
    setPrinting(build());
  };

  const option = "flex w-full cursor-pointer items-start gap-3 rounded-lg border border-[var(--border-hairline)] p-3 text-left hover:bg-[var(--surface-subtle)]";
  return (
    <>
      <button id="pf-report" type="button" onClick={() => setIsOpen(true)} className={className}>
        <FileText aria-hidden className="h-4 w-4" />
        Informe
      </button>
      {isOpen && (
        <DialogFrame
          title="Bajar informe"
          note={`Precios al ${formatDateAR(book.dateISO)}. ${formatPct(v2.snapshot.quality.coveragePct, 0)} del valor tiene precio de mercado${book.withoutPrice.length > 0 ? `, sin contar ${book.withoutPrice.join(", ")}, que no tiene${book.withoutPrice.length === 1 ? "" : "n"} precio` : ""}.`}
          onClose={() => setIsOpen(false)}
          footer={
            <button type="button" onClick={() => setIsOpen(false)} className={PLAIN_BUTTON}>
              Cancelar
            </button>
          }
        >
          <div className="space-y-2">
            <button type="button" data-autofocus onClick={downloadSheet} className={option}>
              <FileSpreadsheet aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-[var(--brand-accent)]" />
              <span className="text-[0.8125rem]">
                <span className="block font-medium">Excel (.xlsx)</span>
                <span className="text-[var(--ink-secondary)]">Tenencias, composición y objetivos, una hoja por tabla.</span>
              </span>
            </button>
            <button type="button" onClick={print} className={option}>
              <Printer aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-[var(--brand-accent)]" />
              <span className="text-[0.8125rem]">
                <span className="block font-medium">PDF</span>
                <span className="text-[var(--ink-secondary)]">Se abre la ventana de imprimir: elegí «Guardar como PDF».</span>
              </span>
            </button>
          </div>
        </DialogFrame>
      )}
      {printing && <PrintedReport report={printing} onDone={stopPrinting} />}
    </>
  );
}
