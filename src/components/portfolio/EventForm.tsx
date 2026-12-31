"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { NumericInput } from "@/components/NumericInput";
import { CASH_NAME } from "@/engine/portfolio/portfolioState";
import { formatDateAR, formatMoney, formatNumberAR } from "@/lib/format";
import { catalogMapOf, makeAssetInstrument, makeBondInstrument, type InstrumentClass } from "@/lib/portfolio/eventAdapters";
import { caucionInterest, caucionMaturity, draftsFrom, EVENT_LABEL, type EventForm as FormValues, type EventFormPrefill, type EventKind } from "@/lib/portfolio/eventForms";
import { isValidIsoDate } from "@/lib/isoDate";
import { isoToDayNum } from "@/lib/calendarAR";
import { useMepHistory } from "@/lib/portfolio/useMepHistory";
import type { Ccy } from "@/types/portfolio";
import type { CashCurrency, FeeOrTaxKind, InstrumentRef } from "@/types/portfolioV2";
import type { BondCatalogItem, CalculatorSpecies, LiveFxSnapshot } from "@/types/turbonos";
import type { PortfolioV2Reading } from "./context";
import { FIELD_CLASS, PRIMARY_BUTTON } from "./AssetForm";
import { usePortfolio } from "./PortfolioProvider";
import { Card } from "./ui";

const NUMBER_CLASS = "min-h-9 w-full px-2 text-[0.8125rem]";
const CURRENCIES = Object.entries(CASH_NAME) as Array<[CashCurrency, string]>;
const KIND_GROUPS: ReadonlyArray<{ label: string; kinds: readonly EventKind[] }> = [
  { label: "Plata", kinds: ["DEPOSIT", "WITHDRAWAL", "FX_CONVERSION"] },
  { label: "Cauciones", kinds: ["CAUCION_OPEN", "CAUCION_MATURE"] },
  { label: "Papeles", kinds: ["TRANSFER_IN", "TRANSFER_OUT", "SPLIT"] },
  { label: "Otros", kinds: ["FEE", "TAX", "ADJUST"] },
];
const TAX_KINDS: ReadonlyArray<{ value: FeeOrTaxKind; label: string }> = [
  { value: "iigg", label: "Ganancias" },
  { value: "withholding", label: "Retención" },
  { value: "iva", label: "IVA" },
  { value: "sellos", label: "Sellos" },
  { value: "other", label: "Otro" },
];
const HINT: Record<EventKind, string> = {
  DEPOSIT: "Plata que entró al broker desde afuera. Para un saldo que ya tenías, poné la fecha en que lo tenías.",
  WITHDRAWAL: "Plata que sacaste del broker.",
  FX_CONVERSION: "Comprar o vender dólares, o pasar de MEP a cable. No es un aporte ni un retiro.",
  CAUCION_OPEN: "Caución colocadora. El interés se cuenta día por día hasta el vencimiento.",
  CAUCION_MATURE: "Devuelve el capital y el interés a la caja.",
  TRANSFER_IN: "Papeles que llegaron de otro broker, sin pagarlos. Cuentan como un aporte.",
  TRANSFER_OUT: "Papeles que se fueron. A otra cuenta de esta cartera van con su costo.",
  SPLIT: "Solo si la app no lo trae: la mayoría de los splits llegan con la historia de precios.",
  FEE: "Un gasto que no es de una operación, como el mantenimiento de la cuenta.",
  TAX: "Un impuesto que no vino descontado de un cobro.",
  ADJUST: "Corrige una diferencia con el resumen del broker. Queda en el libro con su motivo.",
};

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

const CLASSES: ReadonlyArray<{ value: "bond" | InstrumentClass; label: string }> = [
  { value: "bond", label: "Bono u ON" },
  { value: "cedear", label: "CEDEAR" },
  { value: "stock", label: "Acción" },
  { value: "fci", label: "Fondo" },
  { value: "other", label: "Otro" },
];

