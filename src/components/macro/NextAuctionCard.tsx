"use client";

import { formatTamarPlusSpread } from "@/engine/curveNodes";
import { useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent } from "react";
import { AlertTriangle, Download, FileJson, Plus, Trash2, Upload } from "lucide-react";
import {
  CartesianGrid,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { MacroCard } from "@/components/macro/parts";
import type {
  AuctionBidInputMode,
  AuctionFamily,
  AuctionSignal,
  BondCatalogItem,
  BondValuation,
  PrimaryAuctionCall,
  PrimaryAuctionEvaluation,
  PrimaryAuctionItem,
  PrimaryAuctionItemResult,
} from "@/types/turbonos";
import {
  TEMPLATE_TITLE,
  buildPrimaryAuctionTemplate,
  convertBidInput,
  defaultAuctionSettlementDate,
  evaluatePrimaryAuctionCall,
  parsePrimaryAuctionCall,
  secondarySettlementDate,
  serializePrimaryAuctionCall,
  type PrimaryAuctionContext,
} from "@/engine/primaryAuctionEngine";
import { teaToTem } from "@/engine/dcfEngine";
import { addArgBusinessDays, adjustFollowingBusinessDay } from "@/lib/calendarAR";
import {
  clearUpcomingAuction,
  readRawUpcomingAuction,
  saveUpcomingAuction,
  subscribeStorage,
} from "@/lib/storage";
import { formatNumberAR, formatPct, formatShortDateAR } from "@/lib/format";

interface NextAuctionCardProps {
  context: PrimaryAuctionContext;
  valuations: readonly BondValuation[];
  /** La próxima con fecha oficial: con ella arranca un llamado vacío. null si no hay ninguna. */
  next: { date: string; settlement: string } | null;
  onSelectBond: (ticker: string) => void;
  className?: string;
}

const FAMILY_LABEL: Record<AuctionFamily, string> = {
  FIXED: "Tasa fija",
  CER: "CER",
  TAMAR: "TAMAR",
  DOLLAR_LINKED: "Dólar linked",
};

const NATIVE_RATE_LABEL: Record<AuctionFamily, string> = {
  FIXED: "TEM",
  CER: "TIR real",
  TAMAR: "TEA",
  DOLLAR_LINKED: "TIR USD",
};

/** Tasa inicial de un renglón nuevo, solo para que la fila tenga números editables. */
const NEW_ITEM_RATE: Record<AuctionFamily, number> = {
  FIXED: 2.3,
  CER: 7,
  TAMAR: 32,
  DOLLAR_LINKED: 6,
};

const SIGNAL_STYLE: Record<AuctionSignal, { label: string; cls: string }> = {
  CONVIENE: {
    label: "Conviene",
    cls: "bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]",
  },
  NEUTRO: {
    label: "Neutro",
    cls: "bg-[var(--surface-subtle)] text-[var(--ink-secondary)]",
  },
  CARO: {
    label: "Caro vs secundario",
    cls: "bg-[var(--signal-neg-soft)] text-[var(--signal-neg)]",
  },
};

const getServerNull = () => null;

function fmtSignedBps(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${formatNumberAR(v, 0)} pb`;
}

/** Texto de un input numérico: coma decimal y sin separador de miles. */
function toInputText(v: number | null | undefined, decimals: number): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "";
  return Number(v.toFixed(decimals)).toString().replace(".", ",");
}

function parseInputNumber(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  const normalized = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

function NumberField({
  value,
  decimals,
  onCommit,
  ariaLabel,
  placeholder,
  allowEmpty = false,
  className = "w-20",
}: {
  value: number | null | undefined;
  decimals: number;
  onCommit: (v: number | null) => boolean;
  ariaLabel: string;
  placeholder?: string;
  allowEmpty?: boolean;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const text = draft ?? toInputText(value, decimals);
  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={text}
      onChange={(e) => {
        const next = e.target.value;
        setDraft(next);
        const n = parseInputNumber(next);
        if (n === null && !(allowEmpty && next.trim() === "")) {
          setInvalid(true);
          return;
        }
        setInvalid(!onCommit(n));
      }}
      onBlur={() => {
        setDraft(null);
        setInvalid(false);
      }}
      className={`${className} rounded-md border bg-[var(--surface-canvas)] px-1.5 py-1 text-right font-mono text-xs tabular-nums text-[var(--ink-primary)] outline-none focus:border-[var(--brand-accent)] ${
        invalid ? "border-[var(--signal-neg)]" : "border-[var(--border-hairline)]"
      }`}
    />
  );
}

const selectCls =
  "rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-1.5 py-1 text-xs text-[var(--ink-primary)] outline-none focus:border-[var(--brand-accent)]";
const dateCls = `${selectCls} font-mono tabular-nums`;
const ghostBtn =
  "inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[0.6875rem] font-semibold text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]";

function newItemId(): string {
  return `item-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
}

function rateText(family: AuctionFamily, r: PrimaryAuctionEvaluation["bidRate"]): string {
  if (!r) return "—";
  if (family === "FIXED") return `TEM ${formatPct(r.temPct, 2)} · TEA ${formatPct(r.teaPct, 2)}`;
  return `${NATIVE_RATE_LABEL[family]} ${formatPct(r.nativePct, 2)}`;
}

/** Qué tasa conviene ofrecer en la próxima licitación del Tesoro, frente a comprar hoy en el secundario. */
export function NextAuctionCard({ context, valuations, next, onSelectBond, className }: NextAuctionCardProps) {
  const raw = useSyncExternalStore(subscribeStorage, readRawUpcomingAuction, getServerNull);
  const parsed = useMemo(() => (raw ? parsePrimaryAuctionCall(raw) : null), [raw]);
  const call = parsed?.ok ? parsed.call : null;
  const [notice, setNotice] = useState<{ tone: "error" | "info"; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const results = useMemo<PrimaryAuctionItemResult[]>(
    () => (call ? evaluatePrimaryAuctionCall(call, context) : []),
    [call, context]
  );

  const commit = (candidate: PrimaryAuctionCall): boolean => {
    const r = parsePrimaryAuctionCall(candidate, { catalog: context.catalog });
    if (!r.ok) {
      setNotice({ tone: "error", text: r.errors[0] });
      return false;
    }
    setNotice(null);
    saveUpcomingAuction(r.call);
    return true;
  };

  const loadTemplate = () => {
    const tpl = buildPrimaryAuctionTemplate({
      catalog: context.catalog,
      valuations,
      valuationDateISO: context.valuationDateISO,
    });
    if (commit(tpl)) {
      setNotice({
        tone: "info",
        text: "Plantilla de prueba cargada: las tasas salen del secundario actual. Reemplazala con el llamado oficial.",
      });
    }
  };

  const startEmpty = () => {
    const auctionDate = next?.date ?? addArgBusinessDays(context.valuationDateISO, 1);
    commit({
      schemaVersion: 1,
      title: "Próxima licitación",
      auctionDate,
      settlementDate: next?.settlement ?? defaultAuctionSettlementDate(auctionDate),
      primaryCommissionPct: 0,
      items: [],
    });
  };

  const onImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > 512 * 1024) {
      setNotice({ tone: "error", text: "El archivo supera 512 KB." });
      return;
    }
    const text = await file.text();
    const r = parsePrimaryAuctionCall(text, { catalog: context.catalog });
    if (!r.ok) {
      setNotice({ tone: "error", text: `No se importó: ${r.errors.slice(0, 3).join(" ")}` });
      return;
    }
    saveUpcomingAuction(r.call);
    setNotice({
      tone: "info",
      text: `Llamado importado (${r.call.items.length} renglones).${r.warnings.length ? ` ${r.warnings.join(" ")}` : ""}`,
    });
  };

  const onExport = () => {
    if (!call) return;
    const blob = new Blob([serializePrimaryAuctionCall(call)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `licitacion-${call.auctionDate}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const fileInput = (
    <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={onImport} />
  );

  const noticeEl = notice && (
    <p
      role={notice.tone === "error" ? "alert" : "status"}
      className={`rounded-md px-2.5 py-1.5 text-[0.6875rem] ${
        notice.tone === "error"
          ? "bg-[var(--signal-neg-soft)] text-[var(--signal-neg)]"
          : "bg-[var(--surface-subtle)] text-[var(--ink-secondary)]"
      }`}
    >
      {notice.text}
    </p>
  );

  const frame = {
    id: "macro-tesoro-proxima",
    title: "Próxima licitación contra el secundario",
    note: "Qué tasa empata con comprar en BYMA (T+1) y fondear con caución hasta la liquidación del Tesoro.",
    className,
  };

  if (!call) {
    return (
      <MacroCard {...frame}>
        <div className="space-y-3">
          {parsed && !parsed.ok && (
            <p className="rounded-md bg-[var(--signal-warn-soft)] px-2.5 py-1.5 text-[0.6875rem] text-[var(--signal-warn)]">
              El borrador guardado no es válido ({parsed.errors[0]}). Cargá uno nuevo.
            </p>
          )}
          <p className="text-xs text-[var(--ink-muted)]">
            Todavía no cargaste un llamado. Importá el JSON del llamado oficial, empezá uno vacío o probá con la
            plantilla editable.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={ghostBtn} onClick={startEmpty}>
              <Plus className="h-3.5 w-3.5" /> Llamado vacío
            </button>
            <button type="button" className={ghostBtn} onClick={() => fileRef.current?.click()}>
              <Upload className="h-3.5 w-3.5" /> Importar JSON
            </button>
            <button type="button" className={ghostBtn} onClick={loadTemplate}>
              <FileJson className="h-3.5 w-3.5" /> Cargar plantilla de ejemplo
            </button>
          </div>
          {noticeEl}
          {fileInput}
        </div>
      </MacroCard>
    );
  }

  const isTemplate = call.title === TEMPLATE_TITLE;
  const firstOk = results.find((r): r is Extract<PrimaryAuctionItemResult, { ok: true }> => r.ok);
  const funding = firstOk?.evaluation.funding ?? null;
  const caucion = context.caucion;
  const liveCaucion = caucion?.d1Tna ?? caucion?.d7Tna ?? null;
  const autoSettlement = defaultAuctionSettlementDate(call.auctionDate);
  const t1 = secondarySettlementDate(context.valuationDateISO);

  const updateItem = (id: string, patch: Partial<PrimaryAuctionItem>): boolean =>
    commit({ ...call, items: call.items.map((it) => (it.id === id ? { ...it, ...patch } : it)) });

  const eligible = (family: AuctionFamily): BondCatalogItem[] =>
    context.catalog
      .filter((b) => b.type === family && adjustFollowingBusinessDay(b.maturityDate) > call.settlementDate)
      .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate));

  const valByTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const seedRate = (family: AuctionFamily, ticker?: string): number => {
    const v = ticker ? valByTicker.get(ticker) : undefined;
    const r =
      family === "FIXED"
        ? v?.impliedTEM
        : family === "CER"
          ? v?.realTIR
          : family === "DOLLAR_LINKED"
            ? v?.usdOfficialTIR
            : v?.impliedTEA;
    return r !== null && r !== undefined && Number.isFinite(r) && r > 0
      ? Math.round(r * 100) / 100
      : NEW_ITEM_RATE[family];
  };

  const addItem = (kind: "REOPENING" | "NEW_ISSUE" | "SWAP") => {
    const id = newItemId();
    const fixed = eligible("FIXED");
    let item: PrimaryAuctionItem;
    if (kind === "NEW_ISSUE") {
      item = {
        id,
        label: "Emisión nueva",
        mode: "NEW_ISSUE",
        entryType: "CASH",
        family: "FIXED",
        maturityDate: adjustFollowingBusinessDay(addArgBusinessDays(call.settlementDate, 250)),
        finalPaymentPer100VN: 130,
        bidInputMode: "RATE",
        bidValue: NEW_ITEM_RATE.FIXED,
      };
    } else {
      const target = kind === "SWAP" ? fixed[Math.min(fixed.length - 1, 3)] : fixed[0];
      if (!target) {
        setNotice({ tone: "error", text: "No hay letras a tasa fija que venzan después de la liquidación." });
        return;
      }
      item = {
        id,
        label: kind === "SWAP" ? `Canje → ${target.ticker}` : `Reapertura ${target.ticker}`,
        mode: "REOPENING",
        entryType: kind === "SWAP" ? "SWAP" : "CASH",
        family: "FIXED",
        reopeningTicker: target.ticker,
        bidInputMode: "RATE",
        bidValue: seedRate("FIXED", target.ticker),
      };
      if (kind === "SWAP") {
        const delivered = fixed[0];
        const mid = valByTicker.get(delivered.ticker)?.quote?.mid ?? null;
        item.deliveredTicker = delivered.ticker;
        item.tablePricePer100VN = mid && mid > 0 ? Math.round(mid * 1000) / 1000 : 100;
      }
    }
    commit({ ...call, items: [...call.items, item] });
  };

  return (
    <MacroCard
      {...frame}
      controls={
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={ghostBtn} onClick={() => fileRef.current?.click()}>
            <Upload className="h-3.5 w-3.5" /> Importar JSON
          </button>
          <button type="button" className={ghostBtn} onClick={onExport}>
            <Download className="h-3.5 w-3.5" /> Exportar JSON
          </button>
          <button type="button" className={ghostBtn} onClick={loadTemplate}>
            <FileJson className="h-3.5 w-3.5" /> Cargar plantilla de ejemplo
          </button>
          <button
            type="button"
            className={ghostBtn}
            onClick={() => {
              clearUpcomingAuction();
              setNotice(null);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" /> Borrar borrador
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {isTemplate && (
          <p className="rounded-md border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-2.5 py-1.5 text-[0.6875rem] font-semibold text-[var(--signal-warn)]">
            {TEMPLATE_TITLE}. No es un llamado oficial: los tickers son reales solo como estructura.
          </p>
        )}

        {/* Barra del llamado */}
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3 py-2.5 text-[0.6875rem] text-[var(--ink-secondary)]">
          <label className="flex flex-col gap-1">
            Licitación
            <input
              type="date"
              className={dateCls}
              value={call.auctionDate}
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                commit({ ...call, auctionDate: v, settlementDate: defaultAuctionSettlementDate(v) });
              }}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span>
              Liquidación{" "}
              <span className="text-[var(--ink-muted)]">
                {call.settlementDate === autoSettlement ? "(T+2 hábiles)" : "(manual)"}
              </span>
            </span>
            <input
              type="date"
              className={dateCls}
              value={call.settlementDate}
              min={call.auctionDate}
              onChange={(e) => {
                const v = e.target.value;
                if (v) commit({ ...call, settlementDate: v });
              }}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span>
              Caución % TNA{" "}
              <span className="text-[var(--ink-muted)]">
                {call.fundingCaucionTNA !== undefined
                  ? "(manual)"
                  : liveCaucion !== null
                    ? `(${caucion?.source === "estimated" ? "estimada" : "en vivo"})`
                    : "(sin dato)"}
              </span>
            </span>
            <NumberField
              value={call.fundingCaucionTNA}
              decimals={2}
              allowEmpty
              placeholder={liveCaucion !== null ? toInputText(liveCaucion, 2) : "curva"}
              ariaLabel="Caución de fondeo (% TNA)"
              onCommit={(v) => {
                const next: PrimaryAuctionCall = { ...call };
                if (v === null) delete next.fundingCaucionTNA;
                else next.fundingCaucionTNA = v;
                return commit(next);
              }}
            />
          </label>
          <label className="flex flex-col gap-1">
            Comisión primaria %
            <NumberField
              value={call.primaryCommissionPct}
              decimals={3}
              ariaLabel="Comisión primaria (%)"
              onCommit={(v) => v !== null && commit({ ...call, primaryCommissionPct: v })}
            />
          </label>
          {funding && (
            <div className="ml-auto text-right font-mono tabular-nums text-[var(--ink-muted)]">
              <div>
                Secundario T+1 {formatShortDateAR(t1)} → Tesoro {formatShortDateAR(call.settlementDate)} ·{" "}
                <strong className="text-[var(--ink-primary)]">{funding.days} días</strong>
              </div>
              <div>
                Fondeo {formatPct(funding.tnaPct, 2)} TNA ({fundingSourceLabel(funding.source)}) · factor{" "}
                {formatNumberAR(funding.factor, 6)}
              </div>
            </div>
          )}
        </div>

        {noticeEl}

        {/* Editor */}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[67.5rem] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <th className="py-2 pr-2">Instrumento</th>
                <th className="px-2 py-2 text-right">Plazo (días)</th>
                <th className="px-2 py-2">Oferta</th>
                <th className="px-2 py-2 text-right">Tasa ofertada</th>
                <th className="px-2 py-2 text-right">Ref. secundario</th>
                <th className="px-2 py-2 text-right">Breakeven</th>
                <th
                  className="px-2 py-2 text-right"
                  title="Contado: premio de la oferta sobre la tasa de breakeven en pb de TEA (en tasa fija, la sublínea agrega pb de TEM). Canje: pickup en % frente a vender el título entregado."
                >
                  Premio pb TEA · Pickup canje %
                </th>
                <th className="py-2 pl-2" aria-label="Acciones" />
              </tr>
            </thead>
            <tbody>
              {call.items.map((item, idx) => (
                <AuctionRow
                  key={item.id}
                  item={item}
                  result={results[idx]}
                  eligible={eligible}
                  deliverable={eligible}
                  seedRate={seedRate}
                  onPatch={(patch) => updateItem(item.id, patch)}
                  onRemove={() => commit({ ...call, items: call.items.filter((it) => it.id !== item.id) })}
                  onSelectBond={onSelectBond}
                />
              ))}
              {call.items.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-4 text-center text-[var(--ink-muted)]">
                    Sin renglones. Agregá una reapertura, una emisión nueva o un canje.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={ghostBtn} onClick={() => addItem("REOPENING")}>
            <Plus className="h-3.5 w-3.5" /> Reapertura
          </button>
          <button type="button" className={ghostBtn} onClick={() => addItem("NEW_ISSUE")}>
            <Plus className="h-3.5 w-3.5" /> Emisión nueva
          </button>
          <button type="button" className={ghostBtn} onClick={() => addItem("SWAP")}>
            <Plus className="h-3.5 w-3.5" /> Canje
          </button>
        </div>

        <AuctionCurveChart context={context} valuations={valuations} results={results} />
        {fileInput}
      </div>
    </MacroCard>
  );
}

function fundingSourceLabel(s: NonNullable<PrimaryAuctionEvaluation["funding"]>["source"]): string {
  switch (s) {
    case "MANUAL":
      return "manual";
    case "CAUCION_1D":
      return "caución 1 día";
    case "CAUCION_7D":
      return "caución 7 días";
    default:
      return "tasa corta de la curva";
  }
}

const BID_MODE_LABEL: Record<AuctionBidInputMode, string> = {
  PRICE_PER_100: "c/100",
  PRICE_PER_1000: "c/1.000",
  RATE: "Tasa",
};

function AuctionRow({
  item,
  result,
  eligible,
  deliverable,
  seedRate,
  onPatch,
  onRemove,
  onSelectBond,
}: {
  item: PrimaryAuctionItem;
  result: PrimaryAuctionItemResult | undefined;
  eligible: (f: AuctionFamily) => BondCatalogItem[];
  deliverable: (f: AuctionFamily) => BondCatalogItem[];
  seedRate: (f: AuctionFamily, ticker?: string) => number;
  onPatch: (patch: Partial<PrimaryAuctionItem>) => boolean;
  onRemove: () => void;
  onSelectBond: (ticker: string) => void;
}) {
  const ev = result?.ok ? result.evaluation : null;
  const isSwap = item.entryType === "SWAP";
  const options = eligible(item.family);

  const changeFamily = (family: AuctionFamily) => {
    if (item.mode === "REOPENING") {
      const first = eligible(family)[0];
      if (!first) return;
      onPatch({
        family,
        reopeningTicker: first.ticker,
        label: `${isSwap ? "Canje →" : "Reapertura"} ${first.ticker}`,
        bidInputMode: "RATE",
        bidValue: seedRate(family, first.ticker),
      });
    } else {
      onPatch({ family, bidInputMode: "RATE", bidValue: NEW_ITEM_RATE[family] });
    }
  };

  const changeBidMode = (mode: AuctionBidInputMode) => {
    const converted = ev ? convertBidInput(ev, mode) : null;
    if (converted === null) return;
    onPatch({ bidInputMode: mode, bidValue: converted });
  };

  const warnings = ev?.warnings ?? [];
  const cell = "px-2 py-2 align-top";

  return (
    <tr className="border-t border-[var(--border-hairline)]">
      <td className="py-2 pr-2 align-top">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5">
            <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[0.625rem] font-semibold text-[var(--ink-secondary)]">
              {isSwap ? "Canje" : item.mode === "REOPENING" ? "Reapertura" : "Emisión nueva"}
            </span>
            <select
              aria-label="Familia"
              className={selectCls}
              value={item.family}
              onChange={(e) => changeFamily(e.target.value as AuctionFamily)}
            >
              {(Object.keys(FAMILY_LABEL) as AuctionFamily[]).map((f) => (
                <option key={f} value={f}>
                  {FAMILY_LABEL[f]}
                </option>
              ))}
            </select>
          </div>
          {item.mode === "REOPENING" ? (
            <div className="flex items-center gap-1.5">
              <select
                aria-label="Ticker reabierto"
                className={`${selectCls} font-mono`}
                value={item.reopeningTicker ?? ""}
                onChange={(e) =>
                  onPatch({
                    reopeningTicker: e.target.value,
                    label: `${isSwap ? "Canje →" : "Reapertura"} ${e.target.value}`,
                  })
                }
              >
                {options.map((b) => (
                  <option key={b.ticker} value={b.ticker}>
                    {b.ticker} · {formatShortDateAR(b.maturityDate)}
                  </option>
                ))}
              </select>
              {item.reopeningTicker && (
                <button
                  type="button"
                  onClick={() => item.reopeningTicker && onSelectBond(item.reopeningTicker)}
                  className="cursor-pointer text-[0.625rem] text-[var(--brand-accent)] hover:underline"
                >
                  ficha
                </button>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5 text-[0.625rem] text-[var(--ink-muted)]">
              <input
                type="date"
                aria-label="Vencimiento"
                className={dateCls}
                value={item.maturityDate ?? ""}
                onChange={(e) => e.target.value && onPatch({ maturityDate: e.target.value })}
              />
              {item.family === "FIXED" && (
                <label className="flex items-center gap-1">
                  Pago final
                  <NumberField
                    value={item.finalPaymentPer100VN ?? 100}
                    decimals={4}
                    ariaLabel="Pago final c/100 VN"
                    className="w-16"
                    onCommit={(v) => v !== null && v > 0 && onPatch({ finalPaymentPer100VN: v })}
                  />
                </label>
              )}
              {item.family === "TAMAR" && (
                <label className="flex items-center gap-1">
                  Margen %
                  <NumberField
                    value={item.tamarSpreadTNA ?? 0}
                    decimals={2}
                    ariaLabel="Margen sobre TAMAR (% TNA)"
                    className="w-14"
                    onCommit={(v) => v !== null && onPatch({ tamarSpreadTNA: v })}
                  />
                </label>
              )}
            </div>
          )}
          {isSwap && (
            <div className="flex flex-wrap items-center gap-1.5 text-[0.625rem] text-[var(--ink-muted)]">
              Entregás
              <select
                aria-label="Título entregado"
                className={`${selectCls} font-mono`}
                value={item.deliveredTicker ?? ""}
                onChange={(e) => onPatch({ deliveredTicker: e.target.value })}
              >
                {(["FIXED", "CER", "TAMAR", "DOLLAR_LINKED"] as const)
                  .flatMap((f) => deliverable(f))
                  .map((b) => (
                    <option key={b.ticker} value={b.ticker}>
                      {b.ticker}
                    </option>
                  ))}
              </select>
              Tabla
              <NumberField
                value={item.tablePricePer100VN}
                decimals={4}
                ariaLabel="Precio de tabla c/100 VN"
                className="w-16"
                onCommit={(v) => v !== null && v > 0 && onPatch({ tablePricePer100VN: v })}
              />
            </div>
          )}
          {ev?.entryType === "SWAP" && (
            <div className="font-mono text-[0.625rem] tabular-nums text-[var(--ink-muted)]">
              Bid {ev.deliveredTicker} {formatNumberAR(ev.deliveredBidPer100, 3)}
              {ev.deliveredPriceSource === "CURVE_FALLBACK" ? " (curva)" : ""} · Ratio VN{" "}
              {formatNumberAR(ev.ratioVN, 4)}
            </div>
          )}
        </div>
      </td>
      <td className={`${cell} text-right font-mono tabular-nums text-[var(--ink-primary)]`}>
        {ev ? ev.daysToMaturity : "—"}
        {ev && (
          <div className="text-[0.625rem] text-[var(--ink-muted)]">{formatShortDateAR(ev.maturityDate)}</div>
        )}
      </td>
      <td className={cell}>
        <div className="flex items-center gap-1">
          <select
            aria-label="Forma de la oferta"
            className={selectCls}
            value={item.bidInputMode}
            onChange={(e) => changeBidMode(e.target.value as AuctionBidInputMode)}
          >
            {(Object.keys(BID_MODE_LABEL) as AuctionBidInputMode[]).map((m) => (
              <option key={m} value={m}>
                {m === "RATE" ? NATIVE_RATE_LABEL[item.family] : BID_MODE_LABEL[m]}
              </option>
            ))}
          </select>
          <NumberField
            value={item.bidValue}
            decimals={4}
            ariaLabel="Oferta"
            onCommit={(v) => v !== null && onPatch({ bidValue: v })}
          />
        </div>
        {ev && (
          <div className="mt-1 font-mono text-[0.625rem] tabular-nums text-[var(--ink-muted)]">
            {formatNumberAR(ev.bidPricePer100, 4)} c/100 · {formatNumberAR(ev.bidPricePer1000, 3)} c/1.000
          </div>
        )}
      </td>
      <td className={`${cell} text-right font-mono tabular-nums text-[var(--ink-primary)]`}>
        {ev ? rateText(item.family, ev.bidRate) : "—"}
      </td>
      <td className={`${cell} text-right`}>
        {ev && (
          <div className="flex flex-col items-end gap-1">
            <span
              className={`rounded-full px-2 py-0.5 text-[0.625rem] font-semibold ${
                ev.benchmarkSource === "SECONDARY_ASK"
                  ? "bg-[var(--brand-soft)] text-[var(--brand-accent)]"
                  : "bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]"
              }`}
            >
              {ev.benchmarkSource === "SECONDARY_ASK" ? "Ask BYMA" : "Curva"}
            </span>
            <span className="font-mono text-[0.6875rem] tabular-nums text-[var(--ink-secondary)]">
              {formatNumberAR(ev.benchmarkPricePer100, 4)}
            </span>
          </div>
        )}
      </td>
      <td className={`${cell} text-right font-mono tabular-nums`}>
        {ev?.entryType === "CASH" && (
          <>
            <div className="font-semibold text-[var(--ink-primary)]">
              {formatNumberAR(ev.breakevenPricePer100, 4)}
            </div>
            <div className="text-[0.625rem] text-[var(--ink-muted)]">
              {formatNumberAR(ev.breakevenPricePer1000, 3)} c/1.000
            </div>
            <div className="text-[0.625rem] text-[var(--ink-muted)]">{rateText(item.family, ev.breakevenRate)}</div>
          </>
        )}
        {ev?.entryType === "SWAP" && (
          <>
            <div className="font-semibold text-[var(--ink-primary)]">
              Máx. {formatNumberAR(ev.maxBidPricePer100, 4)}
            </div>
            <div className="text-[0.625rem] text-[var(--ink-muted)]">
              {formatNumberAR(ev.maxBidPricePer1000, 3)} c/1.000
            </div>
            <div className="text-[0.625rem] text-[var(--ink-muted)]">Mín. {rateText(item.family, ev.minBidRate)}</div>
          </>
        )}
      </td>
      <td className={`${cell} text-right`}>
        {result && !result.ok && (
          <span className="text-[0.6875rem] text-[var(--signal-neg)]">{result.error}</span>
        )}
        {ev && (
          <div className="flex flex-col items-end gap-1">
            <div className="flex items-center gap-1.5 font-mono tabular-nums">
              {warnings.length > 0 && (
                <span title={warnings.map((w) => w.message).join("\n")} aria-label={`${warnings.length} avisos`}>
                  <AlertTriangle className="h-3.5 w-3.5 text-[var(--signal-warn)]" />
                </span>
              )}
              <strong
                className={
                  ev.signal === "CONVIENE"
                    ? "text-[var(--signal-pos)]"
                    : ev.signal === "CARO"
                      ? "text-[var(--signal-neg)]"
                      : "text-[var(--ink-primary)]"
                }
              >
                {ev.entryType === "CASH"
                  ? `${fmtSignedBps(ev.premiumTeaBps)} TEA`
                  : formatPct(ev.pickupPct, 2, true)}
              </strong>
            </div>
            <span className="font-mono text-[0.625rem] tabular-nums text-[var(--ink-muted)]">
              {ev.entryType === "CASH"
                ? `${formatPct(ev.pickupPricePct, 2, true)} en precio${
                    ev.premiumTemBps !== null ? ` · ${fmtSignedBps(ev.premiumTemBps)} TEM` : ""
                  }`
                : "pickup vs vender"}
            </span>
            <span className={`rounded-full px-2 py-0.5 text-[0.625rem] font-semibold ${SIGNAL_STYLE[ev.signal].cls}`}>
              {SIGNAL_STYLE[ev.signal].label}
            </span>
          </div>
        )}
      </td>
      <td className="py-2 pl-2 align-top">
        <button
          type="button"
          onClick={onRemove}
          aria-label="Eliminar renglón"
          className="cursor-pointer text-[var(--ink-muted)] hover:text-[var(--signal-neg)]"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </td>
    </tr>
  );
}

// ─── Gráfico ─────────────────────────────────────────────────────────────────

interface ChartDatum {
  x: number;
  y: number;
  label: string;
  kind: "node" | "auction" | "curve";
  vsCurveBps?: number | null;
  breakeven?: string;
  entryType?: "CASH" | "SWAP";
}

function renderNoDot() {
  return <g />;
}

function interpolate(points: Array<{ x: number; y: number }>, x: number): number | null {
  if (points.length === 0) return null;
  if (x <= points[0].x) return points[0].y;
  const last = points[points.length - 1];
  if (x >= last.x) return last.y;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (x <= b.x) return a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
  }
  return null;
}

function AuctionCurveChart({
  context,
  valuations,
  results,
}: {
  context: PrimaryAuctionContext;
  valuations: readonly BondValuation[];
  results: PrimaryAuctionItemResult[];
}) {
  const [family, setFamily] = useState<"FIXED" | "CER">("FIXED");
  const summary = context.discountCurve.summary;

  const chart = useMemo(() => {
    const quality = context.quoteQualityByTicker ?? {};
    const used = new Set(summary.arsCalibration?.usedTickers ?? []);
    const liquid = (v: BondValuation) => {
      const st = quality[v.bond.ticker]?.status;
      return st === "FRESH" || st === "WIDE" || st === "CLOSED_REF";
    };
    let nodes: ChartDatum[];
    let solid: Array<{ x: number; y: number }>;
    let dashed: Array<{ x: number; y: number }>;
    let tCutDays: number | null = null;

    if (family === "FIXED") {
      nodes = valuations
        .filter(
          (v) =>
            v.bond.type === "FIXED" &&
            v.bond.cashflows.length === 1 &&
            v.impliedTEM !== null &&
            (used.size > 0 ? used.has(v.bond.ticker) : liquid(v))
        )
        .map((v) => ({ x: v.daysToMaturity, y: v.impliedTEM ?? 0, label: v.bond.ticker, kind: "node" as const }));
      const curve = summary.arsPoints
        .filter((p) => p.days > 0)
        .map((p) => ({ x: p.days, y: teaToTem(p.spotTeaPct) }));
      tCutDays = summary.extrapolationStartDays ?? null;
      const cut = tCutDays;
      solid = cut !== null ? curve.filter((p) => p.x <= cut) : curve;
      dashed = cut !== null ? curve.filter((p) => p.x >= cut) : [];
    } else {
      nodes = valuations
        .filter((v) => v.bond.type === "CER" && v.bond.cashflows.length === 1 && v.realTIR !== null && liquid(v))
        .map((v) => ({ x: v.daysToMaturity, y: v.realTIR ?? 0, label: v.bond.ticker, kind: "node" as const }))
        .sort((a, b) => a.x - b.x);
      solid = nodes.map((n) => ({ x: n.x, y: n.y }));
      dashed = [];
    }

    const curveForVs = [...solid, ...dashed.slice(1)];
    const auctions: ChartDatum[] = [];
    for (const r of results) {
      if (!r.ok || r.evaluation.family !== family || !r.evaluation.bidRate) continue;
      const ev = r.evaluation;
      const x = ev.daysFromSecondarySettlement;
      const y = ev.bidRate?.nativePct ?? 0;
      const curveY = interpolate(curveForVs, x);
      auctions.push({
        x,
        y,
        label: ev.label,
        kind: "auction",
        entryType: ev.entryType,
        vsCurveBps: curveY !== null ? (y - curveY) * 100 : null,
        breakeven:
          ev.entryType === "CASH"
            ? `${formatNumberAR(ev.breakevenPricePer100, 4)} c/100 · ${rateText(family, ev.breakevenRate)}`
            : `Máx. ${formatNumberAR(ev.maxBidPricePer100, 4)} c/100 · ${rateText(family, ev.minBidRate)}`,
      });
    }
    // CER: tramo extrapolado (plano) hasta la oferta más larga fuera de los nodos.
    if (family === "CER" && solid.length > 0) {
      const last = solid[solid.length - 1];
      const maxX = Math.max(...auctions.map((a) => a.x), last.x);
      if (maxX > last.x) dashed = [last, { x: maxX, y: last.y }];
    }
    return { nodes, solid, dashed, auctions, tCutDays };
  }, [family, valuations, results, summary, context.quoteQualityByTicker]);

  const yLabel = family === "FIXED" ? "TEM" : "TIR real";
  const hasData = chart.nodes.length > 0 || chart.auctions.length > 0;
  const tick = { fontSize: "0.6875rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-[var(--ink-primary)]">Ofertas sobre la curva secundaria</h4>
        <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[0.6875rem]">
          {(["FIXED", "CER"] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFamily(f)}
              className={`cursor-pointer rounded-md px-2.5 py-0.5 font-semibold ${
                family === f
                  ? "bg-[var(--surface-elevated)] text-[var(--brand-accent)]"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {FAMILY_LABEL[f]}
            </button>
          ))}
        </div>
      </div>
      {!hasData ? (
        <div className="flex h-[16.25rem] items-center justify-center rounded-lg border border-dashed border-[var(--border-hairline)] text-xs text-[var(--ink-muted)]">
          Sin nodos líquidos ni ofertas de esta familia para graficar.
        </div>
      ) : (
        <div className="h-[16.25rem] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart margin={{ top: 12, right: 18, bottom: 8, left: 2 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
              <XAxis
                type="number"
                dataKey="x"
                name="Días"
                domain={[0, "dataMax + 20"]}
                tickFormatter={(v: number) => `${formatNumberAR(v, 0)}d`}
                tick={tick}
                tickLine={false}
                axisLine={{ stroke: "var(--border-strong)" }}
              />
              <YAxis
                type="number"
                dataKey="y"
                name={yLabel}
                domain={["auto", "auto"]}
                tickFormatter={(v: number) => formatPct(v, family === "FIXED" ? 2 : 1)}
                tick={tick}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                cursor={{ strokeDasharray: "3 3", stroke: "var(--border-strong)" }}
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const d = payload[0].payload as ChartDatum | undefined;
                  if (!d || d.kind === "curve") return null;
                  return (
                    <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-2 text-xs shadow-[var(--shadow-popover)]">
                      <div className="font-mono font-bold text-[var(--ink-primary)]">{d.label}</div>
                      <div className="mt-1 space-y-0.5 font-mono tabular-nums text-[var(--ink-secondary)]">
                        <div>
                          {d.kind === "auction" ? "Oferta" : yLabel}: <strong>{formatPct(d.y, 2)}</strong> ·{" "}
                          {formatNumberAR(d.x, 0)} días
                        </div>
                        {d.kind === "auction" && (
                          <>
                            <div>
                              Oferta vs Curva (pb {family === "FIXED" ? "TEM" : "TIR real"}):{" "}
                              <strong>{fmtSignedBps(d.vsCurveBps ?? null)}</strong>
                            </div>
                            <div>Breakeven: {d.breakeven}</div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                }}
              />
              {chart.solid.length > 1 && (
                <Scatter
                  data={chart.solid.map((p) => ({ ...p, label: "", kind: "curve" }))}
                  line={{ stroke: "var(--ink-muted)", strokeWidth: 1.75 }}
                  shape={renderNoDot}
                  legendType="none"
                  tooltipType="none"
                  isAnimationActive={false}
                />
              )}
              {chart.dashed.length > 1 && (
                <Scatter
                  data={chart.dashed.map((p) => ({ ...p, label: "", kind: "curve" }))}
                  line={{ stroke: "var(--ink-muted)", strokeWidth: 1.5, strokeDasharray: "4 3" }}
                  shape={renderNoDot}
                  legendType="none"
                  tooltipType="none"
                  isAnimationActive={false}
                />
              )}
              <Scatter data={chart.nodes} fill="var(--ink-secondary)" isAnimationActive={false} />
              <Scatter
                data={chart.auctions.filter((a) => a.entryType === "CASH")}
                fill="var(--brand-accent)"
                shape="diamond"
                isAnimationActive={false}
              />
              <Scatter
                data={chart.auctions.filter((a) => a.entryType === "SWAP")}
                fill="var(--brand-accent)"
                shape="star"
                isAnimationActive={false}
              />
            </ScatterChart>
          </ResponsiveContainer>
        </div>
      )}
      <p className="text-[0.625rem] text-[var(--ink-muted)]">
        Puntos grises: nodos líquidos del secundario. Rombos: ofertas en efectivo; estrellas: canjes.
        {family === "FIXED" && chart.tCutDays !== null
          ? ` Línea punteada: tramo extrapolado desde ${summary.lastLiquidMarketTicker ?? "el último nodo"} (${formatTamarPlusSpread(summary.longEndSpreadBps ?? 0)}).`
          : family === "CER"
            ? " Línea punteada: extrapolación plana más allá del último BONCER/LECER líquido."
            : ""}
      </p>
    </div>
  );
}
