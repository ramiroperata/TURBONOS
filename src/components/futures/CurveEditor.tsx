"use client";

import { useMemo, useState } from "react";
import { ClipboardPaste, RotateCcw } from "lucide-react";
import { pct, rateText } from "@/components/futures/futuresParts";
import { CardNote, DataTable, HowItWorks, MacroCard } from "@/components/macro/parts";
import { NumericInput } from "@/components/NumericInput";
import { Overlay, OverlayClose } from "@/components/Overlay";
import type { FuturesCurve } from "@/engine/futures/curve";
import { ratesFromRatio } from "@/engine/futures/rateConversion";
import { parsePastedRofexCurve } from "@/engine/syntheticsEngine";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import type { RofexApiResponse, RofexCurvePoint, SyntheticsRofexOverrides } from "@/types/turbonos";

const BUTTON =
  "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] font-medium text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-50";

/** Los precios de A3 con los que se calcula, para probar otros o pegar los de una pantalla propia. */
export function CurveEditor({
  data,
  curve,
  spot,
  overrides,
  hasOverrides,
  onUpdate,
  onReset,
}: {
  data: RofexApiResponse;
  /** La curva con los cambios puestos. */
  curve: FuturesCurve;
  spot: { value: number; date: string; isOverridden: boolean };
  overrides: SyntheticsRofexOverrides;
  hasOverrides: boolean;
  onUpdate: (next: SyntheticsRofexOverrides) => void;
  onReset: () => void;
}) {
  const [isPasteOpen, setIsPasteOpen] = useState(false);
  return (
    <MacroCard
      id="futuros-curva-editable"
      title="Precios de los futuros"
      note={`Ajuste del ${formatDateAR(data.futuresDate)}. A3 Mercados. Se pueden cambiar para probar otros.`}
      controls={
        <div className="flex flex-wrap gap-2">
          <button id="btn-paste-rofex" type="button" onClick={() => setIsPasteOpen(true)} className={BUTTON}>
            <ClipboardPaste aria-hidden className="h-3.5 w-3.5" />
            Pegar de Excel
          </button>
          <button id="btn-reset-rofex" type="button" onClick={onReset} disabled={!hasOverrides} className={BUTTON}>
            <RotateCcw aria-hidden className="h-3.5 w-3.5" />
            Volver a los de A3
          </button>
        </div>
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-2 text-[0.8125rem] text-[var(--ink-secondary)]">
        <label htmlFor="synth-spot-a3500">Dólar A3500{spot.isOverridden ? ", cambiado" : ` del ${formatDateAR(spot.date)}`}</label>
        <div className="w-28">
          <NumericInput
            id="synth-spot-a3500"
            value={spot.value}
            min={100}
            max={100_000}
            decimals={2}
            comma
            highlighted={spot.isOverridden}
            highlightTone="custom"
            onChange={(value) => value !== undefined && onUpdate({ ...overrides, spotA3500: value })}
            className="px-2 py-1 text-right"
          />
        </div>
      </div>
      <DataTable<RofexCurvePoint>
        caption="Precio de cada contrato, editable, con su tasa implícita"
        rows={curve.points}
        rowKey={(p) => p.symbol}
        columns={[
          { key: "contrato", header: "Contrato", align: "left", className: "whitespace-nowrap", cell: (p) => p.label },
          { key: "vence", header: "Vence", className: "hidden sm:table-cell", cell: (p) => formatDateAR(p.maturityDate) },
          {
            key: "precio",
            header: "Precio",
            cell: (p) => (
              <span className="ml-auto block w-24">
                <NumericInput
                  id={`rofex-price-${p.symbol.replace("/", "-")}`}
                  value={p.midPrice}
                  decimals={2}
                  comma
                  min={100}
                  max={1_000_000}
                  highlighted={p.isOverridden}
                  highlightTone="custom"
                  ariaLabel={`Precio de ${p.label}`}
                  onChange={(value) => value !== undefined && onUpdate({ ...overrides, pricesBySymbol: { ...overrides.pricesBySymbol, [p.symbol]: value } })}
                  className="px-1.5 py-0.5 text-right"
                />
              </span>
            ),
          },
          { key: "directa", header: "Sobre A3500", cell: (p) => pct(p.directDevalPct) },
          { key: "tna", header: "TNA", cell: (p) => rateText(ratesFromRatio(p.midPrice / curve.spot, p.days), "tnaPct") },
        ]}
      />
      {hasOverrides && <CardNote>Hay precios cambiados a mano: no son los de A3. También mueven la devaluación implícita del resto de la app.</CardNote>}
      <HowItWorks>
        <p>Los cambios se guardan en este navegador. No tocan las secciones Contratos ni Pases, que siguen con los ajustes de A3.</p>
      </HowItWorks>
      {isPasteOpen && <PasteDialog data={data} overrides={overrides} onUpdate={onUpdate} onClose={() => setIsPasteOpen(false)} />}
    </MacroCard>
  );
}

function PasteDialog({
  data,
  overrides,
  onUpdate,
  onClose,
}: {
  data: RofexApiResponse;
  overrides: SyntheticsRofexOverrides;
  onUpdate: (next: SyntheticsRofexOverrides) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  // Un mes sin año es del año que viene: la mayoría de los contratos vigentes.
  const parsed = useMemo(() => parsePastedRofexCurve(text, Number(data.futuresDate.slice(0, 4)) + 1), [text, data.futuresDate]);
  const apply = () => {
    const listed = new Set(data.futures.map((f) => f.symbol.trim().toUpperCase()));
    const prices = { ...overrides.pricesBySymbol };
    const extras = new Map((overrides.extraFutures ?? []).map((f) => [f.symbol.toUpperCase(), f]));
    for (const f of parsed) {
      const symbol = f.symbol.toUpperCase();
      if (listed.has(symbol)) prices[symbol] = f.settlement;
      else extras.set(symbol, f);
    }
    onUpdate({ ...overrides, pricesBySymbol: prices, extraFutures: extras.size > 0 ? [...extras.values()] : undefined });
    onClose();
  };
  return (
    <Overlay kind="modal" id="modal-paste-rofex" label="Pegar precios de futuros" onClose={onClose} closeOnBackdrop={false} widthClass="max-w-lg" className="gap-4 overflow-y-auto p-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-[0.9375rem] font-semibold text-[var(--ink-primary)]">Pegar precios de futuros</h3>
          <p className="mt-0.5 text-[0.8125rem] text-[var(--ink-secondary)]">Un contrato por renglón: el mes y el precio, desde Excel o Matriz.</p>
        </div>
        <OverlayClose label="Cerrar" />
      </div>
      <textarea
        id="textarea-paste-rofex"
        aria-label="Contratos y precios"
        rows={7}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={"DLR/ENE27\t1.670,50\nDLR/FEB27\t1.705,00\nMAR27\t1742,50"}
        className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-3 font-mono text-xs text-[var(--ink-primary)] focus:border-[var(--brand-accent)] focus:outline-none"
      />
      <p aria-live="polite" className="text-[0.8125rem] text-[var(--ink-secondary)]">
        {parsed.length === 0 ? "Todavía no se reconoce ningún contrato." : parsed.map((p) => `${p.symbol.replace("DLR/", "")}: ${formatNumberAR(p.settlement, 2)}`).join(" · ")}
      </p>
      <div className="flex justify-end">
        <button
          id="btn-apply-pasted-rofex"
          type="button"
          disabled={parsed.length === 0}
          onClick={apply}
          className="accent-solid min-h-9 cursor-pointer rounded-lg px-4 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50"
        >
          Usar {parsed.length === 1 ? "este precio" : `estos ${parsed.length || ""} precios`.replace("  ", " ")}
        </button>
      </div>
    </Overlay>
  );
}
