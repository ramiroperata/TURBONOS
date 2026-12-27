"use client";

import { useEffect } from "react";
import { ExternalLink, X } from "lucide-react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  FILING_ISSUES,
  ebitdaGapReason,
  missingCloses,
  pointYearBefore,
  type FilingIssue,
  type IssuerCredit,
} from "@/engine/issuerCredit";
import { usdYieldLabel } from "@/engine/yieldDisplay";
import { paperOfIssuer } from "@/lib/equity/companies";
import { formatDateAR, formatMonthLabel, formatNumberAR, formatPct } from "@/lib/format";
import type { EquityList } from "@/types/equity";
import type { CorporateBondRow, UsdYieldConvention } from "@/types/turbonos";
import {
  CREDIT_METADATA,
  INDICATORS,
  findIssuerCredit,
  formatIndicator,
  indicator,
  sectorMedian,
  type IndicatorKey,
} from "./issuerCredits";
import { InfoTip } from "../InfoTip";

interface IssuerDrawerProps {
  issuerName: string;
  corporateRows: CorporateBondRow[];
  usdYieldConvention: UsdYieldConvention;
  onSelectBond: (ticker: string) => void;
  /** Va a la ficha de su acción, si cotiza en Buenos Aires. */
  onOpenPaper: (paper: { list: EquityList; symbol: string }) => void;
  onClose: () => void;
}

const HISTORY = (["debt", "liquidity", "ebitda", "netDebtToEbitda", "liquidityToShortDebt", "shortDebtPct"] as const).map(indicator);

const CARD = "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)]";
const TITLE = "text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]";
const HEAD_ROW =
  "border-y border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-right text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]";
const TICK = { fontSize: "0.625rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" };

const monthOf = (closeISO: string) => formatMonthLabel(closeISO.slice(0, 7));

