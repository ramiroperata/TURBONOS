"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { NumericInput } from "@/components/NumericInput";
import { speciesTicker } from "@/engine/portfolio/book";
import { CORPORATE_SUBTYPE } from "@/lib/corporateBonds";
import { draftOf, readRationaleDraft } from "@/engine/portfolio/rationale";
import { tradeSettlementDate } from "@/engine/tradeSettlement";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import type { TradeFormPrefill } from "@/lib/portfolio/eventForms";
import { useMepHistory } from "@/lib/portfolio/useMepHistory";
import type { AssetQuote, Ccy, PortfolioQuotesResponse } from "@/types/portfolio";
import type {
  BondCatalogItem,
  BondValuation,
  CalculatorSpecies,
  LiveFxSnapshot,
  MarketQuote,
  PortfolioPosition,
  PortfolioTrade,
  TradeSettlementTerm,
} from "@/types/turbonos";
import { usePortfolio } from "./PortfolioProvider";
import { RationaleFields } from "./Rationale";
import { Card, Segmented } from "./ui";

const FIELD =
  "min-h-9 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 text-[0.8125rem] text-[var(--ink-primary)]";
const NUMBER_FIELD = "min-h-9 w-full px-2 text-[0.8125rem]";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

type FormClass = "bond" | "stock" | "cedear" | "fci" | "other";
type FormSide = "BUY" | "SELL" | "INCOME";

const CLASS_OPTIONS: ReadonlyArray<{ value: FormClass; label: string }> = [
  { value: "bond", label: "Bono" },
  { value: "cedear", label: "CEDEAR" },
  { value: "stock", label: "Acción" },
  { value: "fci", label: "Fondo" },
  { value: "other", label: "Otro" },
];

const newId = (prefix: string): string =>
  `${prefix}-${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 8) : Date.now().toString(36)}`;

function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-xs text-[var(--ink-secondary)]">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1 text-[0.6875rem] leading-snug text-[var(--ink-secondary)]">{hint}</p>}
    </div>
  );
}

const SAVE_FAILED = "No se pudo guardar en este navegador: arriba dice por qué. No se registró nada.";

