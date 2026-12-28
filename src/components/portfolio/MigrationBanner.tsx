"use client";

import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { formatDateAR, formatMoney, formatNumberAR } from "@/lib/format";
import { parsePortfolioAssets, readRawPortfolioAssets } from "@/lib/portfolio/assetsStorage";
import { compareMigration, type MigrationRow } from "@/lib/portfolio/migrationReview";
import { backupFileName, serializeBackup } from "@/lib/portfolioBackup";
import { downloadJson } from "@/lib/downloadJson";
import { parsePortfolio, parsePortfolioTrades, readRawPortfolio, readRawPortfolioTrades } from "@/lib/storage";
import type { BookHolding, PriceAdjustment } from "@/types/portfolio";
import { DialogFrame, PLAIN_BUTTON, PRIMARY_BUTTON } from "./AssetForm";
import { usePortfolio } from "./PortfolioProvider";
import { DataTable } from "./ui";

const readLegacy = () => ({
  positions: parsePortfolio(readRawPortfolio()),
  trades: parsePortfolioTrades(readRawPortfolioTrades()),
  assets: parsePortfolioAssets(readRawPortfolioAssets()),
});

/** Aviso de que la cartera de antes se pasó al libro nuevo. No bloquea: lo viejo sigue guardado hasta confirmar. */
export function MigrationBanner({ holdings, splits }: { holdings: readonly BookHolding[]; splits: readonly PriceAdjustment[] }) {
  const { state } = usePortfolio();
  const [isOpen, setIsOpen] = useState(false);
  if (!state.migration) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-panel)] px-3 py-2 text-[0.8125rem] text-[var(--ink-primary)]">
      <span>
        <strong className="font-semibold">Tu cartera pasó al libro nuevo:</strong> {formatNumberAR(state.migration.eventCount, 0)}{" "}
        {state.migration.eventCount === 1 ? "registro" : "registros"}
        {state.migration.warnings.length > 0 && `, con ${state.migration.warnings.length} ${state.migration.warnings.length === 1 ? "aviso" : "avisos"}`}. Lo anterior sigue
        guardado hasta que confirmes que coincide.
      </span>
      <button type="button" onClick={() => setIsOpen(true)} className={PLAIN_BUTTON}>
        Revisar
      </button>
      {isOpen && <ReviewDialog holdings={holdings} splits={splits} onClose={() => setIsOpen(false)} />}
    </div>
  );
}

function ReviewDialog({ holdings, splits, onClose }: { holdings: readonly BookHolding[]; splits: readonly PriceAdjustment[]; onClose: () => void }) {
  const { store, state } = usePortfolio();
  const { migration } = state;
  const [isChecked, setIsChecked] = useState(false);
  const isShown = migration?.portfolioId === state.activeId;
  const rows = useMemo(() => (isShown ? compareMigration(readLegacy(), state.events, splits) : []), [isShown, state.events, splits]);
  if (!migration) return null;
  const { backup } = migration;
  const differing = rows.filter((r) => !r.matches);
  // Con el mismo precio de hoy de los dos lados: lo que se compara es la cantidad.
  const priceOf = new Map(
    holdings.filter((h) => h.holdingClass !== "cash" && h.quantity > 0 && h.price !== null).map((h) => [h.species ? `${h.symbol}|${h.species}` : `${h.holdingClass}|${h.symbol}`, h.valueArs / h.quantity])
  );
  const totalOf = (pick: (r: MigrationRow) => number) => rows.reduce((s, r) => s + pick(r) * r.unitsToday * (priceOf.get(r.key) ?? 0), 0);
  const quantity = (v: number) => formatNumberAR(v, Number.isInteger(v) ? 0 : 2);

  return (
    <DialogFrame
      title="Revisar el paso al libro nuevo"
      note="Compará lo que tenías con lo que quedó. Nada de lo anterior se borra hasta que lo confirmes."
      onClose={onClose}
      footer={
        <>
          {backup && (
            <button type="button" onClick={() => downloadJson(backupFileName(backup), serializeBackup(backup))} className={`${PLAIN_BUTTON} mr-auto`}>
              <Download aria-hidden className="h-4 w-4" />
              Bajar la copia de antes
            </button>
          )}
          <button type="button" onClick={onClose} className={PLAIN_BUTTON}>
            Más tarde
          </button>
          <button
            type="button"
            disabled={!isChecked || !isShown || state.isSessionOnly}
            onClick={() => {
              void store.confirmMigration();
              onClose();
            }}
            className={PRIMARY_BUTTON}
          >
            Confirmar y limpiar lo anterior
          </button>
        </>
      }
    >
      {!isShown ? (
        <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
          Lo que se pasó está en otra cartera.{" "}
          <button type="button" onClick={() => void store.selectPortfolio(migration.portfolioId)} className="cursor-pointer underline underline-offset-4">
            Verla para comparar
          </button>
        </p>
      ) : (
        <>
          <p className={`text-[0.8125rem] ${differing.length > 0 ? "text-[var(--signal-neg)]" : "text-[var(--ink-primary)]"}`}>
            {differing.length > 0
              ? `${differing.length} de ${rows.length} no ${differing.length === 1 ? "coincide" : "coinciden"}: ${differing.map((r) => r.label).join(", ")}.`
              : `Las ${rows.length} cantidades coinciden.`}
          </p>
          <div className="macro-scroll mt-2 max-h-72 overflow-y-auto">
            <DataTable
              caption="Cantidades antes y después del paso al libro nuevo"
              rows={rows}
              rowKey={(r) => r.key}
              columns={[
                { key: "activo", header: "Activo", align: "left", cell: (r) => r.label },
                { key: "antes", header: "Antes", cell: (r) => quantity(r.before) },
                { key: "ahora", header: "Ahora", cell: (r) => <span className={r.matches ? "" : "text-[var(--signal-neg)]"}>{quantity(r.after)}</span> },
              ]}
            />
          </div>
          {priceOf.size > 0 && (
            <p className="mt-2 text-[0.8125rem] text-[var(--ink-primary)]">
              Activos con precio, a valores de hoy: antes <strong className="tabular-nums">{formatMoney(totalOf((r) => r.before), "ARS", false, 0)}</strong>, ahora{" "}
              <strong className="tabular-nums">{formatMoney(totalOf((r) => r.after), "ARS", false, 0)}</strong>.
            </p>
          )}
          <p className="mt-1 text-xs leading-snug text-[var(--ink-secondary)]">
            La caja se mide distinto: ahora cada compra la baja y cada venta o cobro la sube. Si faltan los depósitos, queda negativa hasta que los cargues.
          </p>
          {migration.warnings.length > 0 && (
            <div className="mt-3 rounded-lg border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-3 py-2 text-[0.8125rem]">
              <h3 className="font-semibold">Para mirar</h3>
              <ul className="macro-scroll mt-1 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-4">
                {migration.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          <label className="mt-3 flex cursor-pointer items-start gap-2 text-[0.8125rem]">
            <input type="checkbox" checked={isChecked} onChange={(e) => setIsChecked(e.target.checked)} className="mt-0.5 accent-[var(--brand-accent)]" />
            Comparé las cantidades y los totales{backup ? ` con mi cartera del ${formatDateAR(backup.exportedAt.slice(0, 10))}` : ""} y coinciden.
          </label>
        </>
      )}
    </DialogFrame>
  );
}
