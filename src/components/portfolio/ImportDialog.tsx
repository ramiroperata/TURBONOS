"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { FileUp, Search } from "lucide-react";
import { formatDateAR, formatMoney, formatNumberAR } from "@/lib/format";
import {
  applyCocosImport,
  buildCocosImport,
  canSaveAs,
  columnNames,
  detectCocosFile,
  FIELD_LABELS,
  KIND_FIELDS,
  missingFields,
  nextStep,
  type CocosFileKind,
  type CocosMapping,
  type ImportPreview,
  type ImportRow,
  type OperationKind,
  type PaperGap,
  type RowStatus,
} from "@/lib/portfolio/cocosImport";
import { readCsv, type CsvTable, type DecimalMark } from "@/lib/portfolio/csvTable";
import { savePortfolioAssets } from "@/lib/portfolio/assetsStorage";
import {
  buildInstrumentIndex,
  readInstrumentAliases,
  refLabel,
  saveInstrumentAliases,
  searchInstruments,
  type InstrumentAliases,
  type InstrumentIndex,
  type InstrumentRef,
} from "@/lib/portfolio/instrumentAliases";
import { savePortfolio, savePortfolioTrades } from "@/lib/storage";
import type { AssetClass, PortfolioAssets, PortfolioQuotesResponse, PriceAdjustment } from "@/types/portfolio";
import type { BondCatalogItem, PortfolioPosition, PortfolioTrade } from "@/types/turbonos";
import { DialogFrame, FIELD_CLASS, PLAIN_BUTTON, PRIMARY_BUTTON } from "./AssetForm";
import { DataTable, Segmented, type DataColumn } from "./ui";

interface ImportDialogProps {
  open: boolean;
  onClose: () => void;
  catalog: BondCatalogItem[];
  universe: PortfolioQuotesResponse["universe"];
  positions: PortfolioPosition[];
  trades: PortfolioTrade[];
  assets: PortfolioAssets;
  /** MEP de cierre de una fecha. null si no hay dato. */
  fxMepAt: (dateISO: string) => number | null;
  /** CCL de cierre de una fecha (especie cable). null si no hay dato. */
  fxCclAt?: (dateISO: string) => number | null;
  todayISO: string;
  /** Splits de lo que ya está en la cartera, para comparar cantidades de antes y después. */
  splits?: readonly PriceAdjustment[];
}

/** Importa la tenencia o los movimientos de Cocos. Nada se guarda hasta que el usuario confirma. */
export function ImportDialog({ open, ...props }: ImportDialogProps) {
  return open ? <ImportDialogBody {...props} /> : null;
}

const KIND_OPTIONS: ReadonlyArray<{ value: CocosFileKind; label: string }> = [
  { value: "holdings", label: "Tenencia" },
  { value: "movements", label: "Movimientos" },
];
const OPERATION_OPTIONS: ReadonlyArray<{ value: OperationKind; label: string }> = [
  { value: "BUY", label: "Compra" },
  { value: "SELL", label: "Venta" },
  { value: "INCOME", label: "Cobro" },
  { value: "IGNORE", label: "No importar" },
];
/** Un archivo de movimientos puede traer miles de filas. */
const PAGE = 60;

const IMPORTED: readonly RowStatus[] = ["ready", "warn"];
const STATUS_LABEL: Record<RowStatus, string> = {
  ready: "Se importa",
  warn: "Se importa",
  pick: "Falta elegir",
  outside: "Fuera del catálogo",
  covered: "Con operaciones",
  manual: "Cargado a mano",
  incomplete: "Incompleto",
  duplicate: "Ya estaba",
  skipped: "No se importa",
  error: "No se importa",
};

const plural = (n: number, one: string, many: string): string => `${formatNumberAR(n, 0)} ${n === 1 ? one : many}`;
const quantityText = (q: number): string => formatNumberAR(q, Number.isInteger(q) ? 0 : 2);
const priceText = (p: number): string => formatNumberAR(p, p < 10 ? 4 : 2);
const small = "text-[0.8125rem] leading-snug text-[var(--ink-secondary)]";

interface LoadedFile {
  name: string;
  table: CsvTable;
}

