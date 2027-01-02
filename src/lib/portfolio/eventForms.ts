import { resolveActiveEvents, resolveSettlementDate } from "@/engine/portfolio/events";
import { cashName } from "@/engine/portfolio/portfolioState";
import { adjustFollowingBusinessDay, isoToDayNum } from "@/lib/calendarAR";
import { formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { isValidIsoDate } from "@/lib/isoDate";
import type { InstrumentClass } from "@/lib/portfolio/eventAdapters";
import type { EventDraft } from "@/lib/portfolio/portfolioStore";
import type { Ccy } from "@/types/portfolio";
import type {
  CashCurrency,
  FeeOrTaxKind,
  FxSnapshotRef,
  InstrumentRef,
  OpenCaucionState,
  PortfolioEvent,
  TradeRationale,
  UnifiedPositionLot,
} from "@/types/portfolioV2";
import type { BondCatalogItem, CalculatorSpecies, TradeSettlementTerm } from "@/types/turbonos";
import { addDays, format, parseISO } from "date-fns";

/**
 * Del formulario al evento, y del evento a lo que se lee en el libro. Acá se valida: un evento que entra al
 * libro no se edita, así que lo que está mal se rechaza antes de guardarlo.
 */

export type EventKind = Exclude<PortfolioEvent["type"], "BUY" | "SELL" | "COUPON" | "AMORTIZATION" | "DIVIDEND">;

export const EVENT_LABEL: Record<PortfolioEvent["type"], string> = {
  BUY: "Compra",
  SELL: "Venta",
  DEPOSIT: "Depósito",
  WITHDRAWAL: "Retiro",
  TRANSFER_IN: "Transferencia recibida",
  TRANSFER_OUT: "Transferencia enviada",
  FX_CONVERSION: "Cambio de moneda",
  COUPON: "Cupón",
  AMORTIZATION: "Amortización",
  DIVIDEND: "Dividendo",
  FEE: "Gasto",
  TAX: "Impuesto",
  SPLIT: "Split",
  CAUCION_OPEN: "Caución colocada",
  CAUCION_MATURE: "Vencimiento de caución",
  ADJUST: "Ajuste",
};

export const eventName = (ev: PortfolioEvent): string => {
  if (ev.type === "TRANSFER_IN" && ev.snapshot) return "Tenencia sin fecha";
  if (ev.type === "DEPOSIT" && ev.snapshot) return "Saldo inicial";
  if (ev.type === "ADJUST" && ev.coveredSnapshot) return "Tenencia que no cuenta";
  if (ev.type === "ADJUST" && ev.income) return ev.income.kind === "INTEREST" ? "Renta" : "Cobro";
  return EVENT_LABEL[ev.type];
};

export interface EventForm {
  kind: EventKind;
  date: string;
  accountId: string;
  currency: CashCurrency;
  amount?: number;
  /** Cambio de moneda: lo que entró. */
  toCurrency: CashCurrency;
  toAmount?: number;
  instrument: InstrumentRef | null;
  quantity?: number;
  /** Transferencia recibida: costo total de compra, en la moneda del papel. */
  cost?: number;
  /** Transferencia enviada: la cuenta de esta cartera que la recibe. null: salió de la cartera. */
  toAccountId: string | null;
  /** Lo que se tiene del papel en la cuenta que envía, para llevar el costo. */
  lot: UnifiedPositionLot | null;
  tnaPct?: number;
  termDays?: number;
  caucion: OpenCaucionState | null;
  /** Split: cuántas unidades nuevas hay por cada una de antes. */
  ratio?: number;
  taxKind: FeeOrTaxKind;
  /** Ajuste: con signo. */
  delta?: number;
  /** El ajuste es sobre un papel, no sobre la caja. */
  adjustsAsset?: boolean;
  description: string;
}

export interface FxOfDay {
  mep: number | null;
  ccl: number | null;
  isLive: boolean;
}

export type DraftResult = { ok: true; drafts: EventDraft[] } | { ok: false; error: string };

const positive = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v) && v > 0;

/** ACT/365, como cotiza BYMA. */
export const caucionInterest = (principal: number, tnaPct: number, days: number): number => (principal * tnaPct * days) / 36_500;