/** Todo lo que mueve la cartera y no es una compra, una venta ni un cobro. */
export function EventForm({
  v2,
  catalog,
  liveFx,
  sessionISO,
  todayISO,
  kind,
  onKind,
  initialCaucionId = "",
  initialDraft,
  editNotice,
  onCancelEdit,
  onSaved,
}: {
  v2: PortfolioV2Reading;
  catalog: BondCatalogItem[];
  liveFx: LiveFxSnapshot;
  sessionISO: string;
  todayISO: string;
  kind: EventKind;
  onKind: (kind: EventKind) => void;
  /** La caución que se quiere registrar como vencida. */
  initialCaucionId?: string;
  initialDraft?: EventFormPrefill;
  editNotice?: string | null;
  onCancelEdit?: () => void;
  onSaved?: () => void;
}) {
  const { store, state } = usePortfolio();
  // Una caución que ya venció se registra con su fecha, no con la de hoy.
  const [date, setDate] = useState(
    () =>
      initialDraft?.date ??
      v2.unified.cash.openCauciones.find((c) => c.eventId === initialCaucionId && c.maturityDate <= todayISO)?.maturityDate ??
      todayISO
  );
  const [accountChoice, setAccountChoice] = useState<string | null>(initialDraft?.accountId ?? null);
  const [currency, setCurrency] = useState<CashCurrency>(initialDraft?.currency ?? "ARS");
  const [toCurrency, setToCurrency] = useState<CashCurrency>(initialDraft?.toCurrency ?? "USD_MEP");
  const [numbers, setNumbers] = useState<Partial<Record<"amount" | "toAmount" | "quantity" | "cost" | "tnaPct" | "termDays" | "ratio" | "delta", number>>>(
    () => initialDraft?.numbers ?? {}
  );
  const [taxKind, setTaxKind] = useState<FeeOrTaxKind>(initialDraft?.taxKind ?? "iigg");
  const [description, setDescription] = useState(initialDraft?.description ?? "");
  const [toAccountId, setToAccountId] = useState(initialDraft?.toAccountId ?? "");
  const [heldId, setHeldId] = useState(initialDraft?.heldId ?? "");
  const [caucionId, setCaucionId] = useState(initialCaucionId);
  const [newClass, setNewClass] = useState<"bond" | InstrumentClass>(initialDraft?.newClass ?? "bond");
  const [ticker, setTicker] = useState(initialDraft?.ticker ?? "AL30");
  const [species, setSpecies] = useState<CalculatorSpecies>(initialDraft?.species ?? "mep");
  const [symbol, setSymbol] = useState(initialDraft?.symbol ?? "");
  const [assetCurrency, setAssetCurrency] = useState<Ccy>(initialDraft?.assetCurrency ?? "ARS");
  const [isAdjustingCash, setIsAdjustingCash] = useState(initialDraft?.isAdjustingCash ?? true);
  const [message, setMessage] = useState<{ isError: boolean; text: string } | null>(null);

  const accountId = [accountChoice, state.accountId, state.accounts[0]?.id].find((id) => id && state.accounts.some((a) => a.id === id)) ?? "";
  const catalogMap = useMemo(() => catalogMapOf(catalog), [catalog]);
  const tickers = useMemo(() => catalog.map((b) => b.ticker).sort((a, b) => a.localeCompare(b)), [catalog]);
  const held = v2.unified.lots.filter(
    (l) => l.accountId === accountId && l.quantity > 0 && (kind !== "SPLIT" || l.instrument.assetKind === "stock" || l.instrument.assetKind === "cedear")
  );
  const lot = held.find((l) => l.instrument.instrumentId === heldId) ?? held[0] ?? null;
  const cauciones = v2.unified.cash.openCauciones.filter((c) => state.accountId === null || c.accountId === state.accountId);
  const caucion = cauciones.find((c) => c.eventId === caucionId) ?? cauciones[0] ?? null;

  const isPast = isValidIsoDate(date) && date < sessionISO;
  const { mepAt, cclAt } = useMepHistory(isPast);
  const fx = isPast ? { mep: mepAt(date), ccl: cclAt(date), isLive: false } : { mep: liveFx.mep, ccl: liveFx.ccl, isLive: true };

  const isPicking = kind === "TRANSFER_OUT" || kind === "SPLIT" || (kind === "ADJUST" && !isAdjustingCash);
  const newInstrument = (): InstrumentRef | null => {
    if (newClass === "bond") return makeBondInstrument(ticker, species, catalogMap);
    const clean = symbol.trim().toUpperCase();
    return clean ? makeAssetInstrument(newClass, clean, assetCurrency) : null;
  };
  // El interés pactado, hasta que se escriba el que se cobró.
  const amount = numbers.amount ?? (kind === "CAUCION_MATURE" ? (caucion ? Number(caucion.expectedGrossInterest.toFixed(2)) : undefined) : undefined);
  const set = (key: keyof typeof numbers) => (value: number | undefined) => setNumbers((n) => ({ ...n, [key]: value }));
  const number = (key: keyof typeof numbers, label: string, extra: { hint?: ReactNode; min?: number; value?: number } = {}) => (
    <Field id={`pf-ev-${key}`} label={label} hint={extra.hint}>
      <NumericInput id={`pf-ev-${key}`} value={extra.value ?? numbers[key]} allowEmpty comma thousands min={extra.min ?? 0} onChange={set(key)} className={NUMBER_CLASS} ariaLabel={label} />
    </Field>
  );
  const currencySelect = (id: string, label: string, value: CashCurrency, onChange: (c: CashCurrency) => void) => (
    <Field id={id} label={label}>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as CashCurrency)} className={FIELD_CLASS}>
        {CURRENCIES.map(([c, name]) => (
          <option key={c} value={c}>
            {name}
          </option>
        ))}
      </select>
    </Field>
  );

  const pickKind = (next: EventKind) => {
    onKind(next);
    setNumbers({});
    setMessage(null);
  };
  const submit = async () => {
    const form: FormValues = {
      kind,
      date,
      accountId,
      currency,
      toCurrency,
      ...numbers,
      amount,
      instrument: kind === "TRANSFER_IN" ? newInstrument() : isPicking ? (lot?.instrument ?? null) : null,
      toAccountId: toAccountId || null,
      lot: isPicking ? lot : null,
      adjustsAsset: isPicking && kind === "ADJUST",
      caucion,
      taxKind,
      description,
    };
    const result = draftsFrom(form, fx, todayISO);
    if (!result.ok) return setMessage({ isError: true, text: result.error });
    // Sin ninguna cuenta todavía, la primera se crea al guardar.
    const drafts = accountId ? result.drafts : result.drafts.map((d) => ({ ...d, accountId: undefined }));
    const isSaved = await store.addEvents(drafts);
    if (!isSaved) return setMessage({ isError: true, text: "No se pudo guardar. Mirá el aviso de arriba." });
    setMessage({ isError: false, text: `${EVENT_LABEL[kind]}: registro guardado.` });
    setNumbers({});
    setDescription("");
    onSaved?.();
  };

  const termEnd = kind === "CAUCION_OPEN" && isValidIsoDate(date) && numbers.termDays ? caucionMaturity(date, numbers.termDays) : null;
  const needsCurrency = ["DEPOSIT", "WITHDRAWAL", "FEE", "TAX", "CAUCION_OPEN"].includes(kind) || (kind === "ADJUST" && isAdjustingCash);

  return (
    <Card id="cartera-otros-movimientos" title="Depósitos, cauciones y otros movimientos" note={HINT[kind]}>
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
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
          <Field id="pf-ev-kind" label="Movimiento">
            <select id="pf-ev-kind" value={kind} onChange={(e) => pickKind(e.target.value as EventKind)} className={FIELD_CLASS}>
              {KIND_GROUPS.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.kinds.map((k) => (
                    <option key={k} value={k}>
                      {EVENT_LABEL[k]}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
          <Field id="pf-ev-date" label={kind === "CAUCION_MATURE" ? "Fecha de cobro" : "Fecha"}>
            <input id="pf-ev-date" type="date" value={date} max={todayISO} onChange={(e) => setDate(e.target.value)} className={FIELD_CLASS} />
          </Field>
          {state.accounts.length > 1 && kind !== "CAUCION_MATURE" && (
            <Field id="pf-ev-account" label={kind === "TRANSFER_OUT" ? "Desde la cuenta" : "Cuenta"}>
              <select id="pf-ev-account" value={accountId} onChange={(e) => setAccountChoice(e.target.value)} className={FIELD_CLASS}>
                {state.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {kind === "ADJUST" && (
            <Field id="pf-ev-target" label="Qué se ajusta">
              <select id="pf-ev-target" value={isAdjustingCash ? "cash" : "asset"} onChange={(e) => setIsAdjustingCash(e.target.value === "cash")} className={FIELD_CLASS}>
                <option value="cash">Un saldo</option>
                <option value="asset">La cantidad de un papel</option>
              </select>
            </Field>
          )}
          {needsCurrency && currencySelect("pf-ev-currency", "Moneda", currency, setCurrency)}
          {kind === "TAX" && (
            <Field id="pf-ev-tax" label="Impuesto">
              <select id="pf-ev-tax" value={taxKind} onChange={(e) => setTaxKind(e.target.value as FeeOrTaxKind)} className={FIELD_CLASS}>
                {TAX_KINDS.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {["DEPOSIT", "WITHDRAWAL", "FEE", "TAX"].includes(kind) && number("amount", "Importe")}
          {kind === "FX_CONVERSION" && (
            <>
              {currencySelect("pf-ev-currency", "Salió", currency, setCurrency)}
              {number("amount", "Importe que salió")}
              {currencySelect("pf-ev-to", "Entró", toCurrency, setToCurrency)}
              {number("toAmount", "Importe que entró", {
                hint:
                  numbers.amount && numbers.toAmount && (currency === "ARS") !== (toCurrency === "ARS")
                    ? `A ${formatMoney(currency === "ARS" ? numbers.amount / numbers.toAmount : numbers.toAmount / numbers.amount, "ARS")} por dólar`
                    : undefined,
              })}
            </>
          )}
          {kind === "CAUCION_OPEN" && (
            <>
              {number("amount", "Capital colocado")}
              {number("tnaPct", "TNA, en %")}
              {number("termDays", "Plazo, en días", {
                hint:
                  termEnd &&
                  `Vence el ${formatDateAR(termEnd)}${
                    numbers.amount && numbers.tnaPct !== undefined
                      ? `, con ${formatMoney(caucionInterest(numbers.amount, numbers.tnaPct, isoToDayNum(termEnd) - isoToDayNum(date)), currency === "ARS" ? "ARS" : "USD")} de interés`
                      : ""
                  }`,
              })}
            </>
          )}
          {kind === "CAUCION_MATURE" && (
            <>
              <Field id="pf-ev-caucion" label="Caución">
                <select id="pf-ev-caucion" value={caucion?.eventId ?? ""} onChange={(e) => setCaucionId(e.target.value)} className={FIELD_CLASS} disabled={!caucion}>
                  {!caucion && <option value="">No hay ninguna abierta</option>}
                  {cauciones.map((c) => (
                    <option key={c.eventId} value={c.eventId}>
                      {formatMoney(c.principal, c.currency === "ARS" ? "ARS" : "USD", false, 0)}, vence {formatDateAR(c.maturityDate)}
                    </option>
                  ))}
                </select>
              </Field>
              {number("amount", "Interés cobrado", { value: amount })}
            </>
          )}
          {kind === "TRANSFER_IN" && (
            <>
              <Field id="pf-ev-class" label="Tipo de activo">
                <select id="pf-ev-class" value={newClass} onChange={(e) => setNewClass(e.target.value as typeof newClass)} className={FIELD_CLASS}>
                  {CLASSES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </Field>
              {newClass === "bond" ? (
                <>
                  <Field id="pf-ev-ticker" label="Bono u ON">
                    <select id="pf-ev-ticker" value={ticker} onChange={(e) => setTicker(e.target.value)} className={FIELD_CLASS}>
                      {tickers.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </Field>
                  <Field id="pf-ev-species" label="Especie">
                    <select id="pf-ev-species" value={species} onChange={(e) => setSpecies(e.target.value as CalculatorSpecies)} className={FIELD_CLASS}>
                      <option value="ars">Pesos</option>
                      <option value="mep">Dólar MEP (D)</option>
                      <option value="ccl">Dólar cable (C)</option>
                    </select>
                  </Field>
                </>
              ) : (
                <>
                  <Field id="pf-ev-symbol" label={newClass === "fci" ? "Nombre del fondo" : "Símbolo"}>
                    <input id="pf-ev-symbol" value={symbol} autoComplete="off" onChange={(e) => setSymbol(e.target.value)} className={`${FIELD_CLASS} uppercase`} />
                  </Field>
                  <Field id="pf-ev-asset-currency" label="Moneda">
                    <select id="pf-ev-asset-currency" value={assetCurrency} onChange={(e) => setAssetCurrency(e.target.value as Ccy)} className={FIELD_CLASS}>
                      <option value="ARS">Pesos</option>
                      <option value="USD">Dólares</option>
                    </select>
                  </Field>
                </>
              )}
              {number("quantity", newClass === "bond" ? "Valor nominal" : "Cantidad")}
              {number("cost", "Costo total de compra", { hint: "Opcional. Sin costo no se mide el resultado." })}
            </>
          )}
          {isPicking && (
            <Field id="pf-ev-held" label="Activo" hint={lot ? `Tenés ${formatNumberAR(lot.quantity, Number.isInteger(lot.quantity) ? 0 : 2)}` : undefined}>
              <select id="pf-ev-held" value={lot?.instrument.instrumentId ?? ""} onChange={(e) => setHeldId(e.target.value)} className={FIELD_CLASS} disabled={!lot}>
                {!lot && <option value="">No hay ninguno en esta cuenta</option>}
                {held.map((l) => (
                  <option key={l.key} value={l.instrument.instrumentId}>
                    {l.instrument.symbol}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {kind === "TRANSFER_OUT" && (
            <>
              {number("quantity", "Cantidad")}
              <Field id="pf-ev-to-account" label="A dónde fue">
                <select id="pf-ev-to-account" value={toAccountId} onChange={(e) => setToAccountId(e.target.value)} className={FIELD_CLASS}>
                  <option value="">Fuera de esta cartera</option>
                  {state.accounts
                    .filter((a) => a.id !== accountId)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                </select>
              </Field>
            </>
          )}
          {kind === "SPLIT" && number("ratio", "Unidades nuevas por cada 1", { hint: "Split 3 a 1: 3. Contrasplit 1 a 10: 0,1." })}
          {kind === "ADJUST" && number("delta", isAdjustingCash ? "Diferencia" : "Diferencia de cantidad", { hint: isAdjustingCash ? "Con signo menos si sobra." : "Con signo menos si sobra. Mantiene tu costo por unidad.", min: -1e15 })}
          <Field id="pf-ev-note" label={kind === "ADJUST" ? "Motivo" : kind === "FEE" || kind === "TAX" ? "Concepto" : "Nota (opcional)"}>
            <input id="pf-ev-note" value={description} maxLength={140} autoComplete="off" onChange={(e) => setDescription(e.target.value)} className={FIELD_CLASS} />
          </Field>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <button type="submit" className={PRIMARY_BUTTON}>
            <Plus aria-hidden className="h-4 w-4" />
            Registrar
          </button>
          {message && (
            <p role={message.isError ? "alert" : "status"} className={`text-[0.8125rem] ${message.isError ? "text-[var(--signal-neg)]" : "text-[var(--ink-secondary)]"}`}>
              {message.text}
            </p>
          )}
        </div>
      </form>
    </Card>
  );
}
