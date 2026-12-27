"use client";

import { useState, type CSSProperties } from "react";
import {
  DataTable,
  EmptyChart,
  Figures,
  Insight,
  MacroCard,
  RichText,
  Segmented,
  SignedNumber,
  TableToggle,
  type DataColumn,
} from "@/components/macro/parts";
import { getMacroSeriesDef } from "@/data/macro/catalog";
import { PACE_SESSIONS } from "@/engine/macro/liquidity";
import { changeOverSessions } from "@/engine/macro/points";
import {
  BRIDGE_PARTS,
  BRIDGE_TOLERANCE_USD_M,
  buildPeriodBridge,
  describeBridge,
  listMonthlyBridges,
  type BridgePeriod,
  type MacroSeriesPoints,
  type MonthlyBridge,
  type ReservesBridge,
} from "@/engine/macro/reservesBridge";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroChange, formatMacroValue, formatMonthName } from "@/lib/macro/formatMacro";
import type { MacroPoint } from "@/types/macro";
import { HowItWorks } from "@/components/macro/TrendBlock";

const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

const TABLE_COLUMNS: ReadonlyArray<DataColumn<MonthlyBridge>> = [
  { key: "mes", header: "Mes", align: "left", className: "whitespace-nowrap", cell: ({ month }) => formatMonthLabel(month) },
  { key: "compras", header: "Compras", cell: ({ bridge }) => <SignedNumber value={bridge.parts.compras} /> },
  ...BRIDGE_PARTS.filter((p) => p.key !== "compras").map(({ key, shortLabel }) => ({
    key,
    header: shortLabel,
    // En el celular no entran las cuatro: van sumadas en "Resto".
    className: "hidden @2xl:table-cell",
    cell: ({ bridge }: MonthlyBridge) => <SignedNumber value={bridge.parts[key]} />,
  })),
  {
    key: "resto",
    header: "Resto",
    className: "@2xl:hidden",
    cell: ({ bridge: { parts } }) => <SignedNumber value={Object.values(parts).reduce((a, b) => a + b, 0) - parts.compras} />,
  },
  { key: "reservas", header: "Reservas", cell: ({ bridge }) => <SignedNumber value={bridge.change} /> },
  {
    key: "diferencia",
    header: "Sin explicar",
    cell: ({ bridge }) => (
      <span className={bridge.closes ? "text-[var(--ink-secondary)]" : "text-[var(--signal-warn)]"}>
        {formatNumberAR(bridge.unexplained, 1)}
      </span>
    ),
  },
];

