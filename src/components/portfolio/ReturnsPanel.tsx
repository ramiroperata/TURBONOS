"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { HowItWorks } from "@/components/macro/TrendBlock";
import { computePortfolioReturns, type PortfolioReturns } from "@/engine/portfolio/returnSeries";
import { riskAdjusted } from "@/engine/portfolio/riskFree";
import type { SampleStatus } from "@/engine/portfolio/twr";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import { fetchJson } from "@/lib/poller";
import type { MacroPoint } from "@/types/macro";
import type { BaseCurrency } from "@/types/portfolioV2";
import { useRiskFreeHistory } from "../useRiskFreeHistory";
import type { PortfolioTabProps } from "./context";
import { CashActions } from "./HealthPanel";
import { Card, DataTable, EmptyChart, Kpi, SignedNumber, SourceIssue } from "./ui";
import { CardNote } from "@/components/macro/parts";

type IpcState = { status: "loading" } | { status: "ready"; points: MacroPoint[] } | { status: "error" };

/** El IPC mensual del INDEC, solo cuando se mide en esa moneda. */
function useIpc(isWanted: boolean): IpcState {
  const [state, setState] = useState<IpcState>({ status: "loading" });
  useEffect(() => {
    if (!isWanted) return;
    const controller = new AbortController();
    fetchJson<{ points: MacroPoint[] }>("/api/macro/series/inflacion-mensual", controller.signal)
      .then(({ points }) => setState({ status: "ready", points }))
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "error" });
      });
    return () => controller.abort();
  }, [isWanted]);
  return state;
}

const signedPct = (v: number | null, decimals = 2) => (v === null ? "sin dato" : formatPct(v * 100, decimals, true));
const MONTHS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const SAMPLE_TEXT: Record<SampleStatus, string | null> = { insufficient: "sin muestra suficiente", low: "muestra corta", ok: null };
const XIRR_TEXT = { too_short: "Menos de 30 días: anualizar no dice nada", invalid_signs: "Faltan aportes o retiros", no_solution: "Con estos flujos no hay una tasa única" } as const;

/** El rendimiento de la cartera entera, con su caja: tiempo, plata, de dónde salió y cuánto riesgo costó. */
export function ReturnsPanel({
  book,
  v2,
  history,
  catalog,
  base,
  emptyText,
  onDeposit,
}: Pick<PortfolioTabProps, "book" | "v2" | "history" | "catalog"> & { base: BaseCurrency; emptyText: string; onDeposit: () => void }) {
  const { panel } = history;
  const ipc = useIpc(base === "REAL_IPC");
  const { unified, cashMode } = v2;
  const ipcPoints = ipc.status === "ready" ? ipc.points : null;
  const returns = useMemo(
    () => (panel && panel.dates.length > 1 ? computePortfolioReturns({ book, unified, panel, catalog, base, mode: cashMode, ipc: ipcPoints }) : null),
    [book, unified, panel, catalog, base, cashMode, ipcPoints]
  );
  const scope = cashMode === "full" ? "Activos, caja y cauciones, desde el primer registro" : "Retorno sobre capital invertido (sin caja)";

  if (!returns || returns.problem === "no_data") {
    return (
      <Card id="pf-retorno" title="Rendimiento de la cartera" note={scope}>
        <EmptyChart text={returns ? "Ninguna tenencia tiene a la vez fecha de compra e historia de precios." : emptyText} />
      </Card>
    );
  }
  if (returns.problem === "cash_negative") {
    return (
      <Card id="pf-retorno" title="Rendimiento de la cartera" note={scope}>
        <p className="mb-3 text-[0.8125rem] text-[var(--ink-primary)]">
          Hay compras sin el depósito que las pagó: el patrimonio llega a cero o menos y no hay un retorno que medir. Cargá los depósitos, o medí solo los activos.
        </p>
        <CashActions onDeposit={onDeposit} />
      </Card>
    );
  }
  return (
    <div className="space-y-4">
      {base === "REAL_IPC" ? <IpcReturn returns={returns} status={ipc.status} scope={scope} /> : <FullReturn returns={returns} scope={scope} hasCash={cashMode === "full"} />}
      {base !== "REAL_IPC" && panel && (
        <div className="grid items-start gap-4 @4xl:grid-cols-3">
          <PeriodTable returns={returns} />
          <RiskAdjustedCard returns={returns} base={base} panel={panel} />
        </div>
      )}
    </div>
  );
}

