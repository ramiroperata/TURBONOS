"use client";

import { Fragment, useState } from "react";
import { ChevronRight } from "lucide-react";
import { IMPACT_FACTORS, type BondImpactRow, type FamilyImpact, type Impact, type ImpactFactor } from "@/engine/macro/bondImpact";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import { signedText } from "@/lib/macro/formatMacro";

export const FACTOR_LABEL: Record<ImpactFactor, { short: string; long: string }> = {
  ipc: { short: "IPC", long: "Inflación" },
  dolar: { short: "Dólar", long: "Dólar oficial" },
  tasa: { short: "Tasa", long: "Tasa en pesos" },
  riesgo: { short: "Riesgo", long: "Riesgo país" },
};

const DECIMALS = 2;
/** Un movimiento que redondea a cero va apagado: ahí el dato no hace nada. */
const isFlat = (value: number) => Math.abs(value) < 0.5 / 10 ** DECIMALS;

/** Fondo verde o rojo, más fuerte cuanto más grande. El signo y el número van siempre escritos. */
export function heatStyle(value: number, scale: number): React.CSSProperties | undefined {
  if (isFlat(value) || !(scale > 0)) return undefined;
  const strength = Math.round(8 + 34 * Math.min(1, Math.sqrt(Math.abs(value) / scale)));
  return { backgroundColor: `color-mix(in srgb, var(${value > 0 ? "--signal-pos" : "--signal-neg"}) ${strength}%, transparent)` };
}

export function ImpactCell({ value, scale, strong = false, dense = false }: { value: number; scale: number; strong?: boolean; dense?: boolean }) {
  return (
    <td className="p-px">
      <span
        style={heatStyle(value, scale)}
        className={`block rounded-[4px] ${dense ? "py-0.5" : "py-1.5"} text-center font-mono text-xs tabular-nums @xl:text-[0.8125rem] ${
          isFlat(value) ? "text-[var(--ink-muted)]" : "text-[var(--ink-primary)]"
        } ${strong ? "font-semibold" : ""}`}
      >
        {isFlat(value) ? "0" : signedText(value, DECIMALS)}
      </span>
    </td>
  );
}

/** El movimiento más grande de la tabla: contra él se gradúa el color. */
export const scaleOf = (families: readonly FamilyImpact[]) =>
  Math.max(0, ...families.flatMap((f) => [f, ...f.rows]).flatMap((r) => [...IMPACT_FACTORS.map((k) => Math.abs(r.byFactor[k])), Math.abs(r.total)]));

const TH = "pb-1.5 text-center text-xs font-medium text-[var(--ink-secondary)]";

const Cells = ({ impact, scale, strong }: { impact: Impact; scale: number; strong?: boolean }) => (
  <>
    {IMPACT_FACTORS.map((f) => (
      <ImpactCell key={f} value={impact.byFactor[f]} scale={scale} strong={strong} />
    ))}
    <ImpactCell value={impact.total} scale={scale} strong />
  </>
);

/** Datos del bono debajo del ticker. En el celular va lo corto: el vencimiento ya lo dice el ticker. */
function BondFacts({ row, isCer }: { row: BondImpactRow; isCer: boolean }) {
  const duration = row.modifiedDuration === null ? null : `DM ${formatNumberAR(row.modifiedDuration, 2)}`;
  const lastIpc = row.lastIpcMonth ? formatMonthLabel(row.lastIpcMonth) : null;
  const join = (parts: Array<string | null>) => parts.filter(Boolean).join(" · ");
  return (
    <>
      <span className="@2xl:hidden">
        <span className="block">{duration}</span>
        {row.putDate && <span className="block">al put</span>}
        {isCer && <span className="block">{lastIpc ? `IPC a ${lastIpc}` : "CER fijado"}</span>}
      </span>
      <span className="hidden @2xl:block">
        {join([row.putDate ? `put ${formatDateAR(row.putDate)}` : formatDateAR(row.maturityDate), duration, lastIpc ? `toma hasta el IPC de ${lastIpc}` : isCer ? "CER ya fijado" : null])}
      </span>
    </>
  );
}

/** Familias por factor. Cada familia se abre para ver sus bonos. */
export function ImpactTable({ families }: { families: readonly FamilyImpact[] }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const scale = scaleOf(families);
  const allOpen = families.every((f) => open.has(f.id));
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <>
      <table className="w-full table-fixed border-collapse">
        <caption className="sr-only">Cambio de precio en % de cada familia de bonos por cada movimiento y con todos juntos</caption>
        <colgroup>
          <col className="w-[29%] @2xl:w-[34%]" />
        </colgroup>
        <thead>
          <tr className="border-b border-[var(--border-strong)]">
            <th scope="col" className={`${TH} text-left`}>
              <span className="@xl:hidden">En %</span>
              <span className="hidden @xl:inline">Cambio de precio, en %</span>
            </th>
            {IMPACT_FACTORS.map((f) => (
              <th key={f} scope="col" className={TH}>
                <span className="@xl:hidden">{FACTOR_LABEL[f].short}</span>
                <span className="hidden @xl:inline">{FACTOR_LABEL[f].long}</span>
              </th>
            ))}
            <th scope="col" className={TH}>
              <span className="@xl:hidden">Todo</span>
              <span className="hidden @xl:inline">Todo junto</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {families.map((family) => {
            const isOpen = open.has(family.id);
            return (
              <Fragment key={family.id}>
                <tr>
                  <th scope="row" className="py-px pr-1 text-left font-normal">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => toggle(family.id)}
                      className="flex min-h-9 w-full cursor-pointer items-center gap-1 text-left text-[0.8125rem] leading-tight text-[var(--ink-primary)]"
                    >
                      <ChevronRight
                        aria-hidden
                        className={`h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)] transition-transform ${isOpen ? "rotate-90" : ""}`}
                      />
                      <span className="min-w-0">
                        {family.label}
                        <span className="hidden text-[var(--ink-secondary)] @2xl:inline"> · {family.rows.length === 1 ? "1 bono" : `promedio de ${family.rows.length}`}</span>
                      </span>
                    </button>
                  </th>
                  <Cells impact={family} scale={scale} />
                </tr>
                {isOpen &&
                  family.rows.map((row) => (
                    <tr key={row.ticker} className="bg-[var(--surface-subtle)]">
                      <th scope="row" className="py-1 pl-[18px] pr-1 text-left align-middle font-normal">
                        <span className="block font-mono text-xs text-[var(--ink-primary)] @xl:text-[0.8125rem]">{row.ticker}</span>
                        <span className="block text-[11px] leading-tight text-[var(--ink-secondary)]">
                          <BondFacts row={row} isCer={family.id === "cer" || family.id === "dual-cer"} />
                        </span>
                      </th>
                      <Cells impact={row} scale={scale} />
                    </tr>
                  ))}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      <button
        type="button"
        onClick={() => setOpen(allOpen ? new Set() : new Set(families.map((f) => f.id)))}
        className="mt-2 inline-flex min-h-8 cursor-pointer items-center self-start text-[0.8125rem] text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
      >
        {allOpen ? "Cerrar los bonos" : "Ver todos los bonos"}
      </button>
    </>
  );
}
