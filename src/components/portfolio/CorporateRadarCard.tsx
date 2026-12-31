"use client";

import { useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { isTotalKnown } from "@/engine/portfolio/book";
import {
  buildPortfolioCorporateRadar,
  type CorporateFeedItem,
  type EnrichedUpcomingItem,
} from "@/engine/portfolio/corporateRadar";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import type { CorporateRadarState } from "@/lib/portfolio/useCorporateRadar";
import type { CorporateRadarResponse } from "@/types/corporateRadar";
import type { PortfolioBook } from "@/types/portfolio";
import { CardNote, HowItWorks } from "../macro/parts";
import { Card, EmptyChart, Figures, Segmented, SourceIssue, type Figure } from "./ui";

const VIEWS = [
  { value: "all", label: "Todo" },
  { value: "upcoming", label: "Balances" },
  { value: "cnv", label: "CNV" },
  { value: "sec", label: "SEC" },
  { value: "insiders", label: "Insiders" },
] as const;
type RadarView = (typeof VIEWS)[number]["value"];

const WINDOWS = [
  { value: "30", label: "30d" },
  { value: "90", label: "90d" },
  { value: "180", label: "180d" },
] as const;
type WindowDays = (typeof WINDOWS)[number]["value"];

const UPCOMING_PREVIEW = 4;
const FEED_PREVIEW = 8;
const LINK = "underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]";
const TAG_BASE =
  "inline-flex shrink-0 items-center rounded border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[0.6875rem] leading-none text-[var(--ink-secondary)] whitespace-nowrap";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function countdownLabel(item: EnrichedUpcomingItem): string {
  if (item.isLate) return "plazo vencido";
  if (item.daysUntil === 0) return "hoy";
  if (item.daysUntil === 1) return "mañana";
  return `en ${item.daysUntil} días`;
}

function weightLabel(weightPct: number | null, totalKnown: boolean): string {
  if (weightPct === null) return "sin precio";
  return totalKnown ? `${formatPct(weightPct, 1)} de la cartera` : "";
}

function formatInsiderAmount(item: Extract<CorporateFeedItem, { channel: "insiders" }>): string {
  if (item.isSuspect) return "sin verificar";
  if (item.valueUsd !== null) return formatMoney(item.valueUsd, "USD", false, 0);
  return formatMoney(item.shares * item.price, "ARS", false, 0);
}

function buildIssueText(data: CorporateRadarResponse | null): string | null {
  if (!data) return null;
  const messages: string[] = [];
  const { cnv, sec, insiders } = data.sources;

  if (cnv.status === "error") messages.push("La CNV no respondió");
  else if (cnv.status === "partial") messages.push(`CNV incompleta (sin dato para ${cnv.failed.slice(0, 3).join(", ")}${cnv.failed.length > 3 ? ` y ${cnv.failed.length - 3} más` : ""})`);
  else if (cnv.status === "stored") messages.push("CNV con última lectura guardada");

  if (sec.status === "error") messages.push("SEC EDGAR no respondió");
  else if (sec.status === "partial") messages.push(`SEC incompleta (sin dato para ${sec.failed.slice(0, 3).join(", ")}${sec.failed.length > 3 ? ` y ${sec.failed.length - 3} más` : ""})`);
  else if (sec.status === "stored") messages.push("SEC con última lectura guardada");

  if (insiders.status === "error") messages.push("Insiders Form 4 no respondió");
  else if (insiders.status === "stored") messages.push("Insiders con última lectura guardada");

  if (messages.length === 0) return null;
  return `${messages.join(" · ")}. Lo demás sigue visible.`;
}

function UpcomingRow({ item, totalKnown }: { item: EnrichedUpcomingItem; totalKnown: boolean }) {
  const weight = weightLabel(item.weightPct, totalKnown);
  const title =
    item.kind === "balance"
      ? `Balance de ${item.issuerName}`
      : item.kind === "dividend_ex"
        ? `Fecha ex dividendo de ${item.issuerName}`
        : `Pago de dividendo de ${item.issuerName}`;
  const kindTag = item.kind === "balance" ? item.source : item.kind === "dividend_ex" ? "Ex div." : "Pago div.";
  return (
    <li className="flex gap-3 py-2 text-[0.8125rem]">
      <span className="w-[5.25rem] shrink-0 font-mono tabular-nums text-[var(--ink-secondary)]">
        {formatDayMonth(item.date)}
        <span className={`block text-[0.6875rem] ${item.isLate ? "text-[var(--signal-warn)]" : "text-[var(--ink-muted)]"}`}>
          {countdownLabel(item)}
        </span>
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className={TAG_BASE}>{kindTag}</span>
          <span className="font-medium text-[var(--ink-primary)]">
            {item.url ? (
              <a href={item.url} target="_blank" rel="noreferrer" className={LINK}>
                {title}
              </a>
            ) : (
              title
            )}
          </span>
          {item.isEstimated && <span className="text-[0.6875rem] text-[var(--ink-secondary)]">estimado</span>}
        </div>
        <p className="mt-0.5 text-xs leading-snug text-[var(--ink-secondary)]">
          <span className="font-mono whitespace-nowrap">{item.symbols.join(", ")}</span>
          {weight && ` · ${weight}`}
          {item.detail && ` · ${item.detail}`}
        </p>
      </div>
    </li>
  );
}

function FeedRow({ item, totalKnown }: { item: CorporateFeedItem; totalKnown: boolean }) {
  const weight = weightLabel(item.weightPct, totalKnown);

  let badgeText: string;
  let badgeClass = TAG_BASE;
  let headline: string;
  let detail: string;

  if (item.channel === "cnv") {
    badgeText = item.kind === "cnv_dividend" ? "CNV · Div." : item.kind === "cnv_meeting" ? "CNV · Asam." : "CNV";
    headline = item.title;
    detail = [item.category, item.isStored ? "lectura guardada" : null].filter(Boolean).join(" · ");
  } else if (item.channel === "sec") {
    badgeText = `SEC ${item.form}`;
    headline = item.title;
    detail = [
      item.items.length > 0 ? `Ítems ${item.items.join(", ")}` : null,
      item.reportDate ? `Período ${formatDateAR(item.reportDate)}` : null,
      item.isStored ? "lectura guardada" : null,
    ]
      .filter(Boolean)
      .join(" · ");
  } else {
    badgeText = item.side === "COMPRA" ? "Compra" : "Venta";
    badgeClass =
      item.side === "COMPRA"
        ? "inline-flex shrink-0 items-center rounded border border-[var(--border-hairline)] bg-[var(--signal-pos-soft)] px-1.5 py-0.5 font-mono text-[0.6875rem] leading-none text-[var(--signal-pos)] whitespace-nowrap"
        : "inline-flex shrink-0 items-center rounded border border-[var(--border-hairline)] bg-[var(--signal-neg-soft)] px-1.5 py-0.5 font-mono text-[0.6875rem] leading-none text-[var(--signal-neg)] whitespace-nowrap";
    headline = `${item.person} · ${formatInsiderAmount(item)}`;
    detail = [
      `${formatNumberAR(item.shares, 0)} ${item.securityKind === "ADR" ? "ADR" : "acciones"}`,
      item.roles.join(", ") || "cargo sin dato",
      item.isPlanned ? "plan 10b5-1" : null,
      item.isAmended ? "enmienda 4/A" : null,
      item.isStored ? "lectura guardada" : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  return (
    <li className="flex gap-3 py-2 text-[0.8125rem]">
      <span className="w-[5.25rem] shrink-0 font-mono tabular-nums text-[var(--ink-secondary)]">
        {formatDayMonth(item.date)}
        {item.time && <span className="block text-[0.6875rem] text-[var(--ink-muted)]">{item.time}</span>}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className={badgeClass}>{badgeText}</span>
          <span className="font-medium text-[var(--ink-primary)]">{item.issuerName}</span>
          <span className="font-mono text-xs text-[var(--ink-secondary)] whitespace-nowrap">{item.symbols.join(", ")}</span>
          {weight && <span className="text-xs text-[var(--ink-secondary)]">· {weight}</span>}
        </div>
        <p className="mt-0.5 break-words text-[0.8125rem] leading-snug text-[var(--ink-primary)]">
          <a href={item.url} target="_blank" rel="noreferrer" className={LINK}>
            {headline}
          </a>
        </p>
        {detail && <p className="mt-0.5 text-xs leading-snug text-[var(--ink-secondary)]">{detail}</p>}
      </div>
    </li>
  );
}

/**
 * Radar corporativo filtrado automáticamente a las acciones, CEDEARs y ONs de la cartera:
 * próximos balances (CNV/SEC), dividendos verificados, hechos relevantes CNV, filings SEC e insiders Form 4.
 */
export function CorporateRadarCard({
  book,
  radar,
  todayISO,
  hideUpcomingInAll = false,
}: {
  book: PortfolioBook;
  radar: CorporateRadarState;
  todayISO: string;
  hideUpcomingInAll?: boolean;
}) {
  const [view, setView] = useState<RadarView>("all");
  const [windowDays, setWindowDays] = useState<WindowDays>("90");
  const [showAllFeed, setShowAllFeed] = useState(false);

  const totalKnown = isTotalKnown(book);
  const { data, status, hasHoldings, refresh } = radar;

  const model = useMemo(
    () =>
      buildPortfolioCorporateRadar({
        holdings: book.holdings,
        data,
        todayISO,
        lookbackDays: Number(windowDays),
      }),
    [book.holdings, data, todayISO, windowDays]
  );

  const filteredFeed = useMemo(() => {
    if (view === "all") return model.feed;
    if (view === "upcoming") return [];
    return model.feed.filter((item) => item.channel === view);
  }, [model.feed, view]);

  const issueText = buildIssueText(data);

  const figures: Figure[] = useMemo(() => {
    if (!data) return [];
    const { counts, nextUpcoming } = model;
    const { cnv, sec, insiders } = data.sources;

    const upcomingHint =
      counts.lateBalances > 0
        ? `${plural(counts.lateBalances, "plazo vencido", "plazos vencidos")}`
        : nextUpcoming
          ? `Próximo: ${formatDayMonth(nextUpcoming.date)}`
          : "sin vencimientos en 120 días";

    const cnvVal =
      cnv.status === "skipped" ? "—" : cnv.status === "error" ? "sin dato" : String(counts.cnv);
    const secVal =
      sec.status === "skipped" ? "—" : sec.status === "error" ? "sin dato" : String(counts.sec);
    const insVal =
      insiders.status === "skipped" ? "—" : insiders.status === "error" ? "sin dato" : String(counts.insiders);
    const insHint =
      insiders.status === "skipped"
        ? "sin emisores en Form 4"
        : insiders.status === "error"
          ? "fuente no disponible"
          : counts.insiders === 0
            ? "sin operaciones"
            : `${plural(counts.insidersBuys, "compra", "compras")} · ${plural(counts.insidersSells, "venta", "ventas")}`;

    return [
      { label: "Balances y div.", value: String(counts.upcoming), hint: upcomingHint },
      { label: `Hechos CNV (${windowDays}d)`, value: cnvVal, hint: cnv.status === "skipped" ? "sin CUIT en cartera" : "acciones y ONs" },
      { label: `Filings SEC (${windowDays}d)`, value: secVal, hint: sec.status === "skipped" ? "sin CEDEARs con CIK" : "8-K, balances y 13D/G" },
      { label: `Insiders Form 4 (${windowDays}d)`, value: insVal, hint: insHint },
    ];
  }, [data, model, windowDays]);

  const channelEmptyText = (): string => {
    if (!data) return "Sin datos disponibles.";
    if (view === "cnv") {
      if (data.sources.cnv.status === "skipped") return "Tu cartera no tiene acciones ni ONs con CUIT en la CNV.";
      if (data.sources.cnv.status === "error") return "La CNV no respondió en este momento.";
      return `Sin hechos relevantes, dividendos ni asambleas en los últimos ${windowDays} días.`;
    }
    if (view === "sec") {
      if (data.sources.sec.status === "skipped") return "Tu cartera no tiene CEDEARs con CIK registrado en la SEC.";
      if (data.sources.sec.status === "error") return "SEC EDGAR no respondió en este momento.";
      return `Sin presentaciones 8-K, 10-Q/K, 20-F, 6-K ni 13D/G en los últimos ${windowDays} días.`;
    }
    if (view === "insiders") {
      if (data.sources.insiders.status === "skipped") return "Ninguno de tus emisores figura en la lectura de Form 4 de empresas argentinas.";
      if (data.sources.insiders.status === "error") return "No respondió la fuente de insiders Form 4.";
      return `Sin compras ni ventas de directores o ejecutivos en los últimos ${windowDays} días.`;
    }
    return `Sin novedades corporativas en los últimos ${windowDays} días.`;
  };

  const controls = hasHoldings ? (
    <div className="flex flex-wrap items-center gap-2">
      <div className="max-w-full overflow-x-auto no-scrollbar">
        <Segmented<RadarView> label="Canal del radar corporativo" options={VIEWS} value={view} onChange={(v) => { setView(v); setShowAllFeed(false); }} />
      </div>
      {view !== "upcoming" && (
        <Segmented<WindowDays> label="Ventana de novedades" options={WINDOWS} value={windowDays} onChange={(w) => { setWindowDays(w); setShowAllFeed(false); }} />
      )}
      <button
        type="button"
        onClick={refresh}
        disabled={status === "loading"}
        aria-label="Actualizar radar corporativo"
        title="Actualizar"
        className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-60"
      >
        <RefreshCw aria-hidden className={`h-3.5 w-3.5 ${status === "loading" ? "motion-safe:animate-spin" : ""}`} />
        <span className="hidden sm:inline">Actualizar</span>
      </button>
    </div>
  ) : undefined;

  return (
    <Card
      id="pf-corporate-radar"
      title="Radar corporativo"
      note={
        hideUpcomingInAll
          ? "Hechos relevantes de la CNV, presentaciones SEC e insiders de tus tenencias. Los próximos balances y dividendos están arriba y en Balances."
          : "Balances próximos, hechos relevantes de la CNV, presentaciones SEC e insiders filtrados a tus tenencias."
      }
      controls={controls}
      issue={issueText}
    >
      <HowItWorks>
        <p>
          Cruza automáticamente tus acciones locales, CEDEARs y ONs con cuatro fuentes públicas: plazos de balances (RG CNV 1115/2026 y plazos SEC 10-Q/10-K) y dividendos verificados en <code>dividends.json</code>; hechos relevantes, avisos de dividendos y asambleas en la CNV (por CUIT, incluyendo emisores de ONs sin acción listada); presentaciones <code>8-K</code> (con ítems traducidos), <code>10-Q/K</code>, <code>20-F/40-F</code>, <code>6-K</code>, <code>DEF 14A</code> y <code>SC 13D/G</code> en SEC EDGAR (302 CEDEARs con CIK); y compras/ventas Form 4 de 19 empresas argentinas en EE.UU.
        </p>
        <p>
          Solo se envían los tickers al servidor (nunca cantidades ni costos). Si tenés acción y ON del mismo emisor, el peso se suma una sola vez. No hay puntajes ni recomendaciones: cada enlace abre el documento oficial.
        </p>
      </HowItWorks>

      {!hasHoldings && (
        <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
          Sin acciones, CEDEARs ni ONs en esta cartera: cuando sumes alguno, acá aparecen sus balances, hechos de CNV, presentaciones SEC e insiders.
        </p>
      )}

      {hasHoldings && !data && status === "loading" && (
        <div role="status" className="flex min-h-40 items-center justify-center rounded-lg bg-[var(--surface-subtle)] px-6 text-center text-[0.8125rem] text-[var(--ink-secondary)]">
          Consultando CNV, SEC e insiders de tus empresas…
        </div>
      )}

      {hasHoldings && !data && status === "error" && (
        <div className="space-y-2">
          <SourceIssue text="No se pudo consultar el radar corporativo." />
          <button type="button" onClick={refresh} className={`inline-flex min-h-8 cursor-pointer items-center text-[0.8125rem] text-[var(--ink-secondary)] ${LINK}`}>
            Reintentar
          </button>
        </div>
      )}

      {hasHoldings && data && (
        <>
          <Figures items={figures} />

          {(view === "upcoming" || (view === "all" && !hideUpcomingInAll)) && (
            <div className={view === "all" ? "mb-4" : ""}>
              {view === "all" && (
                <div className="mb-1 flex items-baseline justify-between gap-2">
                  <h4 className="text-[0.8125rem] font-semibold text-[var(--ink-primary)]">Próximos balances y dividendos</h4>
                  {model.upcoming.length > UPCOMING_PREVIEW && (
                    <button type="button" onClick={() => setView("upcoming")} className={`cursor-pointer text-xs text-[var(--ink-secondary)] ${LINK}`}>
                      Ver todos ({model.upcoming.length})
                    </button>
                  )}
                </div>
              )}
              {model.upcoming.length > 0 ? (
                <ul className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
                  {(view === "all" ? model.upcoming.slice(0, UPCOMING_PREVIEW) : model.upcoming).map((item) => (
                    <UpcomingRow key={item.id} item={item} totalKnown={totalKnown} />
                  ))}
                </ul>
              ) : (
                <EmptyChart text="Sin vencimientos de balances ni dividendos verificados en los próximos 120 días." />
              )}
            </div>
          )}

          {view !== "upcoming" && (
            <div>
              {view === "all" && (
                <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
                  <h4 className="text-[0.8125rem] font-semibold text-[var(--ink-primary)]">
                    Actividad reciente ({windowDays} días)
                  </h4>
                  {hideUpcomingInAll && model.upcoming.length > 0 && (
                    <button type="button" onClick={() => setView("upcoming")} className={`cursor-pointer text-xs text-[var(--ink-secondary)] ${LINK}`}>
                      Ver próximos balances y dividendos ({model.upcoming.length})
                    </button>
                  )}
                </div>
              )}
              {filteredFeed.length > 0 ? (
                <>
                  <ul className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
                    {(showAllFeed ? filteredFeed : filteredFeed.slice(0, FEED_PREVIEW)).map((item) => (
                      <FeedRow key={item.id} item={item} totalKnown={totalKnown} />
                    ))}
                  </ul>
                  {filteredFeed.length > FEED_PREVIEW && (
                    <button
                      type="button"
                      onClick={() => setShowAllFeed((v) => !v)}
                      className={`mt-1 inline-flex min-h-8 cursor-pointer items-center text-[0.8125rem] text-[var(--ink-secondary)] ${LINK}`}
                    >
                      {showAllFeed ? "Ver menos" : `Ver los ${filteredFeed.length}`}
                    </button>
                  )}
                </>
              ) : (
                <EmptyChart text={channelEmptyText()} />
              )}
            </div>
          )}

          {data.truncatedSymbols.length > 0 && (
            <CardNote>
              Por tope de consulta se priorizaron tus mayores posiciones. Quedaron afuera de las fuentes en vivo: {data.truncatedSymbols.join(", ")}.
            </CardNote>
          )}
          {data.uncoveredSymbols.length > 0 && (
            <CardNote>
              Sin cobertura corporativa (sin CUIT ni CIK cargado): {data.uncoveredSymbols.join(", ")}.
            </CardNote>
          )}
        </>
      )}
    </Card>
  );
}