function ImportDialogBody({ onClose, catalog, universe, positions, trades, assets, fxMepAt, fxCclAt, todayISO, splits }: Omit<ImportDialogProps, "open">) {
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [mapping, setMapping] = useState<CocosMapping | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [savedAliases] = useState(readInstrumentAliases);
  const [choices, setChoices] = useState<InstrumentAliases>({});
  const [replaceManual, setReplaceManual] = useState(false);
  const [includeIncomplete, setIncludeIncomplete] = useState(false);
  const [done, setDone] = useState<string[] | null>(null);

  const index = useMemo(() => buildInstrumentIndex({ catalog, universe, assets, todayISO }), [catalog, universe, assets, todayISO]);
  const preview = useMemo(() => {
    if (!file || !mapping) return null;
    const context = {
      catalog,
      universe,
      aliases: { ...savedAliases, ...choices },
      positions,
      trades,
      assets,
      fxMepAt,
      fxCclAt,
      todayISO,
      splits,
      replaceManual,
      includeIncomplete,
    };
    return buildCocosImport({ table: file.table, mapping, context });
  }, [file, mapping, catalog, universe, savedAliases, choices, positions, trades, assets, fxMepAt, fxCclAt, todayISO, splits, replaceManual, includeIncomplete]);

  const load = async (picked: File) => {
    setDone(null);
    setProblem(null);
    setFile(null);
    const table = readCsv(new Uint8Array(await picked.arrayBuffer()));
    if (table.problem) {
      setProblem(table.problem);
      return;
    }
    setFile({ name: picked.name, table });
    setMapping(detectCocosFile(table, picked.name));
  };

  const confirm = () => {
    if (!preview) return;
    const next = applyCocosImport(preview, { positions, trades, assets });
    const { output } = preview;
    if (Object.keys(choices).length > 0) saveInstrumentAliases({ ...savedAliases, ...choices });
    if (output.bondPositions.length + output.dropPositionIds.length > 0) savePortfolio(next.positions);
    if (output.bondTrades.length > 0) savePortfolioTrades(next.trades);
    savePortfolioAssets(next.assets);
    const missing = nextStep(preview);
    setDone([...summaryLines(preview), ...(missing ? [missing] : [])]);
    setFile(null);
    setMapping(null);
    setChoices({});
  };

  if (done) {
    return (
      <DialogFrame
        title="Importación lista"
        step="listo"
        onClose={onClose}
        footer={
          <>
            <button type="button" onClick={() => setDone(null)} className={PLAIN_BUTTON}>
              Importar otro archivo
            </button>
            <button type="button" data-autofocus="" onClick={onClose} className={PRIMARY_BUTTON}>
              Listo
            </button>
          </>
        }
      >
        <ul role="status" className="space-y-2 text-sm leading-snug">
          {done.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </DialogFrame>
    );
  }

  if (!file || !mapping || !preview) {
    return (
      <DialogFrame
        title="Importar de Cocos"
        note="El archivo se lee en este navegador: no se sube a ningún lado."
        onClose={onClose}
        footer={
          <button type="button" onClick={onClose} className={PLAIN_BUTTON}>
            Cancelar
          </button>
        }
      >
        <FilePicker onFile={(f) => void load(f)} />
        {problem && (
          <p role="alert" className="mt-3 text-sm text-[var(--signal-neg)]">
            {problem}
          </p>
        )}
        <dl className={`mt-4 space-y-2 ${small}`}>
          <div>
            <dt className="font-medium text-[var(--ink-primary)]">Tenencia</dt>
            <dd>Qué tenés y cuánto. Reemplaza la tenencia importada antes. No trae a qué precio compraste.</dd>
          </div>
          <div>
            <dt className="font-medium text-[var(--ink-primary)]">Movimientos</dt>
            <dd>Compras, ventas y dividendos. Con esto se mide el rendimiento. Bajalos desde tu primera compra.</dd>
          </div>
        </dl>
        <p className={`mt-3 ${small}`}>
          Las columnas de Cocos están supuestas, porque todavía no se probó con un archivo real. Antes de guardar vas a ver fila por fila cómo se leyó.
        </p>
      </DialogFrame>
    );
  }

  const imported = preview.rows.filter((r) => IMPORTED.includes(r.status)).length;
  const missing = missingFields(mapping);
  const choose = (key: string, ref: InstrumentRef) => setChoices((current) => ({ ...current, [key]: ref }));
  const picks = preview.unresolved.filter((u) => u.outside === null);
  const outside = preview.unresolved.filter((u) => u.outside !== null);

  return (
    <DialogFrame
      isWide
      step="revisar"
      title="Importar de Cocos"
      note="Revisá cómo se leyó el archivo. No sale de este navegador, y nada se guarda hasta que confirmes."
      onClose={onClose}
      footer={
        <>
          <p className={`mr-auto ${small}`}>
            {imported > 0 ? `Se importan ${formatNumberAR(imported, 0)} de ${plural(preview.rows.length, "fila", "filas")}` : "No hay nada para importar"}
          </p>
          <button type="button" onClick={onClose} className={PLAIN_BUTTON}>
            Cancelar
          </button>
          <button type="button" onClick={confirm} disabled={imported === 0} className={PRIMARY_BUTTON}>
            Importar
          </button>
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="min-w-0 truncate text-sm font-medium">{file.name}</p>
        <button
          type="button"
          onClick={() => setFile(null)}
          className="cursor-pointer text-[0.8125rem] text-[var(--ink-secondary)] underline hover:text-[var(--ink-primary)]"
        >
          Cambiar archivo
        </button>
        <Segmented label="Qué trae el archivo" options={KIND_OPTIONS} value={mapping.kind} onChange={(kind) => setMapping(detectCocosFile(file.table, file.name, kind))} />
        {mapping.kind === "holdings" && (
          <label className="flex items-center gap-2 text-[0.8125rem] text-[var(--ink-secondary)]">
            <span className="whitespace-nowrap">Fecha de la tenencia</span>
            <input
              type="date"
              value={mapping.dateISO ?? ""}
              max={todayISO}
              onChange={(e) => setMapping({ ...mapping, dateISO: e.target.value || null })}
              className={`${FIELD_CLASS} w-auto`}
            />
          </label>
        )}
      </div>

      <ColumnMap key={`${file.name}-${mapping.kind}`} table={file.table} mapping={mapping} missing={missing} onChange={setMapping} />

      <Section title="Qué va a pasar">
        <ul className="space-y-1 text-sm leading-snug">
          {summaryLines(preview).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        {preview.notices.length > 0 && (
          <ul className="mt-3 space-y-1 rounded-lg border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-3 py-2 text-[0.8125rem] leading-snug">
            {preview.notices.map((notice) => (
              <li key={notice}>{notice}</li>
            ))}
          </ul>
        )}
      </Section>

      {preview.unknownOperations.length > 0 && (
        <Section title="Operaciones que no se reconocen">
          <ul className="space-y-2">
            {preview.unknownOperations.map((o) => (
              <li key={o.key} className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
                <span className="min-w-40">
                  {o.text} <span className="text-[var(--ink-secondary)]">({plural(o.rows, "fila", "filas")})</span>
                </span>
                <select
                  aria-label={`Qué es «${o.text}»`}
                  value=""
                  onChange={(e) => setMapping({ ...mapping, operations: { ...mapping.operations, [o.key]: e.target.value as OperationKind } })}
                  className={`${FIELD_CLASS} w-auto`}
                >
                  <option value="" disabled>
                    Elegí qué es
                  </option>
                  {OPERATION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {picks.length > 0 && (
        <Section title="Papeles por identificar" note="Elegí qué es cada uno. La próxima vez ya queda resuelto.">
          <ul className="divide-y divide-[var(--border-hairline)]">
            {picks.map((u) => (
              <li key={u.key} className="py-3 first:pt-0">
                <p className="text-sm">
                  {u.text} <span className="text-[0.8125rem] text-[var(--ink-secondary)]">({plural(u.rows, "fila", "filas")})</span>
                </p>
                <InstrumentPicker name={u.name} candidates={u.candidates} index={index} onPick={(ref) => choose(u.key, ref)} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      {outside.length > 0 && (
        <Section title="Bonos que la app no puede valuar" note="No se importan. Si alguno está mal leído, elegí el papel que corresponde.">
          <ul className="divide-y divide-[var(--border-hairline)]">
            {outside.map((u) => (
              <OutsideBond key={u.key} text={u.text} reason={u.outside ?? ""}>
                <InstrumentPicker
                  name={u.name}
                  candidates={u.candidates}
                  index={index}
                  allows={(assetClass) => canSaveAs(assetClass, mapping.kind, u.outside)}
                  onPick={(ref) => choose(u.key, ref)}
                />
              </OutsideBond>
            ))}
          </ul>
        </Section>
      )}

      {preview.incomplete.length > 0 && (
        <Section
          title="Papeles con operaciones de menos"
          note="Si se importan así, la cartera muestra una cantidad que no es la que tenés. Quedan afuera y se conserva la tenencia."
        >
          <GapTable rows={preview.incomplete} fileLabel="Según las operaciones" savedLabel="Según la tenencia" />
          <Check checked={includeIncomplete} onChange={setIncludeIncomplete}>
            Importar igual estas operaciones
          </Check>
        </Section>
      )}

      {preview.manual.length > 0 && (
        <Section title="Papeles que ya cargaste a mano" note="Para no contarlos dos veces, queda tu tenencia y no la del archivo.">
          <GapTable rows={preview.manual} fileLabel="En el archivo" savedLabel="Cargado a mano" />
          <Check checked={replaceManual} onChange={setReplaceManual}>
            Usar la cantidad del archivo y conservar mi costo
          </Check>
        </Section>
      )}

      {preview.covered.length > 0 && (
        <Section title="Papeles que ya tienen operaciones" note="La cartera usa las operaciones, porque traen la fecha y el precio de compra.">
          <GapTable rows={preview.covered} fileLabel="En el archivo" savedLabel="Según las operaciones" />
        </Section>
      )}

      <Rows preview={preview} index={index} onPick={choose} />
    </DialogFrame>
  );
}

/** Lo que se guarda, lo que se va y lo que queda afuera, en pocas líneas. */
function summaryLines(preview: ImportPreview): string[] {
  const { output, rows, removed, replaced, value } = preview;
  const count = (...statuses: RowStatus[]) => rows.filter((r) => statuses.includes(r.status)).length;
  const lines: string[] = [];
  if (preview.kind === "holdings") {
    const saved = output.bondPositions.length + output.assetPositions.length;
    const amounts = [value.ARS > 0 && formatMoney(value.ARS, "ARS", false, 0), value.USD > 0 && formatMoney(value.USD, "USD", false, 0)].filter(Boolean);
    if (saved > 0) {
      const worth = amounts.length > 0 ? ` por ${amounts.join(" y ")}, a los precios del archivo` : "";
      lines.push(`${saved === 1 ? "Se guarda" : "Se guardan"} ${plural(saved, "tenencia", "tenencias")}${worth}.`);
      if (replaced > 0) lines.push(`${saved === 1 ? "Reemplaza" : "Reemplazan"} a ${replaced === 1 ? "la que había" : `las ${formatNumberAR(replaced, 0)} que habían`} venido de Cocos.`);
      if (removed.length > 0) lines.push(`Salen de la cartera, porque no están en este archivo: ${removed.join(", ")}.`);
    }
  } else {
    const operations = rows.filter((r) => IMPORTED.includes(r.status)).length - output.incomes.length;
    const parts = [
      operations > 0 && plural(operations, "operación", "operaciones"),
      output.incomes.length > 0 && plural(output.incomes.length, "cobro", "cobros"),
    ].filter(Boolean);
    if (parts.length > 0) lines.push(`${operations + output.incomes.length === 1 ? "Se suma" : "Se suman"} ${parts.join(" y ")}.`);
    if (removed.length > 0) lines.push(`La tenencia importada de ${removed.join(", ")} deja paso a sus operaciones.`);
    const repeated = count("duplicate");
    if (repeated > 0) lines.push(`${plural(repeated, "fila ya estaba", "filas ya estaban")} en la cartera.`);
  }
  const left = [
    [count("pick"), "sin identificar"],
    [count("outside"), "de bonos fuera del catálogo"],
    [count("covered"), "de papeles con operaciones"],
    [count("manual"), "de papeles cargados a mano"],
    [count("incomplete"), "de papeles con operaciones de menos"],
    [count("error"), "que no se pueden usar"],
    [count("skipped"), "que no corresponde importar"],
  ] as const;
  const kept = left.filter(([n]) => n > 0).map(([n, what]) => `${formatNumberAR(n, 0)} ${what}`);
  if (kept.length > 0) lines.push(`No se importan: ${kept.join(", ")}.`);
  return lines;
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="mt-5">
      <h3 className="text-sm font-semibold">{title}</h3>
      {note && <p className={`mt-0.5 ${small}`}>{note}</p>}
      <div className="mt-2">{children}</div>
    </section>
  );
}

function Check({ checked, onChange, children }: { checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  return (
    <label className="mt-2 flex cursor-pointer items-center gap-2 text-[0.8125rem]">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-[var(--brand-accent)]" />
      {children}
    </label>
  );
}

function FilePicker({ onFile }: { onFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [isOver, setIsOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setIsOver(true);
      }}
      onDragLeave={() => setIsOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsOver(false);
        const dropped = e.dataTransfer.files[0];
        if (dropped) onFile(dropped);
      }}
      className={`rounded-xl border border-dashed px-4 py-8 text-center ${
        isOver ? "border-[var(--brand-accent)] bg-[var(--brand-soft)]" : "border-[var(--border-strong)] bg-[var(--surface-subtle)]"
      }`}
    >
      <button type="button" data-autofocus="" onClick={() => input.current?.click()} className={PRIMARY_BUTTON}>
        <FileUp aria-hidden className="h-4 w-4" />
        Elegir archivo CSV
      </button>
      <p className={`mt-2 hidden sm:block ${small}`}>o arrastralo hasta acá</p>
      <input
        ref={input}
        type="file"
        accept=".csv,.txt,text/csv,text/plain"
        className="hidden"
        aria-label="Archivo CSV de Cocos"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = "";
          if (picked) onFile(picked);
        }}
      />
    </div>
  );
}

function ColumnMap({
  table,
  mapping,
  missing,
  onChange,
}: {
  table: CsvTable;
  mapping: CocosMapping;
  missing: string[];
  onChange: (mapping: CocosMapping) => void;
}) {
  const names = columnNames(table, mapping.headerIndex);
  return (
    <details open={missing.length > 0 || undefined} className="mt-3 rounded-lg border border-[var(--border-hairline)] px-3 py-2">
      <summary className="cursor-pointer text-[0.8125rem] font-medium">
        Columnas del archivo
        {missing.length > 0 && <span className="text-[var(--signal-warn)]"> · falta elegir: {missing.join(", ").toLowerCase()}</span>}
      </summary>
      <div className="mt-3 grid grid-cols-2 gap-3 pb-1 md:grid-cols-4">
        {KIND_FIELDS[mapping.kind].map((field) => (
          <label key={field} className="min-w-0 text-xs text-[var(--ink-secondary)]">
            <span className="mb-1 block">{FIELD_LABELS[field]}</span>
            <select
              value={mapping.columns[field] ?? ""}
              onChange={(e) => {
                const columns = { ...mapping.columns };
                if (e.target.value === "") delete columns[field];
                else columns[field] = Number(e.target.value);
                onChange({ ...mapping, columns });
              }}
              className={FIELD_CLASS}
            >
              <option value="">No está</option>
              {names.map((name, i) => (
                <option key={i} value={i}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label className="min-w-0 text-xs text-[var(--ink-secondary)]">
          <span className="mb-1 block">Decimales</span>
          <select value={mapping.decimal} onChange={(e) => onChange({ ...mapping, decimal: e.target.value as DecimalMark })} className={FIELD_CLASS}>
            <option value=",">Con coma: 1.234,56</option>
            <option value=".">Con punto: 1,234.56</option>
          </select>
        </label>
      </div>
    </details>
  );
}

const CHIP =
  "min-h-8 cursor-pointer rounded-lg border px-2.5 text-[0.8125rem] text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]";

function InstrumentPicker({
  name,
  candidates,
  index,
  allows = () => true,
  onPick,
}: {
  /** Nombre del archivo: es el que queda si se elige fondo u otro activo. */
  name: string;
  candidates: InstrumentRef[];
  index: InstrumentIndex;
  /** Con qué clases se puede guardar el papel tal como está escrito. */
  allows?: (assetClass: AssetClass) => boolean;
  onPick: (ref: InstrumentRef) => void;
}) {
  const [query, setQuery] = useState("");
  const typed = query.trim().toUpperCase();
  const found = searchInstruments(query, index);
  const isTicker = /^[A-Z0-9.]{1,8}$/.test(typed) && !found.some((f) => f.kind === "asset" && f.symbol === typed);
  const asset = (assetClass: "stock" | "cedear" | "fci" | "other", symbol: string): InstrumentRef => ({ kind: "asset", assetClass, symbol });
  const options = typed ? [...found, ...(isTicker ? [asset("stock", typed), asset("cedear", typed)] : [])] : candidates;
  const fallback = name.toUpperCase();

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <span className="relative w-full sm:w-56">
        <Search aria-hidden className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-[var(--ink-muted)]" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.preventDefault();
              setQuery("");
            }
          }}
          placeholder="Buscar por ticker o nombre"
          aria-label={`Buscar qué papel es ${name}`}
          className={`${FIELD_CLASS} pl-8 placeholder:text-[var(--ink-muted)]`}
        />
      </span>
      {options.map((ref) => (
        <button key={refLabel(ref)} type="button" onClick={() => onPick(ref)} className={`${CHIP} border-[var(--border-strong)]`}>
          {refLabel(ref)}
        </button>
      ))}
      {!typed && (
        <>
          {allows("fci") && (
            <button type="button" onClick={() => onPick(asset("fci", fallback))} className={`${CHIP} border-[var(--border-hairline)]`}>
              Es un fondo
            </button>
          )}
          {allows("other") && (
            <button type="button" onClick={() => onPick(asset("other", fallback))} className={`${CHIP} border-[var(--border-hairline)]`}>
              Otro activo, al precio del archivo
            </button>
          )}
          <button type="button" onClick={() => onPick({ kind: "ignore" })} className={`${CHIP} border-[var(--border-hairline)]`}>
            No importar
          </button>
        </>
      )}
    </div>
  );
}

function OutsideBond({ text, reason, children }: { text: string; reason: string; children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <li className="py-2 first:pt-0">
      <p className="flex flex-wrap items-baseline gap-x-3 text-[0.8125rem]">
        <span className="text-sm">{text}</span>
        <span className="text-[var(--ink-secondary)]">{reason}</span>
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => setIsOpen(!isOpen)}
          className="cursor-pointer text-[var(--ink-secondary)] underline hover:text-[var(--ink-primary)]"
        >
          Elegir otro
        </button>
      </p>
      {isOpen && children}
    </li>
  );
}

function GapTable({ rows, fileLabel, savedLabel }: { rows: PaperGap[]; fileLabel: string; savedLabel: string }) {
  const columns: ReadonlyArray<DataColumn<PaperGap>> = [
    {
      key: "paper",
      header: "Papel",
      align: "left",
      cell: (r) => (
        <>
          {r.label}
          <span className="block text-xs text-[var(--ink-secondary)]">{r.reason}</span>
        </>
      ),
    },
    { key: "file", header: fileLabel, cell: (r) => quantityText(r.file) },
    { key: "saved", header: savedLabel, cell: (r) => (r.saved === null ? "Sin dato" : quantityText(r.saved)) },
  ];
  return <DataTable caption={`${fileLabel} y ${savedLabel.toLowerCase()}`} columns={columns} rows={rows} rowKey={(r) => r.paper} />;
}

type RowFilter = "in" | "out" | "all";

function Rows({ preview, index, onPick }: { preview: ImportPreview; index: InstrumentIndex; onPick: (key: string, ref: InstrumentRef) => void }) {
  const [filter, setFilter] = useState<RowFilter>("all");
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<number | null>(null);

  const isIn = (r: ImportRow) => IMPORTED.includes(r.status);
  const inside = preview.rows.filter(isIn);
  const rows = filter === "all" ? preview.rows : filter === "in" ? inside : preview.rows.filter((r) => !isIn(r));
  const isHoldings = preview.kind === "holdings";

  const columns: ReadonlyArray<DataColumn<ImportRow>> = [
    {
      key: "text",
      header: "Papel",
      align: "left",
      cell: (r) => (
        <>
          <span className="break-words">{r.text}</span>
          {r.ref && (r.status !== "skipped" || r.ref.kind === "ignore") && (
            <span className="block text-xs text-[var(--ink-secondary)]">
              {refLabel(r.ref)}{" "}
              <button
                type="button"
                aria-expanded={editing === r.line}
                aria-label={`Cambiar qué papel es ${r.text}`}
                onClick={() => setEditing(editing === r.line ? null : r.line)}
                className="ml-1 cursor-pointer underline hover:text-[var(--ink-primary)]"
              >
                Cambiar
              </button>
            </span>
          )}
          {!isHoldings && (
            <span className="block text-xs text-[var(--ink-secondary)] sm:hidden">
              {r.action}
              {r.dateISO && ` · ${formatDateAR(r.dateISO)}`}
            </span>
          )}
          {r.reason && <span className={`block text-xs ${r.status === "skipped" || r.status === "duplicate" ? "text-[var(--ink-secondary)]" : "text-[var(--signal-warn)]"}`}>{r.reason}</span>}
        </>
      ),
    },
    ...(isHoldings
      ? []
      : [
          {
            key: "action",
            header: "Operación",
            align: "left" as const,
            className: "hidden sm:table-cell",
            cell: (r: ImportRow) => (
              <>
                {r.action}
                {r.dateISO && <span className="block text-xs text-[var(--ink-secondary)]">{formatDateAR(r.dateISO)}</span>}
              </>
            ),
          },
        ]),
    { key: "quantity", header: "Cantidad", cell: (r) => (r.quantity === null ? "—" : quantityText(r.quantity)) },
    {
      key: "price",
      header: "Precio",
      className: "hidden sm:table-cell",
      cell: (r) =>
        r.price === null ? (
          "—"
        ) : (
          <>
            {priceText(r.price)}
            {r.priceUnit === 100 && <span className="block font-sans text-xs text-[var(--ink-secondary)]">cada 100</span>}
          </>
        ),
    },
    { key: "total", header: "Total", className: "hidden sm:table-cell", cell: (r) => (r.total === null ? "—" : formatMoney(r.total, r.currency)) },
    {
      key: "status",
      header: "Estado",
      cell: (r) => <span className={`font-sans ${isIn(r) ? "" : "text-[var(--ink-secondary)]"}`}>{STATUS_LABEL[r.status]}</span>,
    },
  ];

  return (
    <Section title="Fila por fila">
      <Segmented
        label="Qué filas ver"
        options={[
          { value: "all", label: `Todas (${preview.rows.length})` },
          { value: "in", label: `Se importan (${inside.length})` },
          { value: "out", label: `Quedan afuera (${preview.rows.length - inside.length})` },
        ]}
        value={filter}
        onChange={(next) => {
          setFilter(next);
          setLimit(PAGE);
        }}
      />
      <div className="mt-2">
        <DataTable
          caption="Filas del archivo y qué pasa con cada una"
          columns={columns}
          rows={rows.slice(0, limit)}
          rowKey={(r) => String(r.line)}
          detail={(r) =>
            editing === r.line ? (
              <InstrumentPicker
                name={r.name}
                candidates={[]}
                index={index}
                onPick={(ref) => {
                  onPick(r.key, ref);
                  setEditing(null);
                }}
              />
            ) : null
          }
        />
      </div>
      {rows.length > limit && (
        <button type="button" onClick={() => setLimit(limit + PAGE * 5)} className={`${PLAIN_BUTTON} mt-3`}>
          Ver más filas ({formatNumberAR(rows.length - limit, 0)})
        </button>
      )}
    </Section>
  );
}
