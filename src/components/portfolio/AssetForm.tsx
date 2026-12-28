"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { NumericInput } from "@/components/NumericInput";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { isPositionOf } from "@/engine/portfolio/book";
import type { AssetClass, AssetPosition, BookHolding, Ccy, PortfolioAssets, PortfolioQuotesResponse } from "@/types/portfolio";
import type { PortfolioPosition } from "@/types/turbonos";
import { usePortfolio } from "./PortfolioProvider";
import { Segmented } from "./ui";

export const FIELD_CLASS =
  "min-h-9 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 text-[0.8125rem] text-[var(--ink-primary)]";
const NUMBER_CLASS = "min-h-9 w-full px-2 text-[0.8125rem]";
export const PRIMARY_BUTTON =
  "accent-solid inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-[0.8125rem] font-semibold disabled:cursor-not-allowed disabled:opacity-50";
export const PLAIN_BUTTON =
  "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]";

/** Ventana modal de Cartera. El `<dialog>` nativo encierra el foco y lo devuelve al cerrar. */
export function DialogFrame({
  title,
  note,
  onClose,
  footer,
  isWide = false,
  step = "",
  children,
}: {
  title: string;
  note?: ReactNode;
  onClose: () => void;
  footer: ReactNode;
  isWide?: boolean;
  /** Al cambiar de paso, el foco va a lo primero que hay que hacer (`data-autofocus`) o al título. */
  step?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLElement>("[data-autofocus]");
    (first ?? document.getElementById(titleId))?.focus();
  }, [step, titleId]);

  return (
    <dialog
      ref={ref}
      // La app busca `[role="dialog"]` para no usar sus atajos con una ventana abierta.
      role="dialog"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (!ref.current?.open) onClose();
      }}
      className={`m-auto flex max-h-[92dvh] w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-panel)] p-0 text-[var(--ink-primary)] shadow-[var(--shadow-popover)] backdrop:bg-[var(--overlay-scrim)] ${
        isWide ? "max-w-5xl" : "max-w-xl"
      }`}
    >
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 id={titleId} tabIndex={-1} className="text-base font-semibold outline-none">
            {title}
          </h2>
          {note && <p className="mt-0.5 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{note}</p>}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar"
          className="shrink-0 cursor-pointer rounded-lg border border-[var(--border-hairline)] p-2 text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
      </div>
      <div className="macro-scroll min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">{children}</div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-hairline)] px-4 py-3 sm:px-5">{footer}</div>
    </dialog>
  );
}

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

const CLASS_OPTIONS: ReadonlyArray<{ value: AssetClass; label: string }> = [
  { value: "stock", label: "Acción" },
  { value: "cedear", label: "CEDEAR" },
  { value: "fci", label: "Fondo" },
  { value: "cash", label: "Efectivo" },
  { value: "other", label: "Otro" },
];
const CURRENCY_OPTIONS: ReadonlyArray<{ value: Ccy; label: string }> = [
  { value: "ARS", label: "Pesos" },
  { value: "USD", label: "Dólares" },
];

const newId = (): string =>
  `manual-${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 8) : Date.now().toString(36)}`;
const isPositive = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v) && v > 0;
const quantityText = (q: number): string => formatNumberAR(q, Number.isInteger(q) ? 0 : 2);

const Problem = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="mt-3 text-[0.8125rem] text-[var(--signal-neg)]">
    {children}
  </p>
);
const Warning = ({ children }: { children: ReactNode }) => (
  <p className="mt-3 rounded-lg border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-3 py-2 text-[0.8125rem] leading-snug">{children}</p>
);

interface AssetFormProps {
  /** Lo cargado en la cuenta que se está viendo. */
  assets: PortfolioAssets;
  open: boolean;
  onClose: () => void;
  universe: PortfolioQuotesResponse["universe"];
  /** Con una posición, la edita. */
  initial?: AssetPosition;
  liveMep: number | null;
}

/** Alta y edición a mano de una tenencia que no es un bono del catálogo. */
export function AssetForm({ open, ...props }: AssetFormProps) {
  return open ? <AssetFormBody key={props.initial?.id ?? "nueva"} {...props} /> : null;
}