function EvolutionChart({ credit, field, reference }: { credit: IssuerCredit; field: IndicatorKey; reference?: number }) {
  const { label, format } = indicator(field);
  const missing = missingCloses(credit.points);
  // Los trimestres que faltan van vacíos: la línea se corta en lugar de unir lo que no se sabe.
  const data = [
    ...credit.points.map((p) => ({ closeISO: p.closeISO, value: p[field] })),
    ...missing.map((closeISO) => ({ closeISO, value: null })),
  ].sort((a, b) => a.closeISO.localeCompare(b.closeISO));
  const known = data.filter((d) => d.value !== null).length;

  return (
    <figure className="min-w-0">
      <figcaption className="mb-1 text-[0.6875rem] font-semibold text-[var(--ink-secondary)]">{label}</figcaption>
      <div className="h-[9rem]">
        {known < 2 ? (
          <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-[var(--border-hairline)] px-3 text-center text-xs text-[var(--ink-muted)]">
            Sin datos suficientes para ver la evolución.
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 6, right: 20, left: -18, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--border-hairline)" />
              <XAxis dataKey="closeISO" tick={TICK} tickFormatter={monthOf} minTickGap={24} />
              <YAxis tick={TICK} tickFormatter={(v: number) => formatNumberAR(v, 1)} domain={[(min: number) => Math.min(0, min), "auto"]} />
              {reference !== undefined && <ReferenceLine y={reference} stroke="var(--ink-muted)" strokeDasharray="4 3" />}
              <Tooltip
                content={({ active, payload }) => {
                  const d = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
                  return d ? (
                    <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 font-mono text-xs tabular-nums shadow-md">
                      <div className="text-[var(--ink-muted)]">{formatDateAR(d.closeISO)}</div>
                      <div className="font-bold text-[var(--ink-primary)]">{format(d.value)}</div>
                    </div>
                  ) : null;
                }}
              />
              <Line
                dataKey="value"
                stroke="var(--brand-accent)"
                strokeWidth={2}
                dot={{ r: 2.5, fill: "var(--brand-accent)" }}
                connectNulls={false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </figure>
  );
}

/** Ficha crediticia de un emisor: indicadores, evolución, sus ONs y cada balance. */
export function IssuerDrawer({ issuerName, corporateRows, usdYieldConvention, onSelectBond, onOpenPaper, onClose }: IssuerDrawerProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const credit = findIssuerCredit(issuerName);
  if (!credit) return null;
  const { issuer, points, latest } = credit;
  const before = pointYearBefore(credit);
  const paper = paperOfIssuer(issuer.name);
  const bonds = corporateRows.filter((r) => r.item.issuer === issuer.name);
  const missing = missingCloses(points);
  const gap = ebitdaGapReason(credit);
  const hasMedian = INDICATORS.some((i) => !i.isAmount && sectorMedian(issuer.sector, i.key) !== null);
  const issues = (Object.keys(FILING_ISSUES) as FilingIssue[])
    .map((issue) => ({ issue, closes: points.filter((p) => p.filing.issues?.includes(issue)).map((p) => p.closeISO) }))
    .filter(({ closes }) => closes.length > 0);

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`Ficha del emisor ${issuer.name}`}>
      {/* Sin desenfoque: el navegador lo recalcula en cada cuadro y traba el desplazamiento. */}
      <div className="fixed inset-0 bg-[var(--overlay-scrim)]" onClick={onClose} />
      <aside
        id="issuer-drawer"
        className="relative z-10 flex h-full w-full max-w-3xl flex-col border-l border-[var(--border-hairline)] bg-[var(--surface-subtle)] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--surface-panel)] px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-lg font-bold tracking-tight text-[var(--ink-primary)]">{issuer.name}</h2>
            <p className="mt-1 text-xs text-[var(--ink-muted)]">
              {issuer.sector}
              {latest &&
                ` · Balance ${latest.filing.basis === "CONSOLIDADO" ? "consolidado" : "individual"} al ${formatDateAR(latest.closeISO)}, presentado el ${formatDateAR(latest.filing.filedISO)}`}
            </p>
            {paper && (
              <button
                type="button"
                onClick={() => onOpenPaper(paper)}
                className="mt-1.5 cursor-pointer text-xs font-semibold text-[var(--brand-accent)] hover:underline"
              >
                Ver {paper.list === "stocks" ? "la acción" : "el CEDEAR"}, {paper.symbol}
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar ficha del emisor"
            className="shrink-0 cursor-pointer rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {(issuer.note || gap) && (
            <div className={`${CARD} space-y-1 p-4 text-xs leading-relaxed text-[var(--ink-secondary)]`}>
              {issuer.note && <p>{issuer.note}</p>}
              {gap && !issuer.isBank && <p>Sin deuda sobre EBITDA: {gap}</p>}
            </div>
          )}

          <section className={`${CARD} overflow-hidden`}>
            <h3 className={`${TITLE} px-4 pb-2 pt-4`}>Indicadores</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className={HEAD_ROW}>
                    <th className="py-2 pl-4 pr-2 text-left font-semibold">Indicador</th>
                    <th className="px-2 py-2 font-semibold">{latest ? monthOf(latest.closeISO) : "Último"}</th>
                    <th className="px-2 py-2 font-semibold">Un año antes</th>
                    {hasMedian && (
                      <th className="py-2 pl-2 pr-4 font-semibold" title="Mediana del último balance de los emisores del mismo sector">
                        Mediana {issuer.sector}
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                  {INDICATORS.map((i) => (
                    <tr key={i.key}>
                      <td className="py-1.5 pl-4 pr-2 text-left font-sans">
                        <div className="text-[var(--ink-primary)]">{i.label}</div>
                        <div className="text-[0.625rem] leading-snug text-[var(--ink-muted)]">{i.help}</div>
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 font-semibold text-[var(--ink-primary)]">{formatIndicator(credit, latest, i)}</td>
                      <td className="whitespace-nowrap px-2 py-1.5">{formatIndicator(credit, before, i)}</td>
                      {hasMedian && (
                        <td className="whitespace-nowrap py-1.5 pl-2 pr-4">{i.isAmount ? "—" : i.format(sectorMedian(issuer.sector, i.key))}</td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {!issuer.isBank && (
            <section className={`${CARD} p-4`}>
              <h3 className={`${TITLE} mb-3`}>Evolución</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <EvolutionChart credit={credit} field="netDebtToEbitda" />
                <EvolutionChart credit={credit} field="liquidityToShortDebt" reference={1} />
              </div>
            </section>
          )}

          <section className={`${CARD} overflow-hidden`}>
            <h3 className={`${TITLE} px-4 pt-4`}>Sus ONs</h3>
            {bonds.length === 0 ? (
              <p className="px-4 pb-4 pt-2 text-xs text-[var(--ink-muted)]">No tiene ONs en el catálogo.</p>
            ) : (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className={HEAD_ROW}>
                      <th className="py-2 pl-4 pr-2 text-left font-semibold">ON</th>
                      <th className="px-2 py-2 font-semibold">Vencimiento</th>
                      <th className="px-2 py-2 font-semibold">{usdYieldLabel(usdYieldConvention)}</th>
                      <th className="py-2 pl-2 pr-4 font-semibold">vs UST</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)] text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                    {bonds.map((r) => (
                      <tr key={r.item.ticker} onClick={() => onSelectBond(r.item.ticker)} className="cursor-pointer hover:bg-[var(--surface-hover)]">
                        <td className="py-1.5 pl-4 pr-2 text-left font-bold text-[var(--ink-primary)]">
                          <button type="button" aria-label={`Ver detalle de ${r.displayTicker}`} className="cursor-pointer hover:underline">
                            {r.displayTicker}
                          </button>
                        </td>
                        <td className="px-2 py-1.5">{formatDateAR(r.item.maturityDate)}</td>
                        <td className="px-2 py-1.5">{formatPct(usdYieldConvention === "sa" ? r.impliedTirSaPct : r.impliedTirTeaPct, 2)}</td>
                        <td className="whitespace-nowrap py-1.5 pl-2 pr-4">
                          {r.spreadOverUstBps === null ? "—" : `${r.spreadOverUstBps > 0 ? "+" : ""}${formatNumberAR(r.spreadOverUstBps, 0)} pb`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className={`${CARD} overflow-hidden`}>
            <div className="flex items-center gap-0.5 px-4 pb-2 pt-4">
              <h3 className={TITLE}>Balances</h3>
              <InfoTip label="Balances">
                Fuente: {CREDIT_METADATA.source}. Dólares al {CREDIT_METADATA.fxSource}; inflación, {CREDIT_METADATA.ipcSource}. La
                planilla no trae el detalle de vencimientos, garantías ni compromisos: están en las notas del balance.
              </InfoTip>
            </div>
            <div className="overflow-x-auto">
              <table id="issuer-filings-table" className="w-full min-w-[42rem] text-xs">
                <thead>
                  <tr className={HEAD_ROW}>
                    <th className="py-2 pl-4 pr-2 text-left font-semibold">Cierre</th>
                    {HISTORY.map((i) => (
                      <th key={i.key} className="px-2 py-2 font-semibold" title={i.help}>
                        {i.short}
                      </th>
                    ))}
                    <th className="py-2 pl-2 pr-4 font-semibold">Fuente</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                  {[...points].reverse().map((p) => (
                    <tr key={p.closeISO}>
                      <td className="whitespace-nowrap py-1.5 pl-4 pr-2 text-left text-[var(--ink-primary)]">
                        {formatDateAR(p.closeISO)}
                        {p.filing.basis !== latest?.filing.basis && (
                          <span className="ml-1 font-sans text-[0.625rem] text-[var(--ink-muted)]">
                            {p.filing.basis === "CONSOLIDADO" ? "consolidado" : "individual"}
                          </span>
                        )}
                        {p.filing.issues && (
                          <span className="ml-1 text-[var(--signal-warn)]" title={p.filing.issues.map((i) => FILING_ISSUES[i]).join(" ")}>
                            *
                          </span>
                        )}
                      </td>
                      {HISTORY.map((i) => (
                        <td key={i.key} className="whitespace-nowrap px-2 py-1.5">
                          {formatIndicator(credit, p, i)}
                        </td>
                      ))}
                      <td className="py-1.5 pl-2 pr-4">
                        <a
                          href={p.filing.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Balance al ${formatDateAR(p.closeISO)} en la CNV`}
                          className="inline-flex items-center gap-1 font-sans text-[var(--brand-accent)] hover:underline"
                        >
                          CNV <ExternalLink className="h-3 w-3" />
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="space-y-1 px-4 py-3 text-[0.6875rem] leading-relaxed text-[var(--ink-muted)] empty:hidden">
              {issues.map(({ issue, closes }) => (
                <p key={issue}>
                  * {FILING_ISSUES[issue]} Balances: {closes.map(monthOf).join(", ")}.
                </p>
              ))}
              {missing.length > 0 && <p>Sin planilla usable en la CNV: {missing.map(formatDateAR).join(", ")}.</p>}
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