function Notes({ returns }: { returns: PortfolioReturns }) {
  return (
    <>
      {returns.hadNegativeCash && <SourceIssue text="La caja estuvo negativa en alguna rueda: el retorno incluye plata que no habías cargado. Revisá los depósitos." />}
      {returns.leftOut.length > 0 && <CardNote>No entran, por falta de historia o de fecha de compra: {returns.leftOut.join(", ")}.</CardNote>}
    </>
  );
}

function IpcReturn({ returns, status, scope }: { returns: PortfolioReturns; status: IpcState["status"]; scope: string }) {
  const { real } = returns;
  const hint =
    status === "loading"
      ? "Buscando el IPC"
      : status === "error"
        ? "No llegó el IPC del INDEC"
        : real && real.value !== null
          ? `Del ${formatDateAR(real.from)} al ${formatDateAR(real.to)}`
          : "Hace falta un mes completo con el IPC publicado";
  return (
    <Card id="pf-retorno" title="Rendimiento de la cartera, descontando el IPC" note={scope}>
      <Kpi label="Retorno real acumulado" value={signedPct(status === "ready" ? (real?.value ?? null) : null)} tone={real?.value} hint={hint} />
      <HowItWorks>
        El IPC sale una vez por mes: se mide de fin de mes a fin de mes y solo hasta el último publicado. Por eso acá no hay TIR, descomposición ni ratios diarios: para eso,
        elegí el real por CER.
      </HowItWorks>
      <Notes returns={returns} />
    </Card>
  );
}

function FullReturn({ returns, scope, hasCash }: { returns: PortfolioReturns; scope: string; hasCash: boolean }) {
  const { twr, xirr, split } = returns;
  const first = twr?.days[0]?.date;
  const last = twr?.days.at(-1)?.date;
  const parts = split && [
    { label: "Precio", value: split.price },
    { label: "Renta", value: split.income },
    { label: "Tipo de cambio", value: split.fx },
    { label: "Interacción", value: split.interaction },
  ];
  return (
    <Card id="pf-retorno" title="Rendimiento de la cartera" note={`${scope}${first && last ? `. Del ${formatDateAR(first)} al ${formatDateAR(last)}` : ""}.`}>
      <div className="grid grid-cols-2 gap-3 @4xl:grid-cols-4">
        <Kpi label={hasCash ? "Acumulado con caja (TWR)" : "Acumulado sin caja (TWR)"} value={signedPct(twr?.cumulativeReturn ?? null)} tone={twr?.cumulativeReturn} hint="No depende de cuándo pusiste la plata" />
        <Kpi
          label="Anualizado (TWR)"
          value={twr?.annualizedReturn == null ? "—" : signedPct(twr.annualizedReturn)}
          tone={twr?.annualizedReturn}
          hint={twr?.annualizedReturn == null ? "Se anualiza con más de 365 días" : `Sobre ${formatNumberAR(twr.calendarDays, 0)} días`}
        />
        <Kpi
          label="TIR de tus aportes (XIRR)"
          value={xirr?.status === "ok" ? signedPct(xirr.rate) : "—"}
          tone={xirr?.status === "ok" ? xirr.rate : null}
          hint={!xirr ? undefined : xirr.status === "ok" ? "Anual. Pesa cuándo entró y salió la plata" : XIRR_TEXT[xirr.status]}
        />
        <Kpi label="Ruedas medidas" value={formatNumberAR(returns.daily.length, 0)} />
      </div>
      {xirr?.hasMultipleSignChanges && <SourceIssue text="Los aportes y retiros se alternan: puede haber más de una TIR posible. Tomá el TWR como referencia." />}
      {parts && split && (
        <div className="mt-4">
          <h4 className="text-[0.8125rem] font-medium text-[var(--ink-primary)]">De dónde salió</h4>
          <dl className="mt-1 grid gap-x-8 text-[0.8125rem] @2xl:grid-cols-5">
            {[...parts, { label: "Total", value: split.total }].map((p) => (
              <div key={p.label} className="flex items-baseline justify-between gap-2 border-b border-[var(--border-hairline)] py-1.5 @2xl:block">
                <dt className={p.label === "Total" ? "font-semibold" : "text-[var(--ink-secondary)]"}>{p.label}</dt>
                <dd className={`font-mono tabular-nums ${p.label === "Total" ? "font-semibold" : ""}`}>
                  <SignedNumber value={p.value * 100} decimals={2} suffix="%" />
                </dd>
              </div>
            ))}
          </dl>
          <HowItWorks>
            {returns.base === "REAL_CER" ? "El tipo de cambio ya descuenta el CER. " : ""}
            Interacción: lo que el tipo de cambio agregó sobre lo ganado en precio y renta. Las cuatro suman el total exacto.
          </HowItWorks>
        </div>
      )}
      <Notes returns={returns} />
    </Card>
  );
}