/** Carga a mano de una compra, una venta o un cobro, de cualquier tipo de activo. */
export function TradeForm({
  catalog,
  valuations,
  quotes,
  assetQuotes,
  universe,
  liveFx,
  sessionISO,
  todayISO,
  initialDraft,
  editNotice,
  onCancelEdit,
  onSaved,
}: {
  catalog: BondCatalogItem[];
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  assetQuotes: Record<string, AssetQuote>;
  universe: PortfolioQuotesResponse["universe"];
  liveFx: LiveFxSnapshot;
  /** Rueda de los precios: el dólar en vivo es de esta fecha. */
  sessionISO: string;
  todayISO: string;
  initialDraft?: TradeFormPrefill;
  editNotice?: string | null;
  onCancelEdit?: () => void;
  onSaved?: () => void;
}) {
  const { store } = usePortfolio();
  const [assetClass, setAssetClass] = useState<FormClass>(initialDraft?.assetClass ?? "bond");
  const [side, setSide] = useState<FormSide>(initialDraft?.side ?? "BUY");
  const [date, setDate] = useState(initialDraft?.date ?? sessionISO);
  const [term, setTerm] = useState<TradeSettlementTerm>(initialDraft?.term ?? "24H");
  const [ticker, setTicker] = useState(initialDraft?.ticker ?? "AL30");
  const [species, setSpecies] = useState<CalculatorSpecies>(initialDraft?.species ?? "mep");
  const [symbol, setSymbol] = useState(initialDraft?.symbol ?? "");
  const [currency, setCurrency] = useState<Ccy>(initialDraft?.currency ?? "ARS");
  const [quantity, setQuantity] = useState<number | undefined>(initialDraft?.quantity);
  const [price, setPrice] = useState<number | undefined>(initialDraft?.price);
  const [amount, setAmount] = useState<number | undefined>(initialDraft?.amount);
  const [feePct, setFeePct] = useState<number | undefined>(initialDraft?.feePct);
  const [fxMep, setFxMep] = useState<number | undefined>(initialDraft?.fxMep);
  const [fxCcl, setFxCcl] = useState<number | undefined>(initialDraft?.fxCcl);
  const [rationaleDraft, setRationaleDraft] = useState(() => draftOf(initialDraft?.rationale));
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const tickers = useMemo(() => catalog.map((b) => b.ticker).sort((a, b) => a.localeCompare(b)), [catalog]);
  const isBond = assetClass === "bond";
  const isCclBond = isBond && species === "ccl";
  const isIncome = side === "INCOME" && !isBond;
  const validDate = ISO_DATE.test(date) && date <= todayISO ? date : null;
  const isPast = validDate !== null && validDate < sessionISO;
  const { mepAt, cclAt, isLoading: isMepLoading } = useMepHistory(isPast);

  const liveMep = liveFx.mep !== null && liveFx.mep > 0 ? Number(liveFx.mep.toFixed(2)) : null;
  const suggestedMep = validDate === null ? null : isPast ? mepAt(validDate) : liveMep;
  const mep = fxMep ?? suggestedMep;
  const liveCcl = liveFx.ccl !== null && liveFx.ccl > 0 ? Number(liveFx.ccl.toFixed(2)) : null;
  const suggestedCcl = validDate === null ? null : isPast ? cclAt(validDate) : liveCcl;
  const ccl = fxCcl ?? suggestedCcl;

  const cleanSymbol = symbol.trim().toUpperCase();
  // El precio de la especie elegida: el de la valuación puede ser el de otra.
  const valuation = isBond ? valuations.find((v) => v.bond.ticker === ticker) : undefined;
  const quote = valuation ? quotes[speciesTicker(valuation, species)] : undefined;
  // En una ON, el mismo precio que muestra la tabla: `withCorporatePrices` lo deja en `mid`.
  const bondPrice = valuation?.bond.subType === CORPORATE_SUBTYPE ? quote?.mid : (quote?.last ?? quote?.mid);
  const suggestedPrice = isBond ? (bondPrice ?? null) : currency === "ARS" ? (assetQuotes[cleanSymbol]?.last ?? null) : null;
  const symbolOptions = assetClass === "stock" ? universe.stocks : assetClass === "cedear" ? universe.cedears : [];

  const pickClass = (next: FormClass) => {
    setAssetClass(next);
    setPrice(undefined);
    if (next === "bond" && side === "INCOME") setSide("BUY");
  };

  const problem = (): string | null => {
    if (!validDate) return "Revisá la fecha: no puede ser posterior a hoy.";
    if (!isBond && !cleanSymbol) return assetClass === "fci" ? "Falta el nombre del fondo." : "Falta el símbolo.";
    if (isIncome ? !(amount && amount > 0) : !(quantity && quantity > 0)) {
      return isIncome ? "Falta el importe cobrado." : "Falta la cantidad.";
    }
    if (!isIncome && !(price && price > 0)) return "Falta el precio de la operación.";
    if (!(mep && mep > 0)) return "Falta el dólar MEP de ese día: sin eso no se puede medir el resultado en dólares.";
    if (isCclBond && !(ccl && ccl > 0)) return "Falta el dólar CCL de ese día: hace falta para medir una operación en cable.";
    return null;
  };

  const submit = async () => {
    const error = problem();
    if (error || !validDate || !mep || (isCclBond && !ccl)) {
      setMessage({ tone: "error", text: error ?? "Revisá los datos." });
      return;
    }
    const read = readRationaleDraft(rationaleDraft, todayISO, initialDraft?.rationale);
    if (!isIncome && !read.ok) {
      setMessage({ tone: "error", text: read.error });
      return;
    }
    const rationale = read.ok ? read.rationale : null;
    const fee = Math.max(0, feePct ?? 0);
    let saved: boolean;
    if (isBond) {
      const trade: PortfolioTrade = {
        id: newId(`${ticker}-${side}`),
        date: validDate,
        side: side === "SELL" ? "SELL" : "BUY",
        ticker,
        species,
        nominalVN: Math.round(quantity!),
        pricePer100: price!,
        feePct: fee,
        fxMepAtTrade: mep,
        ...(isCclBond && ccl ? { fxCclAtTrade: ccl } : {}),
        settlementTerm: term,
      };
      saved = await store.updateLegacy((c) => ({ ...c, trades: [...c.trades, trade] }), "manual", { id: trade.id, rationale });
    } else {
      const base = { id: newId(cleanSymbol.slice(0, 24)), date: validDate, assetClass, symbol: cleanSymbol, currency };
      saved = await store.updateAssets((current) =>
        isIncome
          ? {
              ...current,
              incomes: [...current.incomes, { ...base, kind: "DIVIDEND" as const, amount: amount!, fxMepAtDate: mep }],
            }
          : {
              ...current,
              trades: [
                ...current.trades,
                {
                  ...base,
                  side: side === "SELL" ? ("SELL" as const) : ("BUY" as const),
                  quantity: quantity!,
                  price: price!,
                  feeAmount: (quantity! * price! * fee) / 100,
                  fxMepAtTrade: mep,
                  source: "manual" as const,
                },
              ],
            },
        isIncome ? undefined : { id: base.id, rationale }
      );
    }
    if (!saved) {
      setMessage({ tone: "error", text: SAVE_FAILED });
      return;
    }
    const name = isBond ? ticker : cleanSymbol;
    setMessage({
      tone: "ok",
      text: isIncome
        ? `Cobro de ${name} registrado.`
        : `${side === "SELL" ? "Venta" : "Compra"} de ${formatNumberAR(quantity!, Number.isInteger(quantity) ? 0 : 2)} ${name} registrada.`,
    });
    setPrice(undefined);
    setAmount(undefined);
    setQuantity(undefined);
    setRationaleDraft(draftOf(undefined));
    onSaved?.();
  };

  const addUndated = async () => {
    if (!(quantity && quantity > 0)) {
      setMessage({ tone: "error", text: "Falta la cantidad." });
      return;
    }
    const read = readRationaleDraft(rationaleDraft, todayISO, initialDraft?.rationale);
    if (!read.ok) {
      setMessage({ tone: "error", text: read.error });
      return;
    }
    const position: PortfolioPosition = {
      id: newId(`${ticker}-${species}`),
      ticker,
      species,
      nominalVN: Math.round(quantity),
      ...(price && price > 0 ? { avgCostPrice: price } : {}),
    };
    if (!(await store.updateLegacy((c) => ({ ...c, positions: [...c.positions, position] }), "manual", { id: position.id, rationale: read.rationale }))) {
      setMessage({ tone: "error", text: SAVE_FAILED });
      return;
    }
    setMessage({ tone: "ok", text: `${ticker} sumado sin fecha de compra.` });
    setPrice(undefined);
    setQuantity(undefined);
    setRationaleDraft(draftOf(undefined));
  };

  return (
    <Card
      id="cartera-nueva-operacion"
      title="Registrar una operación"
      note="Con la fecha y el dólar MEP de cada compra, la cartera separa lo que ganó el activo de lo que se movió el dólar."
    >
      {editNotice && (
        <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-3 py-2 text-[0.8125rem] text-[var(--ink-primary)]">
          <span>{editNotice}</span>
          {onCancelEdit && (
            <button type="button" onClick={onCancelEdit} className="cursor-pointer font-medium underline decoration-[var(--border-strong)] underline-offset-4 hover:opacity-80">
              Cancelar edición
            </button>
          )}
        </div>
      )}
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="flex flex-wrap gap-2">
          <Segmented label="Tipo de activo" options={CLASS_OPTIONS} value={assetClass} onChange={pickClass} />
          <Segmented
            label="Qué registrar"
            options={[
              { value: "BUY", label: "Compra" },
              { value: "SELL", label: "Venta" },
              ...(isBond ? [] : [{ value: "INCOME" as const, label: "Cobro" }]),
            ]}
            value={side}
            onChange={setSide}
          />
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))]">
          {isBond ? (
            <Field id="pf-ticker" label="Bono u ON">
              <select id="pf-ticker" value={ticker} onChange={(e) => setTicker(e.target.value)} className={FIELD}>
                {tickers.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Field id="pf-symbol" label={assetClass === "fci" ? "Nombre del fondo" : "Símbolo"}>
              <input
                id="pf-symbol"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                list="pf-symbol-options"
                autoComplete="off"
                placeholder={assetClass === "cedear" ? "AAPL" : assetClass === "stock" ? "GGAL" : ""}
                className={`${FIELD} uppercase placeholder:normal-case placeholder:text-[var(--ink-muted)]`}
              />
              <datalist id="pf-symbol-options">
                {symbolOptions.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </Field>
          )}

          {isBond ? (
            <Field id="pf-species" label="Especie">
              <select
                id="pf-species"
                value={species}
                onChange={(e) => setSpecies(e.target.value as CalculatorSpecies)}
                className={FIELD}
              >
                <option value="ars">Pesos</option>
                <option value="mep">Dólar MEP (D)</option>
                <option value="ccl">Dólar cable (C)</option>
              </select>
            </Field>
          ) : (
            <Field id="pf-currency" label="Moneda">
              <select id="pf-currency" value={currency} onChange={(e) => setCurrency(e.target.value as Ccy)} className={FIELD}>
                <option value="ARS">Pesos</option>
                <option value="USD">Dólares</option>
              </select>
            </Field>
          )}

          <Field id="pf-trade-date" label="Fecha">
            <input
              id="pf-trade-date"
              type="date"
              value={date}
              max={todayISO}
              onChange={(e) => {
                setDate(e.target.value);
                setFxMep(undefined);
                setFxCcl(undefined);
              }}
              className={FIELD}
            />
          </Field>

          {isBond && (
            <Field
              id="pf-trade-term"
              label="Plazo"
              hint={validDate && `Liquida el ${formatDateAR(tradeSettlementDate({ date: validDate, settlementTerm: term }))}`}
            >
              <select id="pf-trade-term" value={term} onChange={(e) => setTerm(e.target.value as TradeSettlementTerm)} className={FIELD}>
                <option value="24H">24 horas</option>
                <option value="CI">Contado inmediato</option>
              </select>
            </Field>
          )}

          {isIncome ? (
            <Field id="pf-amount" label="Importe neto">
              <NumericInput id="pf-amount" value={amount} allowEmpty comma thousands min={0} onChange={setAmount} className={NUMBER_FIELD} ariaLabel="Importe neto" />
            </Field>
          ) : (
            <>
              <Field id="pf-nominal" label={isBond ? "Valor nominal" : assetClass === "fci" ? "Cuotapartes" : "Cantidad"}>
                <NumericInput
                  id="pf-nominal"
                  value={quantity}
                  allowEmpty comma thousands
                  min={0}
                  onChange={setQuantity}
                  className={NUMBER_FIELD}
                  ariaLabel="Cantidad"
                />
              </Field>
              <Field
                id="pf-cost"
                label={isBond ? "Precio cada 100" : "Precio por unidad"}
                hint={
                  suggestedPrice !== null && price === undefined ? (
                    <button
                      type="button"
                      onClick={() => setPrice(Number(suggestedPrice.toFixed(2)))}
                      className="cursor-pointer underline hover:text-[var(--ink-primary)]"
                    >
                      Usar {formatNumberAR(suggestedPrice, 2)}, el de ahora
                    </button>
                  ) : undefined
                }
              >
                <NumericInput id="pf-cost" value={price} allowEmpty comma thousands min={0} onChange={setPrice} className={NUMBER_FIELD} ariaLabel="Precio de la operación" />
              </Field>
              <Field id="pf-fee" label="Gastos, en %">
                <NumericInput id="pf-fee" value={feePct} allowEmpty comma min={0} max={20} placeholder="0" onChange={setFeePct} className={NUMBER_FIELD} ariaLabel="Gastos en porcentaje" />
              </Field>
            </>
          )}

          <Field
            id="pf-fx-mep"
            label="Dólar MEP del día"
            hint={
              fxMep === undefined && isPast
                ? isMepLoading
                  ? "Buscando el cierre de esa fecha"
                  : suggestedMep !== null
                    ? "Cierre de AL30 y AL30D"
                    : "Sin dato de esa fecha: cargalo a mano"
                : undefined
            }
          >
            <NumericInput
              id="pf-fx-mep"
              value={mep === null ? undefined : Number(mep.toFixed(2))}
              allowEmpty comma thousands
              min={0}
              onChange={setFxMep}
              className={NUMBER_FIELD}
              ariaLabel="Dólar MEP del día"
            />
          </Field>

          {isCclBond && (
            <Field
              id="pf-fx-ccl"
              label="Dólar CCL del día"
              hint={
                fxCcl === undefined && isPast
                  ? isMepLoading
                    ? "Buscando el cierre de esa fecha"
                    : suggestedCcl !== null
                      ? "Cierre de AL30 y AL30C"
                      : "Sin dato de esa fecha: cargalo a mano"
                  : undefined
              }
            >
              <NumericInput
                id="pf-fx-ccl"
                value={ccl === null ? undefined : Number(ccl.toFixed(2))}
                allowEmpty comma thousands
                min={0}
                onChange={setFxCcl}
                className={NUMBER_FIELD}
                ariaLabel="Dólar CCL del día"
              />
            </Field>
          )}
        </div>

        {!isIncome && (
          <div className="mt-3">
            <RationaleFields idPrefix="pf-trade" draft={rationaleDraft} onChange={setRationaleDraft} todayISO={todayISO} />
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <button
            id="pf-add-btn"
            type="submit"
            className="accent-solid inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-[0.8125rem] font-semibold"
          >
            <Plus aria-hidden className="h-4 w-4" />
            Registrar
          </button>
          {isBond && side === "BUY" && (
            <button
              type="button"
              onClick={addUndated}
              className="cursor-pointer text-[0.8125rem] text-[var(--ink-secondary)] underline hover:text-[var(--ink-primary)]"
            >
              Cargar solo la tenencia, sin fecha
            </button>
          )}
          {message && (
            <p
              role={message.tone === "error" ? "alert" : "status"}
              className={`text-[0.8125rem] ${message.tone === "error" ? "text-[var(--signal-neg)]" : "text-[var(--ink-secondary)]"}`}
            >
              {message.text}
            </p>
          )}
        </div>
      </form>
    </Card>
  );
}