/** Vence al hábil siguiente si el plazo termina en feriado o fin de semana. */
export const caucionMaturity = (date: string, termDays: number): string =>
  adjustFollowingBusinessDay(format(addDays(parseISO(date), Math.round(termDays)), "yyyy-MM-dd"));

/** Saca el costo de una cuenta y lo lleva a la otra en la misma proporción que los nominales. */
function carriedCost(lot: UnifiedPositionLot | null, quantity: number) {
  const share = lot && lot.quantity > 0 ? quantity / lot.quantity : 0;
  const part = (v: number | null | undefined) => (lot && v !== null && v !== undefined ? v * share : null);
  return { carryCostArs: part(lot?.openCostArs), carryCostUsdMep: part(lot?.openCostUsdMep), carryCostNative: part(lot?.openCostNative) };
}

export function draftsFrom(form: EventForm, fx: FxOfDay, todayISO: string): DraftResult {
  const fail = (error: string): DraftResult => ({ ok: false, error });
  const { kind, date, currency, amount, instrument, quantity } = form;
  if (!isValidIsoDate(date) || date > todayISO) return fail("Revisá la fecha: no puede ser posterior a hoy.");
  const fxRefs: FxSnapshotRef = {
    mep: fx.mep,
    ccl: fx.ccl,
    a3500: null,
    source: fx.mep === null && fx.ccl === null ? "legacy_missing" : fx.isLive ? "live" : "al30_close",
    asOf: date,
  };
  const note = form.description.trim();
  const base = {
    accountId: form.accountId,
    tradeDate: date,
    settlementDate: resolveSettlementDate(date, "CI"),
    settlementTerm: "CI" as const,
    settlementCurrency: currency,
    fxRefs,
    ...(note ? { note } : {}),
  };
  const one = (draft: EventDraft): DraftResult => ({ ok: true, drafts: [draft] });

  switch (kind) {
    case "DEPOSIT":
    case "WITHDRAWAL":
      return positive(amount) ? one({ ...base, type: kind, cashCurrency: currency, amount }) : fail("Falta el importe.");
    case "FEE":
      return positive(amount) ? one({ ...base, type: "FEE", amount, description: note || "Gasto" }) : fail("Falta el importe.");
    case "TAX":
      return positive(amount) ? one({ ...base, type: "TAX", amount, taxKind: form.taxKind, description: note || "Impuesto" }) : fail("Falta el importe.");
    case "FX_CONVERSION": {
      if (!positive(amount) || !positive(form.toAmount)) return fail("Faltan los dos importes: el que salió y el que entró.");
      if (currency === form.toCurrency) return fail("Elegí dos monedas distintas.");
      const isBuyingDollars = currency === "ARS";
      return one({
        ...base,
        type: "FX_CONVERSION",
        fromCurrency: currency,
        fromAmount: amount,
        toCurrency: form.toCurrency,
        toAmount: form.toAmount,
        impliedRate: isBuyingDollars ? amount / form.toAmount : form.toAmount / amount,
      });
    }
    case "TRANSFER_IN": {
      if (!instrument) return fail("Falta el activo.");
      if (!positive(quantity)) return fail("Falta la cantidad.");
      const { quoteCurrency } = instrument;
      const cost = positive(form.cost) ? form.cost : null;
      const rate = quoteCurrency === "ARS" ? 1 : quoteCurrency === "USD_MEP" ? fx.mep : fx.ccl;
      const ars = cost !== null && rate !== null ? cost * rate : null;
      return one({
        ...base,
        settlementCurrency: quoteCurrency,
        type: "TRANSFER_IN",
        instrument,
        quantity,
        carryCostArs: ars,
        carryCostUsdMep: quoteCurrency === "USD_MEP" ? cost : ars !== null && fx.mep !== null ? ars / fx.mep : null,
        carryCostNative: cost,
      });
    }
    case "TRANSFER_OUT": {
      if (!instrument) return fail("Falta el activo.");
      if (!positive(quantity)) return fail("Falta la cantidad.");
      if (!form.lot || quantity > form.lot.quantity + 1e-9) return fail(`En esa cuenta tenés ${formatNumberAR(form.lot?.quantity ?? 0, 0)}: no se puede enviar más que eso.`);
      const shared = { ...base, settlementCurrency: instrument.quoteCurrency, instrument, quantity };
      if (form.toAccountId === null) return one({ ...shared, type: "TRANSFER_OUT" });
      if (form.toAccountId === form.accountId) return fail("Elegí otra cuenta de destino.");
      return {
        ok: true,
        drafts: [
          { ...shared, type: "TRANSFER_OUT", counterpartyAccountId: form.toAccountId },
          { ...shared, accountId: form.toAccountId, type: "TRANSFER_IN", counterpartyAccountId: form.accountId, ...carriedCost(form.lot, quantity) },
        ],
      };
    }
    case "CAUCION_OPEN": {
      const { tnaPct, termDays } = form;
      if (!positive(amount)) return fail("Falta el importe colocado.");
      if (tnaPct === undefined || !(tnaPct >= 0)) return fail("Falta la tasa.");
      if (!positive(termDays)) return fail("Falta el plazo, en días.");
      const maturityDate = caucionMaturity(date, termDays);
      const days = isoToDayNum(maturityDate) - isoToDayNum(date);
      return one({
        ...base,
        type: "CAUCION_OPEN",
        caucionId: crypto.randomUUID(),
        principal: amount,
        tnaPct,
        termDays: days,
        maturityDate,
        expectedGrossInterest: caucionInterest(amount, tnaPct, days),
      });
    }
    case "CAUCION_MATURE": {
      const { caucion } = form;
      if (!caucion) return fail("Elegí la caución que venció.");
      if (date < caucion.openDate) return fail("Venció antes de colocarse: revisá la fecha.");
      if (amount === undefined || !(amount >= 0)) return fail("Falta el interés cobrado.");
      return one({
        ...base,
        accountId: caucion.accountId,
        settlementCurrency: caucion.currency,
        type: "CAUCION_MATURE",
        caucionId: caucion.caucionId,
        principal: caucion.principal,
        grossInterest: amount,
        realizedDate: date,
      });
    }
    case "SPLIT":
      if (!instrument) return fail("Falta la acción o el CEDEAR.");
      if (!positive(form.ratio) || form.ratio === 1) return fail("Falta cuántas unidades nuevas hay por cada una de antes.");
      return one({ ...base, settlementCurrency: instrument.quoteCurrency, type: "SPLIT", instrument, factor: 1 / form.ratio, effectiveDate: date });
    case "ADJUST": {
      const { delta } = form;
      if (form.adjustsAsset && !instrument) return fail("En esta cuenta no hay ningún papel para ajustar.");
      if (delta === undefined || !Number.isFinite(delta) || delta === 0) return fail("Falta la diferencia, con su signo.");
      if (!note) return fail("Contá el motivo: queda en el libro.");
      if (instrument && delta < 0 && (!form.lot || -delta > form.lot.quantity + 1e-9)) return fail("No se puede restar más de lo que hay.");
      return one({
        ...base,
        settlementCurrency: instrument?.quoteCurrency ?? currency,
        type: "ADJUST",
        instrument,
        cashCurrency: instrument ? null : currency,
        quantityDelta: instrument ? delta : null,
        amountDelta: instrument ? null : delta,
        reason: note,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Cómo se lee un evento
// ---------------------------------------------------------------------------

const moneyIn = (amount: number, currency: CashCurrency) => formatMoney(amount, currency === "ARS" ? "ARS" : "USD");

export interface EventView {
  symbol: string;
  detail: string;
  quantity: number | null;
  price: number | null;
  currency: "ARS" | "USD";
  /** Lo que entró (+) o salió (-) de la caja. null: no mueve plata. */
  amount: number | null;
  fees: number;
}

export function viewOf(ev: PortfolioEvent): EventView {
  const currency = ev.settlementCurrency === "ARS" ? "ARS" : "USD";
  const fees = [...ev.fees, ...ev.taxes].reduce((s, l) => s + l.amount, 0);
  const cash = cashName(ev.settlementCurrency);
  const view = (p: Partial<EventView>): EventView => ({ symbol: "", detail: "", quantity: null, price: null, amount: null, currency, fees, ...p });
  switch (ev.type) {
    case "BUY":
      return view({ symbol: ev.instrument.symbol, detail: cash, quantity: ev.quantity, price: ev.unitPrice, amount: -(ev.grossAmount + fees) });
    case "SELL":
      return view({ symbol: ev.instrument.symbol, detail: cash, quantity: ev.quantity, price: ev.unitPrice, amount: ev.grossAmount - fees });
    case "DEPOSIT":
      return view({ detail: cash, amount: ev.amount });
    case "WITHDRAWAL":
      return view({ detail: cash, amount: -ev.amount });
    case "TRANSFER_IN":
      return view({ symbol: ev.instrument.symbol, detail: ev.carryCostNative || ev.carryCostArs ? "" : "sin costo", quantity: ev.quantity });
    case "TRANSFER_OUT":
      return view({ symbol: ev.instrument.symbol, quantity: -ev.quantity });
    case "FX_CONVERSION":
      return view({
        currency: ev.toCurrency === "ARS" ? "ARS" : "USD",
        detail: `${moneyIn(ev.fromAmount, ev.fromCurrency)} de ${cashName(ev.fromCurrency)} a ${cashName(ev.toCurrency)}`,
        amount: ev.toAmount,
      });
    case "COUPON":
    case "AMORTIZATION":
      return view({ symbol: ev.instrument.symbol, detail: `sobre ${formatNumberAR(ev.nominalHeld, 0)} VN`, amount: ev.grossAmount - fees });
    case "DIVIDEND":
      return view({ symbol: ev.instrument.symbol, detail: cash, amount: ev.grossAmount - fees });
    case "FEE":
    case "TAX":
      return view({ detail: ev.description, amount: -ev.amount });
    case "SPLIT":
      return view({ symbol: ev.instrument.symbol, detail: `${formatNumberAR(1 / ev.factor, 4).replace(/,?0+$/, "")} por cada 1` });
    case "CAUCION_OPEN":
      return view({ detail: `${ev.termDays} días al ${formatPct(ev.tnaPct, 2)}`, amount: -ev.principal });
    case "CAUCION_MATURE":
      return view({ detail: `interés de ${moneyIn(ev.grossInterest, ev.settlementCurrency)}`, amount: ev.principal + ev.grossInterest });
    case "ADJUST":
      return view({
        symbol: ev.instrument?.symbol ?? ev.income?.symbol ?? "",
        detail: ev.coveredSnapshot ? `${formatNumberAR(ev.coveredSnapshot.quantity, 0)}, ya están en sus operaciones` : ev.reason,
        quantity: ev.quantityDelta,
        amount: ev.amountDelta,
      });
  }
}

/**
 * Lo que hay que anular junto con `target` para que el libro cierre: la otra punta de una transferencia entre
 * cuentas propias, y el vencimiento de una caución si se anula su colocación.
 */
export function withLinked(target: PortfolioEvent, events: readonly PortfolioEvent[]): PortfolioEvent[] {
  const linked = resolveActiveEvents(events).active.filter((ev) => {
    if (target.type === "CAUCION_OPEN") return ev.type === "CAUCION_MATURE" && ev.accountId === target.accountId && ev.caucionId === target.caucionId;
    if (target.type !== "TRANSFER_IN" && target.type !== "TRANSFER_OUT") return false;
    return (
      (ev.type === "TRANSFER_IN" || ev.type === "TRANSFER_OUT") &&
      ev.type !== target.type &&
      target.counterpartyAccountId === ev.accountId &&
      ev.counterpartyAccountId === target.accountId &&
      ev.tradeDate === target.tradeDate &&
      ev.quantity === target.quantity &&
      ev.instrument.instrumentId === target.instrument.instrumentId
    );
  });
  // Dos transferencias iguales el mismo día: con una alcanza.
  return [target, ...(target.type === "CAUCION_OPEN" ? linked : linked.slice(0, 1))];
}

export interface TradeFormPrefill {
  assetClass: "bond" | "stock" | "cedear" | "fci" | "other";
  side: "BUY" | "SELL" | "INCOME";
  date: string;
  term: TradeSettlementTerm;
  ticker: string;
  species: CalculatorSpecies;
  symbol: string;
  currency: Ccy;
  quantity?: number;
  price?: number;
  amount?: number;
  feePct?: number;
  fxMep?: number;
  fxCcl?: number;
  rationale?: TradeRationale;
}

export interface EventFormPrefill {
  kind: EventKind;
  date: string;
  accountId: string;
  currency: CashCurrency;
  toCurrency: CashCurrency;
  numbers: Partial<Record<"amount" | "toAmount" | "quantity" | "cost" | "tnaPct" | "termDays" | "ratio" | "delta", number>>;
  taxKind: FeeOrTaxKind;
  description: string;
  toAccountId: string;
  heldId: string;
  newClass: "bond" | InstrumentClass;
  ticker: string;
  species: CalculatorSpecies;
  symbol: string;
  assetCurrency: Ccy;
  isAdjustingCash: boolean;
}

export type ReEditPrefill = { target: "trade"; draft: TradeFormPrefill } | { target: "event"; draft: EventFormPrefill };

const speciesOfRef = (ref: InstrumentRef): CalculatorSpecies =>
  ref.quoteCurrency === "ARS" ? "ars" : ref.quoteCurrency === "USD_CCL" ? "ccl" : "mep";

const nonBondClassOf = (kind: InstrumentRef["assetKind"]): InstrumentClass =>
  kind === "stock" || kind === "cedear" || kind === "fci" ? kind : "other";

/**
 * Convierte un evento manual vigente en los valores iniciales del formulario que corresponde para "Anular y editar".
 * Devuelve `null` para snapshots, flujos automáticos, reversiones, cupones, amortizaciones y vencimientos de caución.
 */
export function prefillFromEvent(ev: PortfolioEvent, catalogMap: ReadonlyMap<string, BondCatalogItem>): ReEditPrefill | null {
  if (
    ev.snapshot ||
    ev.source === "system_flow" ||
    ev.reversesEventId !== null ||
    ev.type === "COUPON" ||
    ev.type === "AMORTIZATION" ||
    ev.type === "CAUCION_MATURE"
  ) {
    return null;
  }

  const baseEventDraft = (override: Partial<EventFormPrefill> & { kind: EventKind }): ReEditPrefill => ({
    target: "event",
    draft: {
      date: ev.tradeDate,
      accountId: ev.accountId,
      currency: ev.settlementCurrency,
      toCurrency: ev.settlementCurrency === "ARS" ? "USD_MEP" : "ARS",
      numbers: {},
      taxKind: "iigg",
      description: ev.note ?? "",
      toAccountId: "",
      heldId: "",
      newClass: "bond",
      ticker: "AL30",
      species: "mep",
      symbol: "",
      assetCurrency: "ARS",
      isAdjustingCash: true,
      ...override,
    },
  });

  switch (ev.type) {
    case "BUY":
    case "SELL": {
      const totalFees = [...ev.fees, ...ev.taxes].reduce((s, l) => s + l.amount, 0);
      const feePct = ev.grossAmount > 0 && totalFees > 0 ? Number(((totalFees / ev.grossAmount) * 100).toFixed(4)) : undefined;
      const rationale = ev.rationale ? { rationale: ev.rationale } : {};
      const isCatalogBond =
        (ev.instrument.assetKind === "bond" || ev.instrument.assetKind === "on" || ev.instrument.assetKind === "provincial") &&
        catalogMap.has(ev.instrument.symbol);
      if (isCatalogBond) {
        return {
          target: "trade",
          draft: {
            assetClass: "bond",
            side: ev.type,
            date: ev.tradeDate,
            term: ev.settlementTerm === "CI" ? "CI" : "24H",
            ticker: ev.instrument.symbol,
            species: speciesOfRef(ev.instrument),
            symbol: "",
            currency: ev.settlementCurrency === "ARS" ? "ARS" : "USD",
            quantity: ev.quantity,
            price: ev.unitPrice,
            feePct,
            fxMep: ev.fxRefs.mep ?? undefined,
            fxCcl: ev.fxRefs.ccl ?? undefined,
            ...rationale,
          },
        };
      }
      return {
        target: "trade",
        draft: {
          assetClass: nonBondClassOf(ev.instrument.assetKind),
          side: ev.type,
          date: ev.tradeDate,
          term: "24H",
          ticker: "AL30",
          species: "mep",
          symbol: ev.instrument.symbol,
          currency: ev.settlementCurrency === "ARS" ? "ARS" : "USD",
          quantity: ev.quantity,
          price: ev.unitPrice,
          feePct,
          fxMep: ev.fxRefs.mep ?? undefined,
          ...rationale,
        },
      };
    }
    case "DIVIDEND":
      return {
        target: "trade",
        draft: {
          assetClass: nonBondClassOf(ev.instrument.assetKind),
          side: "INCOME",
          date: ev.tradeDate,
          term: "24H",
          ticker: "AL30",
          species: "mep",
          symbol: ev.instrument.symbol,
          currency: ev.settlementCurrency === "ARS" ? "ARS" : "USD",
          amount: ev.grossAmount,
          fxMep: ev.fxRefs.mep ?? undefined,
        },
      };
    case "DEPOSIT":
    case "WITHDRAWAL":
      return baseEventDraft({ kind: ev.type, currency: ev.cashCurrency, numbers: { amount: ev.amount } });
    case "FEE":
      return baseEventDraft({ kind: "FEE", numbers: { amount: ev.amount }, description: ev.description });
    case "TAX":
      return baseEventDraft({ kind: "TAX", taxKind: ev.taxKind, numbers: { amount: ev.amount }, description: ev.description });
    case "FX_CONVERSION":
      return baseEventDraft({
        kind: "FX_CONVERSION",
        currency: ev.fromCurrency,
        toCurrency: ev.toCurrency,
        numbers: { amount: ev.fromAmount, toAmount: ev.toAmount },
      });
    case "CAUCION_OPEN":
      return baseEventDraft({
        kind: "CAUCION_OPEN",
        numbers: { amount: ev.principal, tnaPct: ev.tnaPct, termDays: ev.termDays },
      });
    case "TRANSFER_IN": {
      const isCatalogBond =
        (ev.instrument.assetKind === "bond" || ev.instrument.assetKind === "on" || ev.instrument.assetKind === "provincial") &&
        catalogMap.has(ev.instrument.symbol);
      const cost = ev.carryCostNative && ev.carryCostNative > 0 ? { cost: ev.carryCostNative } : {};
      return baseEventDraft({
        kind: "TRANSFER_IN",
        newClass: isCatalogBond ? "bond" : nonBondClassOf(ev.instrument.assetKind),
        ticker: isCatalogBond ? ev.instrument.symbol : "AL30",
        species: isCatalogBond ? speciesOfRef(ev.instrument) : "mep",
        symbol: isCatalogBond ? "" : ev.instrument.symbol,
        assetCurrency: ev.instrument.quoteCurrency === "ARS" ? "ARS" : "USD",
        numbers: { quantity: ev.quantity, ...cost },
      });
    }
    case "TRANSFER_OUT":
      return baseEventDraft({
        kind: "TRANSFER_OUT",
        heldId: ev.instrument.instrumentId,
        toAccountId: ev.counterpartyAccountId ?? "",
        numbers: { quantity: ev.quantity },
      });
    case "SPLIT":
      return baseEventDraft({
        kind: "SPLIT",
        heldId: ev.instrument.instrumentId,
        numbers: { ratio: ev.factor > 0 ? Number((1 / ev.factor).toFixed(6)) : undefined },
      });
    case "ADJUST":
      if (ev.coveredSnapshot || ev.income) return null;
      return baseEventDraft({
        kind: "ADJUST",
        isAdjustingCash: ev.instrument === null,
        currency: ev.cashCurrency ?? ev.settlementCurrency,
        heldId: ev.instrument?.instrumentId ?? "",
        numbers: { delta: (ev.instrument ? ev.quantityDelta : ev.amountDelta) ?? undefined },
        description: ev.reason,
      });
  }
}