function AssetFormBody({ onClose, assets: saved, universe, initial, liveMep }: Omit<AssetFormProps, "open">) {
  const { store } = usePortfolio();
  const [pickedClass, setPickedClass] = useState<AssetClass>(initial?.assetClass ?? "stock");
  const [symbol, setSymbol] = useState(initial?.symbol ?? "");
  const [quantity, setQuantity] = useState<number | undefined>(initial?.quantity);
  const [currency, setCurrency] = useState<Ccy>(initial?.currency ?? "ARS");
  const [avgCost, setAvgCost] = useState<number | undefined>(initial?.avgCost);
  const [costFxMep, setCostFxMep] = useState<number | undefined>(initial?.costFxMep);
  const [refPrice, setRefPrice] = useState<number | undefined>(initial?.refPrice);
  const [wasTried, setWasTried] = useState(false);
  const formId = useId();
  const id = (name: string) => `${formId}-${name}`;

  const typed = symbol.trim().toUpperCase();
  // Con KO elegido como acción, el libro no le encontraría precio: si cotiza en una sola lista, es de esa.
  const { stocks, cedears } = universe;
  const assetClass: AssetClass =
    pickedClass === "stock" && !stocks.includes(typed) && cedears.includes(typed)
      ? "cedear"
      : pickedClass === "cedear" && !cedears.includes(typed) && stocks.includes(typed)
        ? "stock"
        : pickedClass;
  const isCash = assetClass === "cash";
  /** Sin cotización en vivo: el precio lo pone el usuario. */
  const needsPrice = assetClass === "fci" || assetClass === "other";
  const options = assetClass === "stock" || assetClass === "cedear" ? [...stocks, ...cedears] : [];
  const cleanSymbol = isCash ? currency : typed;
  const isListed = options.length === 0 || cleanSymbol === "" || options.includes(cleanSymbol);

  const twins = useMemo(() => {
    const same = <T extends { assetClass: AssetClass; symbol: string }>(a: T) => a.assetClass === assetClass && a.symbol === cleanSymbol;
    return {
      hasTrades: saved.trades.some(same),
      others: saved.positions.filter((p) => same(p) && p.id !== initial?.id),
    };
  }, [saved, assetClass, cleanSymbol, initial?.id]);

  const problem = !cleanSymbol
    ? assetClass === "fci"
      ? "Falta el nombre del fondo."
      : "Falta el símbolo."
    : isPositive(quantity)
      ? null
      : isCash
        ? "Falta el importe."
        : "Falta la cantidad.";

  const submit = () => {
    setWasTried(true);
    if (problem || !isPositive(quantity)) return;
    const isSamePrice = refPrice === initial?.refPrice && initial?.refPriceDate;
    const position: AssetPosition = {
      id: initial?.id ?? newId(),
      assetClass,
      symbol: cleanSymbol,
      ...(initial?.name && initial.symbol === cleanSymbol ? { name: initial.name } : {}),
      currency,
      quantity,
      // Con la misma cantidad vale la fecha que tenía: los splits de después se siguen contando.
      ...(!isCash ? { asOfISO: quantity === initial?.quantity && initial.asOfISO ? initial.asOfISO : getTodayBuenosAiresISO() } : {}),
      ...(!isCash && isPositive(avgCost) ? { avgCost, ...(isPositive(costFxMep) ? { costFxMep } : {}) } : {}),
      ...(!isCash && isPositive(refPrice)
        ? { refPrice, refPriceDate: isSamePrice ? initial.refPriceDate : getTodayBuenosAiresISO() }
        : {}),
      source: initial?.source ?? "manual",
    };
    void store.updateAssets((current) => ({
      ...current,
      positions: current.positions.some((p) => p.id === position.id)
        ? current.positions.map((p) => (p.id === position.id ? position : p))
        : [...current.positions, position],
    }));
    onClose();
  };

  return (
    <DialogFrame
      title={initial ? "Editar tenencia" : "Agregar una tenencia"}
      note="Para acciones, CEDEARs, fondos y efectivo. Si sabés la fecha de compra, cargala como operación: mide mejor el rendimiento."
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={PLAIN_BUTTON}>
            Cancelar
          </button>
          <button type="submit" form={id("form")} className={PRIMARY_BUTTON}>
            {initial ? "Guardar" : "Agregar"}
          </button>
        </>
      }
    >
      <form
        id={id("form")}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
          <Segmented label="Tipo de activo" options={CLASS_OPTIONS} value={assetClass} onChange={setPickedClass} />
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3">
          {!isCash && (
            <Field
              id={id("symbol")}
              label={assetClass === "fci" ? "Nombre del fondo" : assetClass === "other" ? "Nombre" : "Símbolo"}
              hint={isListed ? undefined : "No está entre los que cotizan hoy: puede quedar sin precio."}
            >
              <input
                id={id("symbol")}
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                list={id("symbols")}
                autoComplete="off"
                data-autofocus={initial ? undefined : ""}
                placeholder={assetClass === "stock" ? "GGAL" : assetClass === "cedear" ? "AAPL" : ""}
                className={`${FIELD_CLASS} uppercase placeholder:normal-case placeholder:text-[var(--ink-muted)]`}
              />
              <datalist id={id("symbols")}>
                {options.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </Field>
          )}
          <Field id={id("currency")} label="Moneda">
            <select id={id("currency")} value={currency} onChange={(e) => setCurrency(e.target.value as Ccy)} className={FIELD_CLASS}>
              {CURRENCY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
          <Field id={id("quantity")} label={isCash ? "Importe" : assetClass === "fci" ? "Cuotapartes" : "Cantidad"}>
            <NumericInput id={id("quantity")} value={quantity} allowEmpty comma thousands min={0} onChange={setQuantity} className={NUMBER_CLASS} />
          </Field>
          {needsPrice && (
            <Field
              id={id("price")}
              label="Último precio"
              hint={
                refPrice === initial?.refPrice && initial?.refPriceDate
                  ? `Del ${formatDateAR(initial.refPriceDate)}`
                  : assetClass === "fci"
                    ? "Se usa si no aparece el valor de la cuotaparte"
                    : "Se guarda con la fecha de hoy"
              }
            >
              <NumericInput id={id("price")} value={refPrice} allowEmpty comma thousands min={0} onChange={setRefPrice} className={NUMBER_CLASS} />
            </Field>
          )}
          {!isCash && (
            <>
              <Field id={id("cost")} label="Costo promedio, por unidad" hint="Opcional. Sin costo no se puede medir el resultado.">
                <NumericInput id={id("cost")} value={avgCost} allowEmpty comma thousands min={0} onChange={setAvgCost} className={NUMBER_CLASS} />
              </Field>
              <MepField id={id("mep")} value={costFxMep} onChange={setCostFxMep} liveMep={liveMep} />
            </>
          )}
        </div>
        {twins.hasTrades && (
          <Warning>
            {cleanSymbol} ya tiene operaciones cargadas y la cartera usa esas. Esta tenencia no se va a contar: cargá una compra o una venta para
            corregir la cantidad.
          </Warning>
        )}
        {!twins.hasTrades && twins.others.length > 0 && (
          <Warning>
            Ya tenés {quantityText(twins.others.reduce((s, p) => s + p.quantity, 0))} de {isCash ? (currency === "USD" ? "dólares" : "pesos") : cleanSymbol}: esta
            tenencia se suma.
          </Warning>
        )}
        {wasTried && problem && <Problem>{problem}</Problem>}
      </form>
    </DialogFrame>
  );
}

function MepField({
  id,
  value,
  onChange,
  liveMep,
}: {
  id: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  liveMep: number | null;
}) {
  return (
    <Field
      id={id}
      label="Dólar MEP de la compra"
      hint={liveMep === null ? "Opcional: sin este dato, el costo se pasa al MEP de hoy." : `Opcional. Vacío usa el de hoy, ${formatMoney(liveMep, "ARS")}.`}
    >
      <NumericInput id={id} value={value} allowEmpty comma thousands min={0} onChange={onChange} className={NUMBER_CLASS} />
    </Field>
  );
}

/** Un costo diez veces mayor o menor que el precio suele ser un punto de miles leído como decimal. */
const FAR_COST = 1;

/** Carga solo el costo promedio de una tenencia que ya está, sea un bono o cualquier otro activo. */
export function CostEditor({
  holding,
  positions,
  assets,
  liveMep,
  onClose,
}: {
  holding: BookHolding;
  positions: PortfolioPosition[];
  assets: PortfolioAssets;
  liveMep: number | null;
  onClose: () => void;
}) {
  const { store } = usePortfolio();
  const isBond = holding.species !== null;
  const bond = positions.find((p) => isPositionOf(holding, p));
  // El libro junta todas las tenencias del papel: con costo en una sola, el resultado compararía cosas distintas.
  const lots = isBond ? [] : assets.positions.filter((p) => p.assetClass === holding.holdingClass && p.symbol === holding.symbol);
  const main = lots.find((p) => p.id === holding.positionId) ?? lots[0];
  const currency: Ccy = main?.currency ?? holding.currency;
  const before = isBond ? bond?.avgCostPrice : main?.avgCost;

  const [avgCost, setAvgCost] = useState<number | undefined>(before);
  const [costFxMep, setCostFxMep] = useState<number | undefined>(main?.costFxMep);
  const [error, setError] = useState<string | null>(null);
  const formId = useId();
  const canEdit = isBond ? bond !== undefined : main !== undefined;

  const save = (cost: number | undefined) => {
    if (isBond) {
      void store.updateLegacy((c) => ({ ...c, positions: c.positions.map((p) => (isPositionOf(holding, p) ? { ...p, avgCostPrice: cost } : p)) }));
    } else {
      const ids = new Set(lots.map((p) => p.id));
      const mep = isPositive(costFxMep) ? costFxMep : liveMep;
      void store.updateAssets((current) => ({
        ...current,
        positions: current.positions.map((p) => {
          if (!ids.has(p.id)) return p;
          const inOwn = cost === undefined || p.currency === currency ? cost : mep === null ? undefined : p.currency === "USD" ? cost / mep : cost * mep;
          return { ...p, avgCost: inOwn, costFxMep: cost === undefined ? undefined : costFxMep };
        }),
      }));
    }
    onClose();
  };

  const change = isPositive(avgCost) && holding.price !== null && currency === holding.currency ? (holding.price / avgCost - 1) * 100 : null;

  return (
    <DialogFrame
      title={`Costo de ${holding.symbol}`}
      note={
        holding.priceUnit === 100
          ? `Precio promedio de compra cada 100 VN, en ${currency === "USD" ? "dólares" : "pesos"}.`
          : `Precio promedio de compra por unidad, en ${currency === "USD" ? "dólares" : "pesos"}.`
      }
      onClose={onClose}
      footer={
        <>
          {canEdit && before !== undefined && (
            <button type="button" onClick={() => save(undefined)} className={`${PLAIN_BUTTON} mr-auto`}>
              Quitar el costo
            </button>
          )}
          <button type="button" onClick={onClose} className={PLAIN_BUTTON}>
            Cancelar
          </button>
          <button type="submit" form={`${formId}-form`} disabled={!canEdit} className={PRIMARY_BUTTON}>
            Guardar
          </button>
        </>
      }
    >
      {canEdit ? (
        <form
          id={`${formId}-form`}
          onSubmit={(e) => {
            e.preventDefault();
            if (isPositive(avgCost)) save(avgCost);
            else setError("Falta el precio promedio.");
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field
              id={`${formId}-cost`}
              label="Costo promedio"
              hint={holding.price === null ? undefined : `Precio de ahora: ${formatMoney(holding.price, holding.currency)}`}
            >
              <NumericInput id={`${formId}-cost`} value={avgCost} allowEmpty comma thousands min={0} onChange={setAvgCost} className={NUMBER_CLASS} />
            </Field>
            {!isBond && <MepField id={`${formId}-mep`} value={costFxMep} onChange={setCostFxMep} liveMep={liveMep} />}
          </div>
          {change !== null && (
            <p className="mt-3 text-[0.8125rem] text-[var(--ink-secondary)]">
              Con ese costo, el precio se movió{" "}
              <strong className={`font-semibold tabular-nums ${change >= 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}`}>
                {formatPct(change, 2, true)}
              </strong>{" "}
              en {currency === "USD" ? "dólares" : "pesos"}.
            </p>
          )}
          {change !== null && Math.abs(Math.log10(change / 100 + 1)) > FAR_COST && (
            <Warning>El costo queda muy lejos del precio de ahora. Revisalo: se escribe sin puntos de miles.</Warning>
          )}
          <p className="mt-3 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
            {isBond
              ? "En los bonos el costo se pasa a la otra moneda con el MEP de hoy. Para medirlo con el del día de la compra, cargá la operación con su fecha."
              : "Queda guardado aunque vuelvas a importar la tenencia."}
          </p>
          {error && <Problem>{error}</Problem>}
        </form>
      ) : (
        <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
          El costo de {holding.symbol} sale de sus operaciones. Para cambiarlo, corregilas en Operaciones.
        </p>
      )}
    </DialogFrame>
  );
}
