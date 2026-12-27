"use client";

import { useState } from "react";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { IMPORT_SOURCES } from "@/lib/portfolio/importFile";
import { laterBatchOver } from "@/lib/portfolio/portfolioStore";
import type { ImportBatch } from "@/types/portfolioV2";
import { DialogFrame, PLAIN_BUTTON, PRIMARY_BUTTON } from "./AssetForm";
import { usePortfolio } from "./PortfolioProvider";
import { Card, DataTable } from "./ui";

const sourceName = (batch: ImportBatch): string => {
  if (batch.adapterId === "turbonos_template") return "Plantilla TURBONOS";
  return IMPORT_SOURCES.find((s) => s.adapterId === batch.adapterId && s.value !== "ppi")?.label ?? "Otro";
};
const dayOf = (instant: string): string => formatDateAR(new Date(Date.parse(instant) - 3 * 3_600_000).toISOString().slice(0, 10));
const PAGE = 10;

/** Los archivos importados. Cada uno se deshace entero: sus registros quedan anulados en el libro, no borrados. */
export function ImportHistory() {
  const { store, state } = usePortfolio();
  const [target, setTarget] = useState<ImportBatch | null>(null);
  const [visible, setVisible] = useState(PAGE);
  const batches = state.batches.filter((b) => b.adapterId !== "legacy_migration");
  if (batches.length === 0) return null;
  const accountName = (id: string) => state.accounts.find((a) => a.id === id)?.label ?? "";
  const blocker = target ? laterBatchOver(target.id, state.batches, state.events) : null;

  return (
    <Card id="cartera-importaciones" title="Archivos importados" note="Deshacer uno anula todo lo que trajo y vuelve a contar la tenencia que había reemplazado.">
      <DataTable
        caption="Archivos importados"
        rows={batches.slice(0, visible)}
        rowKey={(b) => b.id}
        columns={[
          { key: "fecha", header: "Importado", align: "left", cell: (b) => <span className="whitespace-nowrap font-mono tabular-nums">{dayOf(b.importedAt)}</span> },
          {
            key: "archivo",
            header: "Archivo",
            align: "left",
            cell: (b) => (
              <>
                <span className="break-all">{b.fileName}</span>
                <span className="block text-xs text-[var(--ink-secondary)]">
                  {[sourceName(b), state.accounts.length > 1 ? accountName(b.accountId) : "", b.revertedAt ? `deshecho el ${dayOf(b.revertedAt)}` : ""].filter(Boolean).join(" · ")}
                </span>
              </>
            ),
          },
          { key: "filas", header: "Filas", className: "max-sm:hidden", cell: (b) => formatNumberAR(b.rowCount, 0) },
          {
            key: "deshacer",
            header: <span className="sr-only">Deshacer</span>,
            cell: (b) =>
              b.revertedAt === null && (
                <button
                  type="button"
                  onClick={() => setTarget(b)}
                  aria-label={`Deshacer la importación de ${b.fileName}`}
                  className="cursor-pointer font-sans text-[0.8125rem] text-[var(--ink-secondary)] underline hover:text-[var(--signal-neg)]"
                >
                  Deshacer
                </button>
              ),
          },
        ]}
      />
      {batches.length > visible && (
        <button type="button" onClick={() => setVisible((n) => n + PAGE)} className={`${PLAIN_BUTTON} mt-3 self-start`}>
          Ver más
        </button>
      )}
      {target && (
        <DialogFrame
          title="Deshacer una importación"
          note={target.fileName}
          onClose={() => setTarget(null)}
          footer={
            <>
              <button type="button" data-autofocus="" onClick={() => setTarget(null)} className={PLAIN_BUTTON}>
                Cancelar
              </button>
              <button
                type="button"
                disabled={blocker !== null}
                onClick={() => {
                  void store.revertBatch(target.id);
                  setTarget(null);
                }}
                className={PRIMARY_BUTTON}
              >
                Deshacer
              </button>
            </>
          }
        >
          <p className="text-sm leading-snug">
            {blocker
              ? `Primero deshacé la importación de ${blocker.fileName}, que se hizo encima de esta.`
              : "Se anula todo lo que trajo el archivo, también lo que hayas corregido después. Queda a la vista en el libro, y el archivo se puede volver a importar."}
          </p>
        </DialogFrame>
      )}
    </Card>
  );
}
