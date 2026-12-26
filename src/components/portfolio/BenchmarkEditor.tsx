"use client";

import { useState } from "react";
import { Pencil, Plus, Trash2, X } from "lucide-react";
import { DESK_BUTTON } from "@/components/macro/CopyButton";
import { NumericInput } from "@/components/NumericInput";
import { formatNumberAR } from "@/lib/format";
import { MAX_BENCHMARK_NAME, MAX_BENCHMARKS, MAX_COMPONENTS, refId, sanitizeBenchmark } from "@/lib/portfolio/benchmarksStorage";
import type { Benchmark, BenchmarkRef } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";
import { Card, SourceIssue } from "./ui";

const FIELD =
  "h-9 w-full min-w-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 text-[0.8125rem] text-[var(--ink-primary)]";
const ICON_BUTTON =
  "inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-40";

/** Los que llevan ticker van con el tipo de su historia; el resto es una referencia fija. */
const KINDS = [
  { id: "cedears", label: "CEDEAR" },
  { id: "stocks", label: "Acción argentina" },
  { id: "bonds", label: "Bono" },
  { id: "fx:mep", label: "Dólar MEP" },
  { id: "fx:ccl", label: "Dólar CCL" },
  { id: "fx:official", label: "Dólar oficial" },
  { id: "cer", label: "Inflación (CER)" },
  { id: "rate:plazoFijo", label: "Plazo fijo" },
  { id: "rate:tamar", label: "TAMAR" },
] as const;
type KindId = (typeof KINDS)[number]["id"];
const FIXED_REFS: Partial<Record<KindId, BenchmarkRef>> = {
  "fx:mep": { kind: "fx", route: "mep" },
  "fx:ccl": { kind: "fx", route: "ccl" },
  "fx:official": { kind: "fx", route: "official" },
  cer: { kind: "cer" },
  "rate:plazoFijo": { kind: "rate", rate: "plazoFijo" },
  "rate:tamar": { kind: "rate", rate: "tamar" },
};

interface DraftLine {
  id: number;
  kind: KindId;
  ticker: string;
  weight: number | undefined;
}
interface Draft {
  id: string;
  name: string;
  lines: DraftLine[];
  nextId: number;
}

export const refLabel = (ref: BenchmarkRef): string =>
  ref.kind === "feed" ? ref.key.split(":")[1] : KINDS.find((k) => k.id === refId(ref))!.label;

const newDraft = (): Draft => ({
  id: `propio-${crypto.randomUUID().slice(0, 8)}`,
  name: "",
  lines: [{ id: 0, kind: "cedears", ticker: "", weight: 100 }],
  nextId: 1,
});

const draftOf = (b: Benchmark): Draft => ({
  id: b.id,
  name: b.name,
  lines: b.components.map(({ ref, weightPct }, id) => {
    const [feed, ticker] = ref.kind === "feed" ? ref.key.split(":") : [refId(ref), ""];
    return { id, kind: feed as KindId, ticker, weight: weightPct };
  }),
  nextId: b.components.length,
});

/** null mientras falte el nombre, un ticker o un peso. */
function toBenchmark(draft: Draft): Benchmark | null {
  return sanitizeBenchmark({
    id: draft.id,
    name: draft.name,
    components: draft.lines.map((l) => ({ ref: FIXED_REFS[l.kind] ?? { kind: "feed", key: `${l.kind}:${l.ticker}` }, weightPct: l.weight })),
  });
}

