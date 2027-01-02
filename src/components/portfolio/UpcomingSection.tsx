"use client";

import { useMemo, type ReactNode } from "react";
import { boardPoints, describeSourceIssue } from "@/engine/macro/boardStatus";
import { buildPortfolioImpact, defaultInputs, nextIpcMonthOf, toShock, typicalMoves, withPortfolioBonds, type ImpactFactor } from "@/engine/macro/bondImpact";
import { endOfMonthISO } from "@/engine/macro/months";
import { withNewer } from "@/engine/macro/points";
import { isTotalKnown } from "@/engine/portfolio/book";
import { factorEffect, hasPesoBonds, ipcMonthOf, nextDatedEvents, outsideRatesPct, touchingEvents, type DatedEvent, type FactorEffect } from "@/engine/portfolio/dataMovers";
import { buildStressBetas } from "@/engine/portfolio/stress";
import { formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { formatDayMonth, formatMonthName, NBSP, signedText } from "@/lib/macro/formatMacro";
import { useMacroBoard } from "@/lib/macro/useMacroBoard";
import { useMarketValuations, type BondMarket } from "@/lib/macro/useMarketValuations";
import { emptyPricesText, type PriceStatus } from "@/lib/priceStatus";
import type { CalendarEvent } from "@/types/calendar";
import type { CorporateUpcomingItem } from "@/types/corporateRadar";
import type { MacroPoint } from "@/types/macro";
import type { Ccy } from "@/types/portfolio";
import { CardNote } from "../macro/parts";
import { HowItWorks } from "../macro/TrendBlock";
import { useCalendar } from "../calendar/useCalendar";
import type { PortfolioTabProps } from "./context";
import { RadarCard } from "./RadarCard";
import { Card, EmptyChart, listNames, Segmented, SourceIssue } from "./ui";

/** Lo que Macro usa para medir cuánto mueve cada dato. */
export interface ImpactSources {
  bondMarket: BondMarket;
  /** El último riesgo país publicado: la barra de arriba lo consulta más seguido que las series. */
  publishedRisk: MacroPoint | null;
  priceStatus: PriceStatus;
  /** En Macro: los mismos movimientos, para cambiarlos. */
  onOpenImpact: () => void;
}

const NO_EVENTS: readonly CalendarEvent[] = [];
const UNDATED = ["dolar", "tasa", "riesgo"] as const satisfies readonly ImpactFactor[];

/** Qué dato puede mover la cartera y, debajo, el resto de lo que viene. Comparten el calendario y no repiten fechas. */
export function UpcomingSection({
  book,
  catalog,
  valuations: universe,
  history,
  displayCurrency = "ARS",
  onDisplayCurrency,
  todayISO,
  corporateUpcoming,
  impact: { bondMarket, publishedRisk, priceStatus, onOpenImpact },
}: Pick<PortfolioTabProps, "book" | "catalog" | "valuations" | "history" | "displayCurrency" | "onDisplayCurrency"> & {
  todayISO: string;
  corporateUpcoming?: readonly CorporateUpcomingItem[];
  impact: ImpactSources;
}) {
  const { calendar, failed } = useCalendar();
  const { board, error } = useMacroBoard();
  const currency = displayCurrency;

  const series = useMemo(() => {
    if (!board) return null;
    const points = boardPoints(board);
    return { ...points, "riesgo-pais": withNewer(points["riesgo-pais"], publishedRisk) };
  }, [board, publishedRisk]);
  const lastIpcMonth = series?.["inflacion-mensual"].at(-1)?.[0].slice(0, 7) ?? null;
  const dated = useMemo(() => nextDatedEvents(calendar?.events ?? NO_EVENTS, todayISO, lastIpcMonth), [calendar, todayISO, lastIpcMonth]);
  const ipc = dated.find((e) => e.kind === "ipc") ?? null;
  const touching = useMemo(() => touchingEvents(dated, book, catalog), [dated, book, catalog]);
  const shown = useMemo(() => dated.filter((e) => e.kind === "ipc" || touching.some((t) => t.event.id === e.event.id)), [dated, touching]);
  const shownIds = useMemo(() => new Set(shown.map((e) => e.event.id)), [shown]);

  const typical = useMemo(() => (series ? typicalMoves(series) : null), [series]);
  const inputs = useMemo(() => (typical ? defaultInputs(typical) : null), [typical]);
  const ipcMonth = (ipc && ipcMonthOf(ipc.event)) ?? (series ? nextIpcMonthOf(series, todayISO) : null);
  const { ctx, valuations } = useMarketValuations(bondMarket, book.dateISO);
  const { panel, status: historyStatus } = history;
  const betas = useMemo(() => buildStressBetas(panel, book.holdings), [panel, book.holdings]);
  const impact = useMemo(
    () =>
      inputs && ipcMonth
        ? buildPortfolioImpact({ book, valuations: withPortfolioBonds(valuations, universe), betas, shock: toShock(inputs, ipcMonth), ctx, currency })
        : null,
    [inputs, ipcMonth, book, valuations, universe, betas, ctx, currency]
  );

  const radar = <RadarCard book={book} catalog={catalog} todayISO={todayISO} corporateUpcoming={corporateUpcoming} calendar={calendar} failed={failed} hiddenIds={shownIds} />;
  if (book.holdings.length === 0) return radar;

  /** El efecto de un movimiento. null si falta la serie que dice cuánto se mueve: un número supuesto no es un dato. */
  const effectOf = (factor: ImpactFactor) => (typical && typical[factor] !== null ? factorEffect(impact, factor) : null);
  const missing = !board
    ? error
      ? "Sin los datos macro no se sabe de qué tamaño es cada movimiento."
      : "Cargando los datos macro…"
    : impact?.missingMep
      ? "Falta el dólar MEP para medir en dólares."
      : impact && impact.holdings.length === 0
        ? emptyPricesText(priceStatus, "Ninguna tenencia tiene precio para hacer la cuenta.")
        : null;
  const expected = ipcMonth ? (series?.["rem-inflacion"].find(([date]) => date === endOfMonthISO(ipcMonth))?.[1] ?? null) : null;
  const assumed = impact?.holdings.filter((h) => h.assumedBeta).map((h) => h.symbol) ?? [];
  const outside = impact ? outsideRatesPct(impact) : 0;
  const isKnown = isTotalKnown(book);

  const sizes: Record<(typeof UNDATED)[number], string> | null = inputs && {
    dolar: `El dólar oficial sube ${formatNumberAR(inputs.fxPct, 1)}%`,
    tasa: `La tasa en pesos sube ${formatNumberAR(inputs.arsRateBps, 0)}${NBSP}pb`,
    riesgo: `El riesgo país sube ${formatNumberAR(inputs.countryRiskBps, 0)}${NBSP}puntos`,
  };
  const lacksAuction = calendar !== null && !dated.some((e) => e.kind === "licitacion") && hasPesoBonds(book, catalog);
  const undated = UNDATED.map((factor) => ({ factor, effect: effectOf(factor) })).sort((a, b) => Math.abs(b.effect?.value ?? 0) - Math.abs(a.effect?.value ?? 0));

  const datedRow = ({ kind, event }: DatedEvent) => {
    if (kind === "ipc") {
      const effect = effectOf("ipc");
      const facts = [
        effect && inputs ? `Si da ${formatNumberAR(inputs.ipcPp, 1)} puntos más que lo esperado.` : null,
        expected === null ? null : `El REM espera ${formatNumberAR(expected, 1)}%.`,
      ].filter(Boolean);
      return (
        <MoverRow key={event.id} event={event} title={ipcMonth ? `Inflación de ${formatMonthName(ipcMonth)}` : event.title} detail={facts.join(" ")} result={<Effect effect={effect} currency={currency} />}>
          {effect && <Drivers effect={effect} none="Ninguna de tus tenencias medidas toma ese dato." />}
        </MoverRow>
      );
    }
    const touched = touching.find((t) => t.event.id === event.id)!;
    return (
      <MoverRow key={event.id} event={event} title={event.title} detail={null} result={<span className="text-[var(--ink-secondary)]">sin medir</span>}>
        Puede tocar a {listNames(touched.symbols)}
        {isKnown && touched.weightPct !== null && `: ${formatPct(touched.weightPct, 1)} de la cartera`}.
      </MoverRow>
    );
  };

  return (
    <>
      <Card
        id="pf-datos"
        title="Qué dato puede mover tu cartera"
        note={`Cuánto ganás o perdés con un movimiento común, a los precios del ${formatDayMonth(book.dateISO)}. Es una cuenta, no un pronóstico.`}
        issue={error ?? (board ? describeSourceIssue(board, ["inflacion-mensual", "rem-inflacion", "dolar-oficial", "tamar", "riesgo-pais"]) : null)}
        controls={
          onDisplayCurrency && (
            <Segmented<Ccy>
              label="Moneda en la que se mide"
              value={currency}
              onChange={onDisplayCurrency}
              options={[
                { value: "ARS", label: "ARS" },
                { value: "USD", label: "USD MEP" },
              ]}
            />
          )
        }
      >
        <div className="grid gap-x-8 gap-y-4 lg:grid-cols-2">
          <div className="min-w-0">
            <h4 className="text-[0.8125rem] font-medium text-[var(--ink-secondary)]">Con fecha</h4>
            {!calendar && !failed && <EmptyChart text="Cargando el calendario…" />}
            {!calendar && failed && <SourceIssue text="No llegó el calendario: faltan las fechas del IPC, de las licitaciones y de la Fed." />}
            {calendar && shown.length === 0 && <EmptyChart text="No hay fechas conocidas que toquen a tu cartera." />}
            {shown.length > 0 && <ul className="divide-y divide-[var(--border-hairline)]">{shown.map(datedRow)}</ul>}
            {lacksAuction && <CardNote>La próxima licitación del Tesoro todavía no tiene fecha: aparece con el cronograma nuevo o con el llamado.</CardNote>}
          </div>
          <div className="min-w-0">
            <h4 className="text-[0.8125rem] font-medium text-[var(--ink-secondary)]">Sin fecha: lo que se mueven en un mes común</h4>
            {missing ? (
              <EmptyChart text={missing} />
            ) : (
              <ul className="divide-y divide-[var(--border-hairline)]">
                {undated.map(({ factor, effect }) => (
                  <MoverRow
                    key={factor}
                    title={typical?.[factor] == null ? FACTOR_NAME[factor] : sizes![factor]}
                    detail={typical?.[factor] == null ? "Falta la serie para saber cuánto se mueve en un mes común." : null}
                    result={<Effect effect={effect} currency={currency} />}
                  >
                    {effect && <Drivers effect={effect} none="No mueve a ninguna de tus tenencias medidas." />}
                  </MoverRow>
                ))}
              </ul>
            )}
          </div>
        </div>
        {outside >= 0.05 && (
          <CardNote>La inflación y la tasa se miden solo en bonos y ONs: queda afuera el {formatPct(outside, 1)}, en acciones, CEDEARs, fondos y otros.</CardNote>
        )}
        {assumed.length > 0 && (
          <CardNote>
            {historyStatus === "loading" ? "Mientras llega la historia" : "Sin historia para medirlo"}, se supone que se mueven uno a uno con el dólar y los bonos: {listNames(assumed)}.
          </CardNote>
        )}
        {impact && !missing && impact.unmeasured.length > 0 && <CardNote>Fuera de la cuenta, sin precio o sin dato: {listNames(impact.unmeasured)}.</CardNote>}
        {impact && impact.negativeCash < 0 && <CardNote>No cuenta la caja en negativo, {formatMoney(impact.negativeCash, currency, false, 0)}.</CardNote>}
        <div className="mt-auto pt-2">
          <button
            type="button"
            onClick={onOpenImpact}
            className="inline-flex min-h-8 cursor-pointer items-center text-left text-[0.8125rem] text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
          >
            Probar otros movimientos en Macro
          </button>
        </div>
        <HowItWorks>
          Cada renglón mueve una sola cosa y deja quieto el resto. Si el movimiento es para el otro lado, el resultado es parecido, con el signo cambiado.
        </HowItWorks>
        <HowItWorks>
          El tamaño de la sorpresa de inflación es lo que se equivocó el REM, en promedio, en los últimos 12 datos. El del dólar, la tasa (según la TAMAR) y el riesgo país es la mediana de lo que cambiaron en 20 ruedas durante el último año.
        </HowItWorks>
        <HowItWorks>
          La licitación y la Fed van sin número porque no hay una medida de cuánto suelen sorprender. Se muestra la próxima de cada una, si puede tocar algo de lo que tenés.
        </HowItWorks>
        <HowItWorks>Es la misma cuenta que «Tu cartera con esos movimientos», en Macro. Allá suma todas tus cuentas.</HowItWorks>
      </Card>
      {radar}
    </>
  );
}

const FACTOR_NAME: Record<(typeof UNDATED)[number], string> = { dolar: "Dólar oficial", tasa: "Tasa en pesos", riesgo: "Riesgo país" };

/** Menos de medio peso o medio dólar se escribe como cero. */
const isFlat = (effect: FactorEffect) => Math.abs(effect.value) < 0.5;

function Effect({ effect, currency }: { effect: FactorEffect | null; currency: Ccy }) {
  if (!effect) return <span className="text-[var(--ink-secondary)]">sin dato</span>;
  if (isFlat(effect)) return <span className="text-[var(--ink-secondary)]">{formatMoney(0, currency, false, 0)}</span>;
  return (
    <>
      <span className={effect.value > 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}>{formatMoney(effect.value, currency, true, 0)}</span>
      <span className="block text-xs text-[var(--ink-secondary)]">{signedText(effect.pct, 2, "%")}</span>
    </>
  );
}

const Drivers = ({ effect, none }: { effect: FactorEffect; none: string }) =>
  effect.drivers.length === 0 ? <>{none}</> : <>Por {listNames(effect.drivers)}.</>;

function MoverRow({ event, title, detail, result, children }: { event?: CalendarEvent; title: string; detail: string | null; result: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex gap-3 py-2 text-[0.8125rem]">
      {event && (
        <span className="w-12 shrink-0 font-mono tabular-nums text-[var(--ink-secondary)]">
          {formatDayMonth(event.date)}
          {event.time && <span className="block text-xs">{event.time}</span>}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="font-medium text-[var(--ink-primary)]">
          {title}
          {event && event.confirmation !== "CONFIRMADO" && <span className="font-normal text-[var(--ink-secondary)]"> · fecha sin confirmar</span>}
        </p>
        {detail && <p className="text-xs leading-snug text-[var(--ink-secondary)]">{detail}</p>}
        <p className="text-xs leading-snug text-[var(--ink-secondary)]">
          {children}
          {event?.source.url && (
            <>
              {" "}
              <a href={event.source.url} target="_blank" rel="noreferrer" className="underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]">
                {event.source.name}
              </a>
            </>
          )}
        </p>
      </div>
      <span className="shrink-0 text-right font-mono tabular-nums">{result}</span>
    </li>
  );
}