function PeriodTable({ returns }: { returns: PortfolioReturns }) {
  const { twr } = returns;
  if (!twr) return null;
  const years = Object.entries(twr.annualReturns).map(([period, value]) => ({ period, value }));
  const cell = (v: number | null | undefined): ReactNode => (v === null || v === undefined ? "" : <SignedNumber value={v * 100} decimals={1} />);
  return (
    <Card id="pf-meses" title="Mes a mes" note="TWR de cada mes y de cada año, en %. El primero y el último pueden ser parciales." className="@4xl:col-span-2">
      <div className="macro-scroll overflow-x-auto">
        <div className="min-w-[36rem] [&_td]:pl-1.5 [&_thead_th:not(:first-child)]:pl-1.5">
          <DataTable
            caption="Retorno por mes y por año"
            rows={years.sort((a, b) => b.period.localeCompare(a.period))}
            rowKey={(y) => y.period}
            columns={[
              { key: "anio", header: "Año", align: "left", cell: (y) => y.period },
              ...MONTHS.map((name, i) => ({ key: name, header: name, cell: (y: { period: string }) => cell(twr.monthlyReturns[`${y.period}-${String(i + 1).padStart(2, "0")}`]) })),
              { key: "total", header: "Total", cell: (y) => <strong className="font-semibold">{cell(y.value)}</strong> },
            ]}
          />
        </div>
      </div>
    </Card>
  );
}

function RiskAdjustedCard({ returns, base, panel }: { returns: PortfolioReturns; base: BaseCurrency; panel: NonNullable<PortfolioTabProps["history"]["panel"]> }) {
  const isDollar = base === "MEP" || base === "CCL";
  const firstDay = returns.daily[0];
  const { history: ust, isLoading } = useRiskFreeHistory(isDollar && firstDay ? panel.dates[Math.max(0, firstDay.index - 1)] : null);
  const { metrics, riskFree } = useMemo(() => riskAdjusted(base, returns.daily, panel, ust), [base, returns.daily, panel, ust]);
  const status = metrics && SAMPLE_TEXT[metrics.sampleStatus];
  const missing = metrics ? (metrics.sampleStatus === "insufficient" ? "sin muestra suficiente" : "sin dato") : "sin dato";
  const ratio = (v: number | null | undefined) => (v === null || v === undefined ? missing : formatNumberAR(v, 2));
  const rows = [
    { label: "Sharpe", hint: "Exceso sobre la tasa sin riesgo, por unidad de volatilidad", value: ratio(metrics?.sharpe) },
    { label: "Sortino", hint: "Igual, pero solo cuenta las caídas", value: ratio(metrics?.sortino) },
    { label: "Calmar", hint: "Retorno anual sobre la caída máxima", value: metrics && metrics.calmar === null && metrics.observations < 252 ? "desde 252 ruedas" : ratio(metrics?.calmar) },
    { label: "Volatilidad anual", hint: "", value: metrics?.annualizedVolatility == null ? missing : formatPct(metrics.annualizedVolatility * 100, 1) },
    { label: "Caída máxima", hint: "", value: metrics?.maxDrawdown == null ? "sin dato" : formatPct(metrics.maxDrawdown * 100, 1, true) },
  ];
  return (
    <Card id="pf-ratios" title="Retorno por unidad de riesgo" note={`Tasa sin riesgo: ${isLoading ? "bajando la del Tesoro de EE.UU." : riskFree}.`}>
      {status && (
        <p className="mb-1 self-start rounded-md bg-[var(--signal-warn-soft)] px-2 py-1 text-xs text-[var(--ink-primary)]">
          {status[0].toUpperCase() + status.slice(1)}: {formatNumberAR(metrics!.observations, 0)} ruedas
        </p>
      )}
      <dl className="divide-y divide-[var(--border-hairline)]">
        {rows.map((r) => (
          <div key={r.label} className="flex items-baseline justify-between gap-3 py-2">
            <dt className="min-w-0 text-[0.8125rem] text-[var(--ink-primary)]">
              {r.label}
              {r.hint && <span className="block text-xs text-[var(--ink-secondary)]">{r.hint}</span>}
            </dt>
            <dd className="shrink-0 text-right font-mono text-sm tabular-nums text-[var(--ink-primary)]">{r.value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