export function ReservesBridgeCard({
  series,
  issue,
  className,
}: {
  series: MacroSeriesPoints;
  issue: string | null;
  className?: string;
}) {
  const months = listMonthlyBridges(series);
  const current = months[0];
  // En enero el año tiene pocas ruedas: ahí dice más el último año corrido.
  const [picked, setPicked] = useState<BridgePeriod | null>(null);
  const period = picked ?? (current?.month.endsWith("-01") ? "12 meses" : "año");
  const [showTable, setShowTable] = useState(false);
  const bridge = buildPeriodBridge(series, period);

  if (!current || !bridge) {
    return (
      <MacroCard id="macro-puente" title="De lo que compró el BCRA a lo que subieron las reservas" note="BCRA, series 1 y 78 a 82." issue={issue} className={className}>
        <EmptyChart text="Faltan datos del BCRA para armar el puente." />
      </MacroCard>
    );
  }

  const until = bridge.closing[0];
  const latest = series.reservas[series.reservas.length - 1];
  const recent = changeOverSessions(series.reservas, PACE_SESSIONS);
  const allClose = months.every((m) => m.bridge.closes);
  return (
    <MacroCard
      id="macro-puente"
      title="De lo que compró el BCRA a lo que subieron las reservas"
      note={
        showTable
          ? "Millones de dólares por mes. BCRA, series 1 y 78 a 82."
          : `${formatDateAR(bridge.opening[0])} al ${formatDateAR(until)}, en millones de dólares. BCRA, series 1 y 78 a 82.`
      }
      issue={issue}
      className={className}
      controls={
        showTable ? undefined : (
          <Segmented
            label="Período del puente"
            value={period}
            onChange={setPicked}
            options={[
              { value: "mes", label: upperFirst(formatMonthName(until)) },
              { value: "año", label: until.slice(0, 4) },
              { value: "12 meses", label: "12 meses" },
            ]}
          />
        )
      }
    >
      <Figures
        items={[
          { label: "Reservas brutas", value: formatMacroValue(latest[1], "USD_M"), hint: `Al ${formatDayMonth(latest[0])}` },
          ...(recent
            ? [{ label: `En ${PACE_SESSIONS} ruedas`, value: `${formatMacroChange(recent.from[1], recent.to[1], "USD_M")}`, hint: "Millones de dólares" }]
            : []),
        ]}
      />
      {showTable ? (
        <>
          <DataTable caption="Puente de reservas mes a mes, en millones de dólares" columns={TABLE_COLUMNS} rows={months} rowKey={(m) => m.month} />
          <HowItWorks>
            «Sin explicar» es el cambio de las reservas menos la suma de las partes. El BCRA publica el saldo sin decimales y las
            partes con ellos, así que cerca de cero es correcto.{" "}
            {allClose
              ? `Todos los meses cierran con menos de US$ ${BRIDGE_TOLERANCE_USD_M} M.`
              : `En amarillo, los meses que no cierran con menos de US$ ${BRIDGE_TOLERANCE_USD_M} M.`}
          </HowItWorks>
        </>
      ) : (
        <BridgeChart bridge={bridge} />
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} tableLabel="Ver mes a mes" />
      {!showTable && (
        <div className="mt-2 space-y-2">
          <Insight>
            <RichText text={describeBridge(bridge)} />
          </Insight>
          {period !== "mes" && (
            <Insight>
              En {formatMonthName(current.month)}, hasta el {Number(current.bridge.closing[0].slice(8))}:{" "}
              <RichText text={lowerFirst(describeBridge(current.bridge))} />
            </Insight>
          )}
        </div>
      )}
    </MacroCard>
  );
}

interface Step {
  key: string;
  label: string;
  /** Extremos de la barra. En los saldos son iguales: se dibuja una línea. */
  from: number;
  to: number;
  text: string;
  detail: string;
}

function buildSteps(bridge: ReservesBridge): Step[] {
  let running = bridge.opening[1];
  const balance = (key: string, [date, value]: MacroPoint): Step => ({
    key,
    label: `${formatDayMonth(date)}/${date.slice(2, 4)}`,
    from: value,
    to: value,
    text: formatNumberAR(value, 0),
    detail: `Reservas brutas al ${formatDateAR(date)}.`,
  });
  const parts = BRIDGE_PARTS.map(({ key, label, seriesId }): Step => {
    const amount = bridge.parts[key];
    const from = running;
    running += amount;
    const digits = formatNumberAR(Math.abs(amount), 0);
    return {
      key,
      label,
      from,
      to: running,
      text: digits === "0" ? digits : `${amount > 0 ? "+" : "-"}${digits}`,
      detail: `${getMacroSeriesDef(seriesId)!.definition} Con esto, las reservas quedan en ${formatMacroValue(running, "USD_M")}.`,
    };
  });
  return [balance("inicio", bridge.opening), ...parts, balance("cierre", bridge.closing)];
}

/**
 * Cascada: columnas donde hay lugar y barras acostadas en el celular. Es el mismo dibujo girado
 * con CSS, con cada barra ubicada en porcentaje de la escala.
 */
function BridgeChart({ bridge }: { bridge: ReservesBridge }) {
  const steps = buildSteps(bridge);
  const lo = Math.min(...steps.flatMap((s) => [s.from, s.to]));
  const hi = Math.max(...steps.flatMap((s) => [s.from, s.to]));
  const pct = (v: number) => ((v - lo) / (hi - lo || 1)) * 100;
  const summary = steps.map((s) => `${s.label}: ${s.text}`).join(". ");

  return (
    <ol
      aria-label={`Puente de reservas en millones de dólares. ${summary}`}
      className="grid gap-y-1 @2xl:h-72 @2xl:grid-flow-col @2xl:auto-cols-fr @2xl:gap-x-1 @2xl:gap-y-0"
    >
      {steps.map((step, i) => {
        const isBalance = step.key === "inicio" || step.key === "cierre";
        const rises = step.to >= step.from;
        const next = steps[i + 1];
        const vars = {
          "--lo": `${pct(Math.min(step.from, step.to))}%`,
          "--hi": `${pct(Math.max(step.from, step.to))}%`,
          "--end": `${pct(step.to)}%`,
        } as CSSProperties;
        return (
          <li
            key={step.key}
            className="grid grid-cols-[7.5rem_1fr] items-center gap-x-2 @2xl:grid-cols-1 @2xl:grid-rows-[1fr_auto] @2xl:gap-y-2"
            style={vars}
          >
            <span className="text-[0.8125rem] leading-tight text-[var(--ink-secondary)] @2xl:row-start-2 @2xl:min-h-[2.6em] @2xl:text-center">
              {step.label}
            </span>
            {/* Los márgenes dejan lugar a los números de las puntas. */}
            <span className="relative mr-14 block h-8 @2xl:my-6 @2xl:mr-0 @2xl:h-auto @2xl:self-stretch">
              {next && (
                <span
                  aria-hidden
                  className="absolute bottom-[-6px] left-[var(--end)] top-1/2 border-l border-[var(--border-strong)] @2xl:bottom-[var(--end)] @2xl:left-1/2 @2xl:right-[-55%] @2xl:top-auto @2xl:border-l-0 @2xl:border-t"
                />
              )}
              <span
                tabIndex={0}
                role="img"
                aria-label={`${step.label}: ${step.text}. ${step.detail}`}
                className={`peer absolute rounded-[3px] outline-offset-2 ${
                  isBalance
                    ? "inset-y-1 left-[calc(var(--lo)-1px)] w-[3px] bg-[var(--ink-primary)] @2xl:inset-x-[12%] @2xl:inset-y-auto @2xl:bottom-[calc(var(--lo)-1px)] @2xl:h-[3px] @2xl:w-auto"
                    : `inset-y-1 left-[var(--lo)] right-[calc(100%-var(--hi))] min-w-[2px] @2xl:inset-x-[12%] @2xl:bottom-[var(--lo)] @2xl:top-[calc(100%-var(--hi))] @2xl:min-h-[2px] ${
                        rises ? "bg-[var(--signal-pos)]" : "bg-[var(--signal-neg)]"
                      }`
                }`}
              >
                {/* Zona sensible más grande que la barra. */}
                <span aria-hidden className="absolute -inset-2" />
                <span
                  aria-hidden
                  className={`absolute left-[calc(100%+6px)] top-1/2 -translate-y-1/2 whitespace-nowrap text-[0.8125rem] font-medium tabular-nums text-[var(--ink-primary)] @2xl:left-1/2 @2xl:-translate-x-1/2 @2xl:translate-y-0 ${
                    rises ? "@2xl:bottom-[calc(100%+4px)] @2xl:top-auto" : "@2xl:top-[calc(100%+4px)]"
                  }`}
                >
                  {step.text}
                </span>
              </span>
              {/* En el celular ocupa el ancho de la tarjeta, debajo de la barra; con lugar, va al costado. */}
              <span
                aria-hidden
                className={`pointer-events-none absolute -left-32 -right-14 top-full z-20 hidden rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-2 text-[0.8125rem] leading-snug text-[var(--ink-secondary)] shadow-[var(--shadow-popover)] peer-hover:block peer-focus:block @2xl:top-[calc(100%-var(--hi))] @2xl:w-60 ${
                  i < 4 ? "@2xl:left-full @2xl:right-auto" : "@2xl:left-auto @2xl:right-full"
                }`}
              >
                <span className="block font-medium text-[var(--ink-primary)]">
                  {step.label}: {step.text}
                </span>
                {step.detail}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
