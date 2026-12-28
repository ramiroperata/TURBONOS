"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Download, RotateCcw } from "lucide-react";
import { FACTOR_LABEL, ImpactTable } from "@/components/macro/ImpactTable";
import { DataTable, EmptyChart, MacroCard, Segmented, SignedNumber } from "@/components/macro/parts";
import { SHOCK_LIMITS, shockFromUrl, writeShockToUrl } from "@/components/macro/shockLocation";
import { usePortfolio } from "@/components/portfolio/PortfolioProvider";
import { usePortfolioBook, type PortfolioBookSources } from "@/components/portfolio/usePortfolioBook";
import { NumericInput } from "@/components/NumericInput";
import type { ShockContext } from "@/engine/bondShocks";
import {
  buildBondImpact,
  buildPortfolioImpact,
  IMPACT_FACTORS,
  rankBonds,
  toShock,
  type BondImpactRow,
  type FamilyImpact,
  type HoldingImpact,
  type ImpactCurrency,
  type ImpactFactor,
  type PortfolioImpact,
  type ShockInputs,
} from "@/engine/macro/bondImpact";
import { BENCHMARK_PRESETS } from "@/engine/portfolio/returnPanel";
import { buildStressBetas } from "@/engine/portfolio/stress";
import { triggerCsvDownload } from "@/lib/exportCsv";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMonthName, NBSP, signedText } from "@/lib/macro/formatMacro";
import { buildImpactCsv } from "@/lib/macro/macroCsv";
import type { BondValuation } from "@/types/turbonos";
import { HowItWorks } from "@/components/macro/TrendBlock";

/** Con qué se valúa la cartera guardada en este navegador. */
export type MacroPortfolio = PortfolioBookSources;

export interface BondImpactTopicProps {
  /** Bonos valuados con lo que descuenta el mercado, no con el escenario de quien mira. */
  valuations: readonly BondValuation[];
  ctx: ShockContext;
  /** Rueda de los precios, y si sigue abierta. */
  session: { date: string; open: boolean };
  /** Mes del próximo IPC (yyyy-MM). */
  nextIpcMonth: string;
  /** Lo que se espera de ese IPC. */
  expected: { rem: number | null; market: number | null };
  typical: Record<ImpactFactor, number | null>;
  defaults: ShockInputs;
  portfolio: MacroPortfolio;
  onOpenPortfolio: () => void;
}

const wide = "@4xl:col-span-7";
const narrow = "@4xl:col-span-5";
const RANKED = 6;
const HOLDINGS_SHOWN = 10;

const REPEAT_OPTIONS = [
  { value: 1, label: "Solo ese mes" },
  { value: 3, label: "3 meses" },
  { value: 6, label: "6 meses" },
  { value: 12, label: "12 meses" },
] as const;

const LINK_BUTTON =
  "inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 text-[0.8125rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]";

