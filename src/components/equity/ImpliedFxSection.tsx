"use client";

import { useMemo, useState } from "react";
import { fxGapPct, MAX_FX_GAP_PCT, readImpliedFx, type ImpliedFxRead } from "@/engine/equity/impliedFx";
import { medianOf } from "@/engine/macro/trimmedInflation";
import { buildLinearAxis } from "@/lib/axisTicks";
import type { EquityMarket } from "@/lib/equity/useEquityMarket";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import { EmptyChart, Legend, MacroCard, MAIN_COLOR, REFERENCE_COLOR, TooltipBox } from "../macro/parts";
import { Missing, NoData, Notes, priceText, Stat, StatStrip, TableSkeleton, ThinTag, type EquitySession } from "./equityParts";

/** Un papel que cotiza acá y en Nueva York: una acción con ADR o un CEDEAR. */
export interface ImpliedFxRow {
  symbol: string;
  name: string;
  localArs: number | null;
  /** Rueda del precio local. null: no se sabe. */
  localDate: string | null;
  usSymbol: string;
  usd: number | null;
  /** Papeles locales que equivalen a uno de Nueva York. */
  ratio: number;
  /** Está cargado el documento del que sale `ratio`. */
  isRatioSourced: boolean;
  isThin: boolean;
}

type ReadRow = ImpliedFxRow & { read: ImpliedFxRead | null };
type Reference = { ticker: string; ccl: number };

/** Un papel más lejos que esto aplasta la escala: queda en la tabla y se avisa abajo del gráfico. */
const OFF_SCALE_PCT = 10;
const BAND_COLOR = `color-mix(in srgb, ${REFERENCE_COLOR} 13%, transparent)`;
/** Alto de `n` renglones. Al lado de la tabla se estira para terminar a su altura. */
const rowsHigh = (n: number) => `calc(var(--row) * ${n})`;

const cclText = (value: number) => formatNumberAR(value, 1);

