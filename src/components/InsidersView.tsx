"use client";

import { useMemo, useState } from "react";
import { ExternalLink, Search, UserCheck } from "lucide-react";
import {
  filterInsiderTrades,
  isInsidersFeedStale,
  shiftDays,
  summarizeByCompany,
  totalBySide,
  type InsiderSideTotal,
} from "@/engine/insidersEngine";
import { formatAxisCompact, formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { usePolledJson } from "@/lib/usePolledJson";
import type { InsidersApiResponse, InsiderSide, InsiderTrade } from "@/types/insiders";
import { InfoTip } from "./InfoTip";

const POLL_INTERVAL_MS = 30 * 60_000;
const RETRY_MS = [10_000, 60_000] as const;
const PAGE_SIZE = 40;

const SIDES: ReadonlyArray<{ key: InsiderSide | null; label: string }> = [
  { key: null, label: "Todo" },
  { key: "COMPRA", label: "Compras" },
  { key: "VENTA", label: "Ventas" },
];
const PERIODS: ReadonlyArray<{ days: number | null; label: string }> = [
  { days: 30, label: "30 días" },
  { days: 90, label: "90 días" },
  { days: null, label: "Todo" },
];

const CARD = "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(15,23,42,0.03)]";
const HEAD_ROW =
  "border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]";

const fmtUsd = (value: number) => formatAxisCompact(value, { prefix: "US$" });
const plural = (n: number, one: string, many: string) => `${formatNumberAR(n, 0)} ${n === 1 ? one : many}`;

function Segmented<T>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
    >
      {options.map((opt) => (
        <button
          key={opt.label}
          type="button"
          aria-pressed={opt.value === value}
          onClick={() => onChange(opt.value)}
          className={`rounded px-2.5 py-0.5 text-xs font-medium transition-colors cursor-pointer ${
            opt.value === value
              ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
              : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

function SideTotal({ label, tone, total }: { label: string; tone: string; total: InsiderSideTotal }) {
  return (
    <div className="px-4 py-3 sm:px-5">
      <div className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-2">
        <span className="font-mono text-xl font-semibold tabular-nums" style={{ color: tone }}>
          {total.count > total.withoutUsd ? fmtUsd(total.usd) : "—"}
        </span>
        <span className="text-xs text-[var(--ink-secondary)]">{plural(total.count, "operación", "operaciones")}</span>
      </div>
      <div className="mt-0.5 text-[0.6875rem] text-[var(--ink-muted)]">
        {total.top ? `${total.top.person}: ${formatPct(total.top.sharePct, 0)} del monto` : "Sin operaciones en dólares"}
        {total.withoutUsd > 0 && ` · ${total.withoutUsd} sin sumar`}
      </div>
    </div>
  );
}

function SideTag({ side }: { side: InsiderSide }) {
  const isBuy = side === "COMPRA";
  return (
    <span
      className="inline-block rounded px-1.5 py-0.5 font-sans text-[0.625rem] font-semibold"
      style={{
        color: isBuy ? "var(--signal-pos)" : "var(--signal-neg)",
        backgroundColor: isBuy ? "var(--signal-pos-soft)" : "var(--signal-neg-soft)",
      }}
    >
      {isBuy ? "Compra" : "Venta"}
    </span>
  );
}

function TradeRow({ trade: t }: { trade: InsiderTrade }) {
  const shareDecimals = Math.min(3, String(t.shares).split(".")[1]?.length ?? 0);
  const notes = [t.isPlanned && "plan automático", t.isAmended && "corregido"].filter(Boolean).join(" · ");
  return (
    <tr className="hover:bg-[var(--surface-hover)]">
      <td className="px-4 py-2 whitespace-nowrap text-[var(--ink-primary)]" title={`Presentado el ${formatDateAR(t.filingDate)}`}>
        {formatDateAR(t.tradeDate)}
      </td>
      <td className="px-2 py-2 font-bold text-[var(--brand-accent)]" title={t.company}>
        {t.ticker}
      </td>
      <td className="px-2 py-2 font-sans">
        <div className="font-medium text-[var(--ink-primary)]">{t.person}</div>
        <div className="text-[0.6875rem] text-[var(--ink-muted)]">
          {t.roles.join(" · ") || "Cargo sin dato"}
          {notes && ` · ${notes}`}
        </div>
      </td>
      <td className="px-2 py-2">
        <SideTag side={t.side} />
      </td>
      <td className="px-2 py-2 font-sans text-[var(--ink-secondary)]" title={t.securityTitle}>
        {t.securityKind === "ADR" ? "ADR" : "Acción"}
      </td>
      <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">{formatNumberAR(t.shares, shareDecimals)}</td>
      <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">{formatMoney(t.price, t.priceCurrency)}</td>
      <td className="px-2 py-2 text-right font-semibold text-[var(--ink-primary)]">
        {t.isSuspect ? (
          <span className="font-sans font-medium text-[var(--signal-warn)]" title="La cantidad y el precio parecen mal cargados en el formulario. Se muestran como se presentaron y no suman.">
            sin verificar
          </span>
        ) : t.valueUsd === null ? formatMoney(t.shares * t.price, "ARS", false, 0) : formatMoney(t.valueUsd, "USD", false, 0)}
      </td>
      <td className="px-4 py-2 text-right">
        <a
          href={t.secUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Formulario de ${t.person} en la SEC`}
          className="inline-flex items-center gap-1 font-sans text-[var(--ink-secondary)] hover:text-[var(--brand-accent)]"
        >
          SEC <ExternalLink className="h-3 w-3" />
        </a>
      </td>
    </tr>
  );
}

export function InsidersView({ todayISO }: { todayISO: string }) {
  const [data, setData] = useState<InsidersApiResponse | null>(null);
  const [hasError, setHasError] = useState(false);
  const [ticker, setTicker] = useState<string | null>(null);
  const [side, setSide] = useState<InsiderSide | null>(null);
  const [days, setDays] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);

  usePolledJson<InsidersApiResponse>("/api/insiders-ar", {
    intervalMs: POLL_INTERVAL_MS,
    retryMs: RETRY_MS,
    onData: (d) => {
      setData(d);
      setHasError(false);
    },
    onError: () => setHasError(true),
  });

  const sinceISO = days === null ? null : shiftDays(todayISO, -days);
  // La tabla por empresa no se achica al elegir una: sirve para pasar de una a otra.
  const market = useMemo(
    () => filterInsiderTrades(data?.trades ?? [], { ticker: null, side: null, query, sinceISO }),
    [data, query, sinceISO]
  );
  const companies = useMemo(() => summarizeByCompany(market), [market]);
  const ofTicker = useMemo(() => (ticker ? market.filter((t) => t.ticker === ticker) : market), [market, ticker]);
  const buys = useMemo(() => totalBySide(ofTicker, "COMPRA"), [ofTicker]);
  const sells = useMemo(() => totalBySide(ofTicker, "VENTA"), [ofTicker]);
  const rows = side ? ofTicker.filter((t) => t.side === side) : ofTicker;
  const visible = showAll ? rows : rows.slice(0, PAGE_SIZE);

  if (!data) {
    return (
      <section aria-label="Insiders de empresas argentinas" className={`${CARD} p-5`}>
        {hasError ? (
          <p role="alert" className="text-sm text-[var(--ink-secondary)]">
            Sin dato: la fuente de insiders no responde. Se vuelve a intentar sola.
          </p>
        ) : (
          <p role="status" className="text-sm text-[var(--ink-muted)]">
            Cargando las compras y ventas informadas a la SEC…
          </p>
        )}
      </section>
    );
  }

  const isStale = data.source === "guardado" || hasError || isInsidersFeedStale(data.generatedAt, todayISO);
  const silent = data.issuers.filter((i) => i.filings === 0).map((i) => i.ticker);
  const maxUsd = Math.max(1, ...companies.flatMap((c) => [c.buysUsd, c.sellsUsd]));

  return (
    <section aria-label="Insiders de empresas argentinas" className="space-y-4">
      <div className={`${CARD} overflow-hidden`}>
        <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 sm:px-5">
          <div className="max-w-2xl">
            <div className="flex items-center gap-0.5">
              <h2 className="flex items-center gap-2 text-sm font-bold tracking-tight text-[var(--ink-primary)]">
                <UserCheck className="h-4 w-4 text-[var(--brand-accent)]" />
                Insiders de empresas argentinas
              </h2>
              <InfoTip label="Insiders de empresas argentinas">
                <p>
                  Compras y ventas de directores, ejecutivos y grandes accionistas, según los Form 4 que presentan en la SEC. Las empresas que cotizan
                  únicamente en BYMA no los presentan y no aparecen.
                </p>
                <p className="mt-1.5">
                  El precio y la cantidad de un ADR no se comparan con los de la acción: un ADR suele reunir varias acciones. El papel es el que declara el formulario.
                </p>
                <p className="mt-1.5">El formulario no distingue una operación en el mercado de una privada. No es una recomendación.</p>
              </InfoTip>
            </div>
            <p className={`mt-1 text-[0.6875rem] ${isStale ? "text-[var(--signal-warn)]" : "text-[var(--ink-muted)]"}`}>
              {isStale ? "Último dato guardado: " : "Leído de la SEC el "}
              {formatDateAR(data.generatedAt.slice(0, 10))} · presentados desde el {formatDateAR(data.windowStart)}
            </p>
          </div>
          <Segmented
            label="Período"
            options={PERIODS.map((p) => ({ value: p.days, label: p.label }))}
            value={days}
            onChange={setDays}
          />
        </div>
        <div className="grid grid-cols-1 divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)] sm:grid-cols-2 sm:divide-x sm:divide-y-0">
          <SideTotal label={ticker ? `Compras de ${ticker}` : "Compras"} tone="var(--signal-pos)" total={buys} />
          <SideTotal label={ticker ? `Ventas de ${ticker}` : "Ventas"} tone="var(--signal-neg)" total={sells} />
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-12">
        <div className={`${CARD} overflow-hidden xl:col-span-4`}>
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3">
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">Por empresa</h3>
            {ticker && (
              <button
                type="button"
                onClick={() => setTicker(null)}
                className="text-xs font-medium text-[var(--brand-accent)] hover:underline cursor-pointer"
              >
                Ver todas
              </button>
            )}
          </div>
          {companies.length === 0 ? (
            <p className="px-4 py-6 text-xs text-[var(--ink-muted)]">Sin operaciones con este filtro.</p>
          ) : (
            <ul className="divide-y divide-[var(--border-hairline)]">
              {companies.map((c) => (
                <li key={c.ticker}>
                  <button
                    type="button"
                    aria-pressed={ticker === c.ticker}
                    onClick={() => {
                      setTicker(ticker === c.ticker ? null : c.ticker);
                      setShowAll(false);
                    }}
                    className={`grid w-full grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] items-center gap-3 px-4 py-2 text-left text-xs transition-colors cursor-pointer ${
                      ticker === c.ticker ? "bg-[var(--brand-soft)]" : "hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="block font-mono font-bold text-[var(--brand-accent)]">{c.ticker}</span>
                      <span className="block truncate text-[0.6875rem] text-[var(--ink-muted)]" title={c.company}>
                        {c.company} · {plural(c.people, "persona", "personas")}
                      </span>
                    </span>
                    <span className="space-y-1 font-mono text-[0.6875rem] tabular-nums">
                      {(
                        [
                          { name: "Compras", n: c.buys, usd: c.buysUsd, color: "var(--signal-pos)" },
                          { name: "Ventas", n: c.sells, usd: c.sellsUsd, color: "var(--signal-neg)" },
                        ] as const
                      )
                        .filter((s) => s.n > 0)
                        .map((s) => (
                          <span key={s.name} className="grid grid-cols-[1fr_auto] items-center gap-2">
                            <span className="h-1.5 rounded-full" aria-hidden
                              style={{ width: `${Math.max(2, (s.usd / maxUsd) * 100)}%`, backgroundColor: s.color }} />
                            <span className="text-[var(--ink-secondary)]">
                              <span className="sr-only">{s.name}: </span>
                              {s.usd > 0 ? fmtUsd(s.usd) : "sin sumar"} ({s.n})
                            </span>
                          </span>
                        ))}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className={`${CARD} overflow-hidden xl:col-span-8`}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3">
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">
              Operaciones{ticker ? ` de ${ticker}` : ""}{" "}
              <span className="font-mono text-xs font-medium text-[var(--ink-muted)]">{rows.length}</span>
            </h3>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <Segmented
                label="Compras o ventas"
                options={SIDES.map((s) => ({ value: s.key, label: s.label }))}
                value={side}
                onChange={setSide}
              />
              <div className="relative w-full sm:w-52">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
                <input
                  id="insiders-search"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Buscar persona o empresa"
                  placeholder="Buscar persona o empresa…"
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] py-1.5 pl-8 pr-2 text-xs focus:border-[var(--brand-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-accent)]/15"
                />
              </div>
            </div>
          </div>
          {rows.length === 0 ? (
            <p className="px-4 py-6 text-xs text-[var(--ink-muted)]">Sin operaciones con este filtro.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[45rem] border-collapse text-left text-xs xl:max-2xl:min-w-0 xl:max-2xl:[&_:is(td,th)]:px-1.5">
                <thead>
                  <tr className={HEAD_ROW}>
                    <th className="px-4 py-2.5">Fecha</th>
                    <th className="px-2 py-2.5">Empresa</th>
                    <th className="px-2 py-2.5">Insider</th>
                    <th className="px-2 py-2.5">Tipo</th>
                    <th className="px-2 py-2.5">Papel</th>
                    <th className="px-2 py-2.5 text-right">Cantidad</th>
                    <th className="px-2 py-2.5 text-right">Precio</th>
                    <th className="px-2 py-2.5 text-right">Monto</th>
                    <th className="px-4 py-2.5 text-right">Fuente</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                  {visible.map((t) => (
                    <TradeRow key={t.id} trade={t} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows.length > visible.length && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="w-full border-t border-[var(--border-hairline)] px-4 py-2.5 text-xs font-medium text-[var(--brand-accent)] hover:bg-[var(--surface-hover)] cursor-pointer"
            >
              Mostrar las {rows.length}
            </button>
          )}
        </div>
      </div>

      <ul className="space-y-1 px-1 text-[0.6875rem] text-[var(--ink-muted)] empty:hidden">
        {silent.length > 0 && <li>Sin presentaciones en el período: {silent.join(", ")}.</li>}
        {data.trades.some((t) => t.isSuspect) && (
          <li>
            «Sin verificar»: la cantidad y el precio parecen mal cargados en el formulario. Se muestran como se presentaron y no suman en los totales.
          </li>
        )}
        {data.discarded > 0 && <li>Operaciones incompletas que no se muestran: {data.discarded}.</li>}
      </ul>
    </section>
  );
}