export function BondImpactTopic(props: BondImpactTopicProps) {
  const { valuations, ctx, nextIpcMonth, defaults } = props;
  // null mientras nadie toca nada: así los valores siguen al movimiento típico si llega un dato nuevo.
  const [picked, setPicked] = useState<ShockInputs | null>(shockFromUrl);
  const [currency, setCurrency] = useState<ImpactCurrency>("ARS");
  const inputs = picked ?? defaults;
  const change = (next: ShockInputs | null) => {
    setPicked(next);
    writeShockToUrl(next);
  };
  const shock = useMemo(() => toShock(inputs, nextIpcMonth), [inputs, nextIpcMonth]);
  const families = useMemo(() => buildBondImpact({ valuations, shock, ctx, currency }), [valuations, shock, ctx, currency]);

  // La cartera entera, con todas sus cuentas, valuada con el mismo libro que muestra Cartera.
  const { state } = usePortfolio();
  const { events, cashMode } = state;
  const { book, market } = usePortfolioBook({ ...props.portfolio, events, cashMode, benchmarks: BENCHMARK_PRESETS, enabled: events.length > 0 });
  const universe = props.portfolio.valuations;
  const { panel, status: historyStatus } = market.history;
  const betas = useMemo(() => buildStressBetas(panel, book.holdings), [panel, book.holdings]);
  const portfolio = useMemo(() => {
    // Los del catálogo, con lo que descuenta el mercado; las ONs, con su valuación de Cartera.
    const known = new Set(valuations.map((v) => v.bond.ticker));
    const all = [...valuations, ...universe.filter((v) => !known.has(v.bond.ticker))];
    return buildPortfolioImpact({ book, valuations: all, betas, shock, ctx, currency });
  }, [book, valuations, universe, betas, shock, ctx, currency]);

  return (
    <>
      <EffectCard
        {...props}
        inputs={inputs}
        isDefault={picked === null}
        families={families}
        currency={currency}
        onCurrency={setCurrency}
        onChange={change}
        shockMonths={shock.ipcMonths}
      />
      <RankingCard families={families} currency={currency} />
      <PortfolioCard
        impact={portfolio}
        hasEvents={events.length > 0}
        isLoading={state.status === "loading" || (events.length > 0 && (market.quotesStatus === "loading" || historyStatus === "loading"))}
        currency={currency}
        onOpenPortfolio={props.onOpenPortfolio}
      />
    </>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col">
      <label htmlFor={id} className="mb-1 text-[0.8125rem] font-medium text-[var(--ink-primary)]">
        {label}
      </label>
      {children}
      <p className="mt-1 text-xs leading-snug text-[var(--ink-secondary)]">{hint}</p>
    </div>
  );
}

const INPUT_CLASS = "h-9 px-2.5 text-sm";
const typicalText = (value: number | null, show: (value: number) => string) =>
  value === null ? "Falta la serie para medir un mes común." : `En un mes común se mueve ${show(value)}.`;