/** Arma, corrige y borra los benchmarks propios. */
export function BenchmarkEditor({
  benchmarks,
  catalog,
  missing,
  onSave,
  onSaveAndUse,
  onClose,
}: {
  benchmarks: readonly Benchmark[];
  catalog: readonly BondCatalogItem[];
  /** Historias pedidas que no están en ninguna fuente. */
  missing: readonly string[];
  /** Recibe solo los propios. */
  onSave: (custom: Benchmark[]) => void;
  onSaveAndUse: (custom: Benchmark[], id: string) => void;
  onClose: () => void;
}) {
  const custom = benchmarks.filter((b) => b.custom);
  const [draft, setDraft] = useState<Draft | null>(() => (custom.length === 0 ? newDraft() : null));
  const total = draft?.lines.reduce((s, l) => s + Math.max(0, l.weight ?? 0), 0) ?? 0;
  const ready = draft ? toBenchmark(draft) : null;

  const editLine = (id: number, change: Partial<DraftLine>) =>
    setDraft((d) => d && { ...d, lines: d.lines.map((l) => (l.id === id ? { ...l, ...change } : l)) });
  const editTicker = (line: DraftLine, raw: string) => {
    const ticker = raw.toUpperCase().replace(/[^A-Z0-9.]/g, "").slice(0, 12);
    const isBond = catalog.some((b) => b.ticker === ticker || b.tickerMEP === ticker || b.tickerCCL === ticker);
    editLine(line.id, { ticker, ...(isBond ? { kind: "bonds" as const } : {}) });
  };
  const save = () => {
    if (!ready) return;
    const isNew = !custom.some((b) => b.id === ready.id);
    onSaveAndUse(isNew ? [...custom, ready] : custom.map((b) => (b.id === ready.id ? ready : b)), ready.id);
    setDraft(null);
  };

  return (
    <Card
      id="pf-benchmarks"
      title="Benchmarks propios"
      note="Una mezcla de activos, dólar, inflación o tasa. Los pesos se llevan a 100 y se rebalancean en cada rueda."
      controls={
        <button type="button" onClick={onClose} aria-label="Cerrar" className={ICON_BUTTON}>
          <X aria-hidden className="h-4 w-4" />
        </button>
      }
    >
      {custom.length > 0 && (
        <ul className="divide-y divide-[var(--border-hairline)] border-y border-[var(--border-hairline)]">
          {custom.map((b) => {
            const sum = b.components.reduce((s, c) => s + c.weightPct, 0);
            const absent = b.components.flatMap((c) => (c.ref.kind === "feed" && missing.includes(c.ref.key) ? [refLabel(c.ref)] : []));
            return (
              <li key={b.id} className="flex items-center gap-2 py-1.5">
                <div className="min-w-0 flex-1 text-[0.8125rem]">
                  <p className="truncate text-[var(--ink-primary)]">{b.name}</p>
                  <p className="text-xs text-[var(--ink-secondary)]">
                    {b.components.map((c) => `${refLabel(c.ref)} ${formatNumberAR((c.weightPct / sum) * 100, 0)}%`).join(", ")}
                  </p>
                  {absent.length > 0 && <p className="text-xs text-[var(--signal-warn)]">Sin historia de precios: {absent.join(", ")}</p>}
                </div>
                <button type="button" aria-label={`Editar ${b.name}`} onClick={() => setDraft(draftOf(b))} className={ICON_BUTTON}>
                  <Pencil aria-hidden className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  aria-label={`Borrar ${b.name}`}
                  onClick={() => {
                    onSave(custom.filter((c) => c.id !== b.id));
                    if (draft?.id === b.id) setDraft(null);
                  }}
                  className={ICON_BUTTON}
                >
                  <Trash2 aria-hidden className="h-4 w-4" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {draft ? (
        <form
          className="mt-3 max-w-2xl"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <label className="block text-xs text-[var(--ink-secondary)]">
            Nombre
            <input
              type="text"
              value={draft.name}
              maxLength={MAX_BENCHMARK_NAME}
              autoComplete="off"
              placeholder="Mitad S&P 500, mitad dólar"
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className={`${FIELD} mt-1`}
            />
          </label>
          <ul className="mt-3 space-y-3 @2xl:space-y-2" aria-label="Componentes">
            {draft.lines.map((line, i) => (
              <li key={line.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.25rem] items-center gap-1.5 @2xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_4.5rem_3rem_2.25rem]">
                <select
                  aria-label={`Tipo del componente ${i + 1}`}
                  value={line.kind}
                  onChange={(e) => editLine(line.id, { kind: e.target.value as KindId })}
                  className={`${FIELD} cursor-pointer`}
                >
                  {KINDS.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.label}
                    </option>
                  ))}
                </select>
                {FIXED_REFS[line.kind] ? (
                  <span aria-hidden />
                ) : (
                  <input
                    type="text"
                    aria-label={`Ticker del componente ${i + 1}`}
                    value={line.ticker}
                    placeholder={line.kind === "bonds" ? "AL30D" : line.kind === "stocks" ? "GGAL" : "SPY"}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => editTicker(line, e.target.value)}
                    className={`${FIELD} font-mono uppercase placeholder:normal-case`}
                  />
                )}
                {/* En el celular el peso va debajo, en su propio renglón. */}
                <div className="@max-2xl:order-1">
                  <NumericInput
                    ariaLabel={`Peso del componente ${i + 1}`}
                    placeholder="Peso"
                    value={line.weight}
                    onChange={(weight) => editLine(line.id, { weight })}
                    allowEmpty
                    comma
                    min={0}
                    className="h-9 w-full px-2 text-[0.8125rem]"
                  />
                </div>
                <span className="font-mono text-xs tabular-nums text-[var(--ink-secondary)] @max-2xl:order-1 @2xl:text-right">
                  {total > 0 && line.weight ? `${formatNumberAR((line.weight / total) * 100, 1)}%` : "—"}
                </span>
                <button
                  type="button"
                  aria-label={`Quitar el componente ${i + 1}`}
                  disabled={draft.lines.length === 1}
                  onClick={() => setDraft({ ...draft, lines: draft.lines.filter((l) => l.id !== line.id) })}
                  className={ICON_BUTTON}
                >
                  <X aria-hidden className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={draft.lines.length >= MAX_COMPONENTS}
              onClick={() =>
                setDraft({ ...draft, lines: [...draft.lines, { id: draft.nextId, kind: "cedears", ticker: "", weight: undefined }], nextId: draft.nextId + 1 })
              }
              className={DESK_BUTTON}
            >
              <Plus aria-hidden className="h-3.5 w-3.5" />
              Agregar componente
            </button>
            <button
              type="submit"
              disabled={!ready}
              className="accent-solid min-h-8 cursor-pointer rounded-lg px-3 text-[0.8125rem] font-medium disabled:cursor-default disabled:opacity-40"
            >
              Guardar y usar
            </button>
            {custom.length > 0 && (
              <button type="button" onClick={() => setDraft(null)} className={DESK_BUTTON}>
                Cancelar
              </button>
            )}
          </div>
          {!ready && <p className="mt-2 text-xs text-[var(--ink-secondary)]">Hace falta un nombre y, en cada componente, el ticker y un peso.</p>}
        </form>
      ) : custom.length < MAX_BENCHMARKS ? (
        <button type="button" onClick={() => setDraft(newDraft())} className={`${DESK_BUTTON} mt-3 self-start`}>
          <Plus aria-hidden className="h-3.5 w-3.5" />
          Armar otro
        </button>
      ) : (
        <SourceIssue text={`Ya hay ${MAX_BENCHMARKS} benchmarks propios: borrá uno para armar otro.`} />
      )}
    </Card>
  );
}