/** Cada papel en su renglón y todos en la misma escala, con el CCL de los bonos como referencia. */
function DotPlot({ rows, references }: { rows: readonly ReadRow[]; references: readonly Reference[] }) {
  const [active, setActive] = useState<string | null>(null);
  const base = references[0] ?? null;
  const points = rows.flatMap((r) => (r.read && Math.abs(r.read.gapPct ?? 0) <= OFF_SCALE_PCT ? [{ ...r, read: r.read }] : []));
  const offScale = rows.filter((r) => r.read && Math.abs(r.read.gapPct ?? 0) > OFF_SCALE_PCT);
  if (points.length === 0) return <EmptyChart text="Sin precios de Nueva York no hay dólar implícito para comparar." />;

  const band = base && { from: base.ccl * (1 - MAX_FX_GAP_PCT / 100), to: base.ccl * (1 + MAX_FX_GAP_PCT / 100) };
  const values = [...points.map((p) => p.read.implied), ...references.map((r) => r.ccl), ...(band ? [band.from, band.to] : [])];
  const span = Math.max(...values) - Math.min(...values);
  const { domain, ticks, decimals } = buildLinearAxis(values, { pad: Math.max(span * 0.06, 1), targetCount: 5 });
  const at = (value: number) => `${((value - domain[0]) / (domain[1] - domain[0])) * 100}%`;
  const isLeftHalf = (value: number) => value < (domain[0] + domain[1]) / 2;

  const summary = `CCL implícito de ${points.length} papeles, de ${cclText(Math.min(...points.map((p) => p.read.implied)))} a ${cclText(
    Math.max(...points.map((p) => p.read.implied))
  )}. ${references.map((r) => `${r.ticker}: ${cclText(r.ccl)}`).join(", ")}.`;

  return (
    <>
      <Legend
        items={[
          { label: "Papel", color: MAIN_COLOR, mark: "dot" },
          ...(base && points.some((p) => p.read.isOff)
            ? [{ label: `Se aparta más de ${MAX_FX_GAP_PCT}% de ${base.ticker}`, color: MAIN_COLOR, mark: "ring" as const }]
            : []),
          ...references.map((r, i) => ({ label: r.ticker, color: REFERENCE_COLOR, mark: i === 0 ? ("line" as const) : ("dashed" as const) })),
          ...(base ? [{ label: `${base.ticker} ±${MAX_FX_GAP_PCT}%`, color: BAND_COLOR, mark: "bar" as const }] : []),
        ]}
      />
      <div role="img" aria-label={summary} className="flex gap-2.5 pr-4 [--row:1.375rem] xl:[--row:2.45rem]" onMouseLeave={() => setActive(null)}>
        <div className="shrink-0" style={{ paddingTop: `${references.length * 1.125}rem` }}>
          {points.map((p) => (
            <div
              key={p.symbol}
              onMouseEnter={() => setActive(p.symbol)}
              className={`flex items-center justify-end font-mono text-xs ${active === p.symbol ? "text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]"}`}
              style={{ height: rowsHigh(1) }}
            >
              {p.symbol}
            </div>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          {references.map((r) => (
            <div key={r.ticker} className="relative h-[1.125rem] font-mono text-xs leading-none text-[var(--ink-secondary)]">
              <span
                className={`absolute whitespace-nowrap ${isLeftHalf(r.ccl) ? "" : "-translate-x-full"}`}
                style={{ left: at(r.ccl) }}
              >
                {r.ticker} {cclText(r.ccl)}
              </span>
            </div>
          ))}
          <div className="relative border-b border-[var(--border-strong)]" style={{ height: rowsHigh(points.length) }}>
            {band && <div className="absolute inset-y-0" style={{ left: at(band.from), right: `calc(100% - ${at(band.to)})`, backgroundColor: BAND_COLOR }} />}
            {ticks.map((t) => (
              <div key={t} className="absolute inset-y-0 border-l border-[var(--border-hairline)]" style={{ left: at(t) }} />
            ))}
            {references.map((r, i) => (
              <div
                key={r.ticker}
                className={`absolute inset-y-0 -translate-x-1/2 border-l-2 ${i === 0 ? "" : "border-dashed"}`}
                style={{ left: at(r.ccl), borderColor: REFERENCE_COLOR }}
              />
            ))}
            {points.map((p, i) => {
              const isActive = active === p.symbol;
              const isLow = i > points.length / 2;
              return (
                <div
                  key={p.symbol}
                  onMouseEnter={() => setActive(p.symbol)}
                  className={`absolute inset-x-0 ${isActive ? "z-10 bg-[var(--ink-primary)]/5" : ""}`}
                  style={{ top: rowsHigh(i), height: rowsHigh(1) }}
                >
                  <span
                    className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-[0_0_0_2px_var(--surface-panel)]"
                    style={{
                      left: at(p.read.implied),
                      borderColor: MAIN_COLOR,
                      backgroundColor: p.read.isOff ? "var(--surface-panel)" : MAIN_COLOR,
                    }}
                  />
                  {isActive && (
                    <div
                      className={`pointer-events-none absolute w-max ${isLow ? "bottom-full mb-1" : "top-full mt-1"} ${
                        isLeftHalf(p.read.implied) ? "" : "-translate-x-full"
                      }`}
                      style={{ left: at(p.read.implied) }}
                    >
                      <TooltipBox
                        title={`${p.symbol} · ${p.name}`}
                        rows={[
                          { label: "CCL implícito", value: cclText(p.read.implied), color: MAIN_COLOR },
                          ...(base && p.read.gapPct !== null ? [{ label: `Contra ${base.ticker}`, value: formatPct(p.read.gapPct, 2, true) }] : []),
                        ]}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="relative h-5 font-mono text-[0.6875rem] text-[var(--ink-secondary)]">
            {ticks.map((t) => (
              <span key={t} className="absolute top-1 -translate-x-1/2 whitespace-nowrap" style={{ left: at(t) }}>
                {formatNumberAR(t, decimals)}
              </span>
            ))}
          </div>
        </div>
      </div>
      {offScale.length > 0 && (
        <p className="mt-2 text-xs text-[var(--signal-warn)]">
          Fuera del gráfico, a más de {OFF_SCALE_PCT}%: {offScale.map((r) => `${r.symbol} (${formatPct(r.read!.gapPct, 1, true)})`).join(", ")}.
        </p>
      )}
    </>
  );
}

const TH = "border-b border-[var(--border-strong)] py-2 text-xs font-medium leading-tight text-[var(--ink-secondary)]";
const TD = "border-b border-[var(--border-hairline)] py-1.5 align-baseline font-mono text-xs leading-tight tabular-nums sm:text-[0.8125rem]";
const SMALL = "block font-sans text-[0.6875rem] leading-tight text-[var(--ink-secondary)]";
const WIDE = "max-sm:hidden";

/**
 * El dólar que sale de comparar cada papel con el mismo en Nueva York. Recibe las filas armadas, así sirve igual
 * para las acciones con ADR y para los CEDEARs.
 */
export function ImpliedFxSection({
  rows,
  bondCcl,
  market,
  session,
  openSymbol,
  onOpen,
}: {
  rows: readonly ImpliedFxRow[];
  /** CCL de cada bono de referencia. El primero con dato es contra el que se compara. */
  bondCcl: ReadonlyArray<{ ticker: string; ccl: number | null }>;
  market: EquityMarket;
  session: EquitySession;
  openSymbol: string | null;
  onOpen: (symbol: string) => void;
}) {
  const references = useMemo(() => bondCcl.flatMap((b): Reference[] => (b.ccl === null ? [] : [{ ticker: b.ticker, ccl: b.ccl }])), [bondCcl]);
  const base = references[0] ?? null;
  const read = useMemo(
    () =>
      rows
        .map((r): ReadRow => ({ ...r, read: readImpliedFx(r, base?.ccl ?? null) }))
        // Lo que no tiene dato, al final.
        .sort((a, b) => (b.read?.implied ?? 0) - (a.read?.implied ?? 0) || a.symbol.localeCompare(b.symbol)),
    [rows, base?.ccl]
  );

  if (!market.panel) {
    return market.panelStatus === "error" ? (
      <NoData text="No responden los precios de las acciones ni los de los ADR: no hay dólar implícito para calcular." onRetry={market.refresh} />
    ) : (
      <TableSkeleton label="Cargando los precios de los ADR" />
    );
  }

  const withRead = read.flatMap((r) => (r.read ? [r.read] : []));
  const median = withRead.length > 0 ? medianOf(withRead.map((r) => r.implied)) : null;
  const medianGap = fxGapPct(median, base?.ccl ?? null);
  const off = withRead.filter((r) => r.isOff).length;

  return (
    <>
      <StatStrip label="Resumen del dólar implícito">
        {bondCcl.map(({ ticker, ccl }) => (
          <Stat key={ticker} label={`CCL de ${ticker}`} value={ccl === null ? null : formatMoney(ccl, "ARS")} />
        ))}
        <Stat
          label="CCL de los ADR, mediana"
          value={median === null ? null : formatMoney(median, "ARS")}
          hint={medianGap === null || !base ? undefined : `${formatPct(medianGap, 2, true)} contra ${base.ticker}`}
        />
        <Stat
          label={`Se apartan más de ${MAX_FX_GAP_PCT}%`}
          value={!base || withRead.length === 0 ? null : `${off} de ${withRead.length}`}
          hint={base ? `Contra ${base.ticker}` : undefined}
        />
      </StatStrip>

      <div className="grid grid-cols-1 items-start gap-3.5 xl:grid-cols-2">
        <MacroCard
          id="equity-dolar-grafico"
          title="CCL implícito de cada papel"
          note="Pesos por dólar. Buenos Aires y Nueva York no cierran a la misma hora: una diferencia no es una señal."
        >
          <DotPlot rows={read} references={references} />
        </MacroCard>

        <MacroCard
          id="equity-dolar-tabla"
          title="Cómo sale la cuenta"
          note="Precio local por la cantidad de acciones que tiene un ADR, dividido por el precio del ADR."
        >
          <table className="w-full border-separate border-spacing-0">
            <caption className="sr-only">Dólar implícito de cada papel, del más alto al más bajo</caption>
            <thead>
              <tr>
                <th scope="col" className={`${TH} text-left`}>
                  Papel
                </th>
                <th scope="col" className={`${TH} pl-2 text-right`}>
                  Local $
                </th>
                <th scope="col" className={`${TH} ${WIDE} pl-3 text-right`} title="Acciones locales que representa un ADR">
                  Acciones por ADR
                </th>
                <th scope="col" className={`${TH} pl-2 text-right`}>
                  ADR US$
                </th>
                <th scope="col" className={`${TH} pl-2 text-right`} aria-sort="descending">
                  CCL
                </th>
                <th scope="col" className={`${TH} pl-2 text-right`}>
                  {base ? `Contra ${base.ticker}` : "Diferencia"}
                </th>
              </tr>
            </thead>
            <tbody>
              {read.map((r) => {
                const isOld = r.localDate !== null && r.localDate !== session.iso;
                return (
                  <tr
                    key={r.symbol}
                    onClick={() => onOpen(r.symbol)}
                    className={`group cursor-pointer hover:bg-[var(--surface-hover)] ${openSymbol === r.symbol ? "bg-[var(--surface-hover)]" : ""}`}
                  >
                    <th scope="row" className={`${TD} w-full max-w-0 min-w-16 text-left font-normal`}>
                      <span className="flex items-center gap-1.5">
                        {/* Sin acción propia: el clic, o Enter en el teclado, llega a la fila. */}
                        <button
                          type="button"
                          aria-haspopup="dialog"
                          className="cursor-pointer font-bold text-[var(--ink-primary)] underline-offset-4 group-hover:underline"
                        >
                          <span className="sr-only">Abrir la ficha de </span>
                          {r.symbol}
                        </button>
                        {r.isThin && <ThinTag />}
                      </span>
                      <span className={`${SMALL} truncate`} title={r.name}>
                        {r.name}
                      </span>
                    </th>
                    <td className={`${TD} whitespace-nowrap pl-2 text-right text-[var(--ink-primary)]`}>
                      {r.localArs === null ? <Missing why="Ninguna fuente trae el precio local." /> : priceText(r.localArs)}
                      {isOld && (
                        <span className={`${SMALL} !text-[var(--signal-warn)]`} title={`No operó en la última rueda: es del ${formatDateAR(r.localDate!)}`}>
                          del {formatDayMonth(r.localDate!)}
                        </span>
                      )}
                    </td>
                    <td className={`${TD} ${WIDE} pl-3 text-right text-[var(--ink-secondary)]`}>{formatNumberAR(r.ratio, 0)}</td>
                    <td className={`${TD} whitespace-nowrap pl-2 text-right text-[var(--ink-primary)]`}>
                      {r.usd === null ? <Missing why="No llegó el precio de Nueva York." /> : formatNumberAR(r.usd, 2)}
                      <span className={SMALL}>
                        {r.usSymbol}
                        <span className="sm:hidden"> ×{formatNumberAR(r.ratio, 0)}</span>
                      </span>
                    </td>
                    <td className={`${TD} whitespace-nowrap pl-2 text-right font-semibold text-[var(--ink-primary)]`}>
                      {r.read ? cclText(r.read.implied) : <Missing why="Falta uno de los dos precios." />}
                    </td>
                    <td className={`${TD} whitespace-nowrap pl-2 text-right ${r.read?.isOff ? "text-[var(--signal-warn)]" : "text-[var(--ink-primary)]"}`}>
                      {r.read?.gapPct == null ? (
                        <Missing why={r.read ? "Falta el CCL de los bonos." : "Falta uno de los dos precios."} />
                      ) : (
                        formatPct(r.read.gapPct, 2, true)
                      )}
                      {r.read?.isOff && <span className={`${SMALL} !text-[var(--signal-warn)]`}>más de {MAX_FX_GAP_PCT}%</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </MacroCard>
      </div>

      <Notes
        items={[
          `Se marca el papel que se aparta más de ${MAX_FX_GAP_PCT}%: casi siempre es un precio viejo o poca liquidez, de acá o de allá.`,
          ...(rows.every((r) => r.isRatioSourced)
            ? []
            : ["Las acciones por ADR son las del catálogo. Falta cargar el documento de cada programa que las respalda."]),
        ]}
      />
    </>
  );
}