function EffectCard({
  valuations,
  session,
  nextIpcMonth,
  expected,
  typical,
  inputs,
  isDefault,
  families,
  currency,
  onCurrency,
  onChange,
  shockMonths,
}: BondImpactTopicProps & {
  inputs: ShockInputs;
  isDefault: boolean;
  families: readonly FamilyImpact[];
  currency: ImpactCurrency;
  onCurrency: (currency: ImpactCurrency) => void;
  onChange: (next: ShockInputs | null) => void;
  shockMonths: readonly string[];
}) {
  const set = (key: keyof ShockInputs) => (value: number | undefined) => {
    if (value !== undefined && value !== inputs[key]) onChange({ ...inputs, [key]: value });
  };
  const limits = (key: keyof ShockInputs) => ({ min: SHOCK_LIMITS[key][0], max: SHOCK_LIMITS[key][1] });
  const pct = (value: number) => `${formatNumberAR(value, 1)}%`;
  const expectations = [
    expected.market === null ? null : `Los bonos descuentan ${pct(expected.market)}`,
    expected.rem === null ? null : `${expected.market === null ? "El" : "el"} REM espera ${pct(expected.rem)}`,
  ].filter(Boolean);
  const missed = typical.ipc === null ? "" : ` El REM se equivoca por ${formatNumberAR(typical.ipc, 1)} en promedio.`;
  const unpriced = valuations.filter((v) => v.marketPrice === null).map((v) => v.bond.ticker);

  return (
    <MacroCard
      id="macro-efecto"
      title="Cuánto gana o pierde cada bono si se mueve un dato"
      note={`Es una cuenta con los precios ${session.open ? "de ahora" : `del ${formatDateAR(session.date)}`}, no un pronóstico.`}
      className="@4xl:col-span-12"
      controls={
        <Segmented
          label="Moneda en la que se mide"
          value={currency}
          onChange={onCurrency}
          options={[
            { value: "ARS", label: "En pesos" },
            { value: "USD", label: "En dólares" },
          ]}
        />
      }
    >
      <div className="mb-4 grid grid-cols-2 gap-x-3 gap-y-3.5 @3xl:grid-cols-4">
        <Field
          id="choque-ipc"
          label={`IPC de ${formatMonthName(nextIpcMonth)}`}
          hint={`${expectations.length > 0 ? `${expectations.join("; ")}.` : ""}${missed}`}
        >
          <NumericInput id="choque-ipc" value={inputs.ipcPp} onChange={set("ipcPp")} suffix="pp" className={INPUT_CLASS} {...limits("ipcPp")} />
          <select
            aria-label="Cuántos meses da distinto"
            value={inputs.ipcMonths}
            onChange={(e) => set("ipcMonths")(Number(e.target.value))}
            className="mt-1.5 h-9 w-full cursor-pointer rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 text-[0.8125rem] text-[var(--ink-primary)]"
          >
            {!REPEAT_OPTIONS.some((o) => o.value === inputs.ipcMonths) && <option value={inputs.ipcMonths}>{inputs.ipcMonths} meses</option>}
            {REPEAT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
        <Field id="choque-dolar" label="Dólar oficial" hint={typicalText(typical.dolar, pct)}>
          <NumericInput id="choque-dolar" value={inputs.fxPct} onChange={set("fxPct")} suffix="%" className={INPUT_CLASS} {...limits("fxPct")} />
        </Field>
        <Field id="choque-tasa" label="Tasa en pesos (TEA)" hint={typicalText(typical.tasa, (v) => `${formatNumberAR(v, 0)}${NBSP}pb, según la TAMAR`)}>
          <NumericInput id="choque-tasa" value={inputs.arsRateBps} onChange={set("arsRateBps")} suffix="pb" className={INPUT_CLASS} {...limits("arsRateBps")} />
        </Field>
        <Field id="choque-riesgo" label="Riesgo país" hint={typicalText(typical.riesgo, (v) => `${formatNumberAR(v, 0)}${NBSP}puntos`)}>
          <NumericInput id="choque-riesgo" value={inputs.countryRiskBps} onChange={set("countryRiskBps")} suffix="pb" className={INPUT_CLASS} {...limits("countryRiskBps")} />
        </Field>
      </div>

      {families.length === 0 ? (
        <EmptyChart text="Faltan los precios de los bonos para hacer la cuenta." />
      ) : (
        <ImpactTable families={families} />
      )}

      <div className="mt-2 flex flex-wrap gap-2">
        {!isDefault && (
          <button type="button" onClick={() => onChange(null)} className={LINK_BUTTON}>
            <RotateCcw aria-hidden className="h-3.5 w-3.5" />
            Volver a un mes común
          </button>
        )}
        {families.length > 0 && (
          <button
            type="button"
            onClick={() => triggerCsvDownload(`turbonos_efecto_${session.date}.csv`, buildImpactCsv({ families, inputs, nextIpcMonth, currency }))}
            className={LINK_BUTTON}
          >
            <Download aria-hidden className="h-3.5 w-3.5" />
            Bajar en CSV
          </button>
        )}
      </div>
      <HowItWorks>
        <Term>Inflación.</Term> Puntos de más {shockMonths.length > 1 ? `por mes, de ${formatMonthLabel(shockMonths[0])} a ${formatMonthLabel(shockMonths[shockMonths.length - 1])}` : `en ${formatMonthLabel(shockMonths[0])}`}.
        Suben los pagos que toman un CER que todavía no se conoce, y las tasas quedan quietas.
      </HowItWorks>
      <HowItWorks>
        <Term>Dólar.</Term> El MEP sube lo mismo que el oficial. {currency === "ARS" ? "Un bono en dólares gana eso en pesos." : "Un bono en pesos pierde eso en dólares."}
      </HowItWorks>
      <HowItWorks>
        <Term>Tasa en pesos.</Term> Suben todas por igual, con la misma inflación y devaluación esperadas. En un TAMAR sube también el pago.
      </HowItWorks>
      <HowItWorks>
        <Term>Riesgo país.</Term> Sube lo mismo la TIR de todos los bonos en dólares, también la del BOPREAL.
      </HowItWorks>
      {unpriced.length > 0 && families.length > 0 && (
        <p className="mt-2 text-[0.8125rem] text-[var(--ink-secondary)]">Sin precio: {unpriced.join(", ")}.</p>
      )}
    </MacroCard>
  );
}

const Term = ({ children }: { children: ReactNode }) => <strong className="font-medium text-[var(--ink-primary)]">{children}</strong>;

function RankingCard({ families, currency }: { families: readonly FamilyImpact[]; currency: ImpactCurrency }) {
  const { winners, losers } = rankBonds(families, RANKED);
  const scale = Math.max(0, ...[...winners, ...losers].map((r) => Math.abs(r.total)));
  return (
    <MacroCard
      id="macro-ranking"
      title="Los que más ganan y los que más pierden"
      note={`Con todos los movimientos juntos, ${currency === "ARS" ? "en pesos" : "en dólares"}.`}
      className={narrow}
    >
      {winners.length + losers.length === 0 ? (
        <EmptyChart text={families.length === 0 ? "Faltan los precios de los bonos." : "Con estos movimientos ningún bono cambia de precio."} />
      ) : (
        <div className="grid gap-4">
          <RankedList title="Ganan" rows={winners} scale={scale} empty="Ninguno gana." />
          <RankedList title="Pierden" rows={losers} scale={scale} empty="Ninguno pierde." />
        </div>
      )}
    </MacroCard>
  );
}

function RankedList({ title, rows, scale, empty }: { title: string; rows: readonly BondImpactRow[]; scale: number; empty: string }) {
  return (
    <div>
      <h4 className="mb-1 text-[0.8125rem] text-[var(--ink-secondary)]">{title}</h4>
      {rows.length === 0 ? (
        <p className="text-[0.8125rem] text-[var(--ink-secondary)]">{empty}</p>
      ) : (
        <ul className="grid gap-1">
          {rows.map((r) => (
            <li key={r.ticker} className="grid grid-cols-[4rem_1fr_4.25rem] items-center gap-2 text-[0.8125rem]">
              <span className="font-mono text-[var(--ink-primary)]">{r.ticker}</span>
              <span aria-hidden className="h-2.5">
                <span
                  className="block h-full rounded-r-[4px]"
                  style={{
                    width: `${Math.max(1.5, (Math.abs(r.total) / scale) * 100)}%`,
                    backgroundColor: `var(${r.total > 0 ? "--signal-pos" : "--signal-neg"})`,
                  }}
                />
              </span>
              <span className="text-right font-mono tabular-nums text-[var(--ink-primary)]">{signedText(r.total, 2, "%")}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const money = (value: number, currency: ImpactCurrency) => `${currency === "USD" ? "US$" : "$"}${NBSP}${formatNumberAR(Math.abs(value), 0)}`;
const signedMoney = (value: number, currency: ImpactCurrency) => {
  const text = money(value, currency);
  return /[1-9]/.test(text) ? `${value > 0 ? "+" : "-"}${text}` : text;
};

const holdingLabel = (h: HoldingImpact) => (h.holdingClass === "cash" ? h.name : h.symbol);

function PortfolioCard({
  impact,
  hasEvents,
  isLoading,
  currency,
  onOpenPortfolio,
}: {
  impact: PortfolioImpact | null;
  /** Hay operaciones cargadas, aunque estén todas cerradas. */
  hasEvents: boolean;
  /** Todavía faltan llegar cotizaciones o historia. */
  isLoading: boolean;
  currency: ImpactCurrency;
  onOpenPortfolio: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const holdings = impact?.holdings ?? [];
  const has = (...classes: Array<HoldingImpact["holdingClass"]>) => holdings.some((h) => classes.includes(h.holdingClass));
  const assumed = holdings.filter((h) => h.assumedBeta).map((h) => h.symbol);
  return (
    <MacroCard
      id="macro-mi-cartera"
      title="Tu cartera con esos movimientos"
      note="Suma todas tus cuentas, con los mismos valores que muestra Cartera. Las cantidades no salen de tu equipo."
      className={wide}
    >
      {!impact || holdings.length === 0 ? (
        <div className="flex min-h-40 flex-1 flex-col items-center justify-center gap-3 rounded-lg bg-[var(--surface-subtle)] px-6 text-center text-[0.8125rem] text-[var(--ink-secondary)]">
          <p role="status">
            {isLoading
              ? "Buscando los precios de tu cartera…"
              : impact?.missingMep
                ? "Falta el dólar MEP para medir en dólares."
                : impact
                  ? `Sin precio para hacer la cuenta: ${impact.unmeasured.join(", ")}.`
                  : hasEvents
                    ? "No hay tenencias abiertas."
                    : "No hay tenencias cargadas. Con ellas, acá ves cuánta plata gana o pierde cada una."}
          </p>
          <button type="button" onClick={onOpenPortfolio} className={LINK_BUTTON}>
            Ir a Cartera
          </button>
        </div>
      ) : (
        <>
          <dl className="mb-3 grid grid-cols-2 gap-x-4 gap-y-3 @2xl:grid-cols-3">
            <Result label="Resultado" value={signedMoney(impact.total, currency)} hint={`${signedText(impact.value > 0 ? (impact.total / impact.value) * 100 : 0, 2, "%")} sobre ${money(impact.value, currency)}`} />
            {IMPACT_FACTORS.map((f) => (
              <Result key={f} label={`Solo ${FACTOR_LABEL[f].long.toLowerCase()}`} value={signedMoney(impact.byFactor[f], currency)} />
            ))}
          </dl>
          <DataTable<HoldingImpact>
            caption="Resultado de cada tenencia"
            rows={showAll ? holdings : holdings.slice(0, HOLDINGS_SHOWN)}
            rowKey={(h) => h.key}
            columns={[
              { key: "activo", header: "Activo", align: "left", cell: holdingLabel },
              { key: "valor", header: "Valor hoy", cell: (h) => money(h.value, currency) },
              { key: "pct", header: "Cambio", className: "hidden @xl:table-cell", cell: (h) => <SignedNumber value={(h.total / h.value) * 100} decimals={2} suffix="%" /> },
              { key: "total", header: "Resultado", cell: (h) => signedMoney(h.total, currency) },
            ]}
          />
          {holdings.length > HOLDINGS_SHOWN && (
            <button type="button" onClick={() => setShowAll((v) => !v)} className={`mt-2 self-start ${LINK_BUTTON}`}>
              {showAll ? "Ver menos" : `Ver las ${holdings.length}`}
            </button>
          )}
          <div className="mt-2 space-y-1 text-xs leading-snug text-[var(--ink-secondary)] empty:hidden">
            {has("stock") && (
              <HowItWorks>
                <Term>Acciones.</Term> Se mueven según cuánto acompañaron al dólar y a los bonos soberanos en hasta tres años de historia. La inflación y la tasa no las mueven en esta cuenta.
              </HowItWorks>
            )}
            {has("cedear") && (
              <HowItWorks>
                <Term>CEDEARs.</Term> Suben lo mismo que el dólar; el precio de afuera queda quieto.
              </HowItWorks>
            )}
            {has("fci", "other") && (
              <HowItWorks>
                <Term>Fondos y otros.</Term> Los que están en dólares acompañan al dólar. Los que están en pesos quedan quietos, porque no se sabe qué tienen adentro.
              </HowItWorks>
            )}
            {assumed.length > 0 && (
              <p>
                {isLoading ? "Mientras llega la historia" : "Sin historia para medirlo"}, se supone que se mueven uno a uno: {assumed.join(", ")}.
              </p>
            )}
            {impact.negativeCash < 0 && (
              <p>
                No cuenta la caja en negativo, {signedMoney(impact.negativeCash, currency)}: revisá en Cartera si falta cargar un depósito.
              </p>
            )}
            {impact.unmeasured.length > 0 && <p>Fuera de la cuenta, sin precio o sin dato: {impact.unmeasured.join(", ")}.</p>}
          </div>
        </>
      )}
    </MacroCard>
  );
}

const Result = ({ label, value, hint }: { label: string; value: string; hint?: string }) => (
  <div className="min-w-0">
    <dt className="text-[0.8125rem] text-[var(--ink-secondary)]">{label}</dt>
    <dd>
      <span className="text-base font-semibold tabular-nums text-[var(--ink-primary)]">{value}</span>
      {hint && <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{hint}</span>}
    </dd>
  </div>
);
