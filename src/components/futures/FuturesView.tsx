"use client";

import { useMemo, useState } from "react";
import { ContractsTable } from "@/components/futures/ContractsTable";
import { FUTURES_SECTIONS, type FuturesSection } from "@/components/futures/futuresLocation";
import { count, pct, RATE_OPTIONS, rateName } from "@/components/futures/futuresParts";
import { PassesSection } from "@/components/futures/PassesSection";
import { PriceSection } from "@/components/futures/PriceSection";
import { SyntheticsSection, type SyntheticsInputs } from "@/components/futures/SyntheticsSection";
import { CardNote, EmptyChart, Figures, MacroCard, MAIN_COLOR, REFERENCE_COLOR, Segmented, type Figure } from "@/components/macro/parts";
import { HowItWorks, pctTick, plainTick, TrendBlock } from "@/components/macro/TrendBlock";
import { buildFuturesBoard, buildPreviousCurve, type FixedCurve, type RateMetric } from "@/engine/futures/board";
import { buildFuturesCurve } from "@/engine/futures/curve";
import { MIN_ANNUALIZED_DAYS } from "@/engine/futures/rateConversion";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import { futuresSpotOf } from "@/lib/matbaRofex";
import type { RemDefaults, RofexApiResponse } from "@/types/turbonos";

const SECTIONS = FUTURES_SECTIONS.map(({ id, label }) => ({ value: id, label }));
const signed = (value: number) => `${value > 0 ? "+" : ""}${count(value)}`;

export function FuturesView({
  section,
  onChangeSection,
  data,
  isLoading,
  fixedCurve,
  settlementISO,
  bondsDateISO,
  rem,
  marketInflation,
  synthetics,
}: {
  section: FuturesSection;
  onChangeSection: (section: FuturesSection) => void;
  data: RofexApiResponse;
  /** Todavía no llegó la primera respuesta: `data` es la curva de respaldo. */
  isLoading: boolean;
  fixedCurve: FixedCurve | null;
  settlementISO: string;
  /** Rueda de los precios de los bonos. */
  bondsDateISO: string;
  rem: RemDefaults;
  /** Inflación que descuentan los bonos. null si no hay con qué despejarla. */
  marketInflation: ReadonlyArray<{ month: string; inflationMonthlyPct: number }> | null;
  synthetics: SyntheticsInputs;
}) {
  const [metric, setMetric] = useState<RateMetric>("tnaPct");
  const { curve, previous, board } = useMemo(() => {
    const curve = buildFuturesCurve({ futures: data.futures, spot: futuresSpotOf(data).value, priceDateISO: data.futuresDate });
    const previous = buildPreviousCurve(data);
    return { curve, previous, board: curve && buildFuturesBoard({ curve, previous, session: data.session, fixedCurve, settlementISO }) };
  }, [data, fixedCurve, settlementISO]);

  if (isLoading) {
    return <div aria-busy="true" aria-label="Cargando los futuros" className="h-96 motion-safe:animate-pulse rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)]" />;
  }

  const date = formatDateAR(data.futuresDate);
  const issue = data.source === "matbarofex" ? null : `A3 no respondió. Es la curva guardada del ${date}: no son precios de hoy.`;
  if (!curve || !board || board.rows.length === 0) {
    return (
      <MacroCard id="futuros-contratos" title="Futuros de dólar" note="A3 Mercados y BCRA." issue={issue}>
        <EmptyChart text="No hay contratos vigentes con precio." />
      </MacroCard>
    );
  }

  const spot = futuresSpotOf(data);
  const note = `Ajuste del ${date}. A3 Mercados.`;
  const rate = rateName(metric);
  const today = data.session?.daily.at(-1);
  const openBefore = data.session?.daily.at(-2)?.openInterest;
  const before = data.session?.daily.slice(0, -1).flatMap((d) => d.volume ?? []) ?? [];
  const normal = before.length > 0 ? before.reduce((sum, v) => sum + v, 0) / before.length : null;
  const last = board.rows[board.rows.length - 1];
  const hasFixed = board.rows.some((r) => r.fixed !== null);
  const figures: Figure[] = [
    { label: "Dólar A3500", value: formatNumberAR(spot.value, 2), hint: `Del ${formatDateAR(spot.date)}` },
    { label: `${last.point.label}, el más largo`, value: formatNumberAR(last.point.midPrice, 2), hint: `${pct(last.point.directDevalPct, 1)} sobre el A3500` },
    ...(today?.volume != null
      ? [{ label: "Operado", value: count(today.volume), hint: normal ? `Promedio de ${before.length} ruedas: ${count(normal)}` : undefined, help: "Contratos de US$ 1.000, sumando todos los vencimientos." }]
      : []),
    ...(today?.openInterest != null
      ? [
          {
            label: "Contratos abiertos",
            value: count(today.openInterest),
            hint: openBefore != null ? `${signed(today.openInterest - openBefore)} en la rueda` : undefined,
            help: "Los que siguen sin cerrarse al final de la rueda. No dice quién los tiene. Baja cuando vence un contrato.",
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <Segmented label="Sección de Futuros" options={SECTIONS} value={section} onChange={onChangeSection} />
      {section === "pases" ? (
        <PassesSection curve={curve} previous={previous} note={note} issue={issue} metric={metric} onChangeMetric={setMetric} />
      ) : section === "sinteticos" ? (
        <SyntheticsSection
          data={data}
          settlementISO={settlementISO}
          bondsDateISO={bondsDateISO}
          issue={issue}
          metric={metric}
          onChangeMetric={setMetric}
          inputs={synthetics}
        />
      ) : (
        <>
          <MacroCard
            id="futuros-contratos"
            title="Futuros de dólar"
            note={`${note} Tasas contra el A3500 del ${formatDateAR(spot.date)}, del BCRA.`}
            issue={issue}
            className="@container"
            controls={<Segmented label="Tasa" options={RATE_OPTIONS} value={metric} onChange={setMetric} />}
          >
            <Figures items={figures} />
            <ContractsTable rows={board.rows} metric={metric} />
            {!data.session && <CardNote>Sin volumen, contratos abiertos ni rueda anterior: la curva guardada no los trae.</CardNote>}
            {!hasFixed && <CardNote>Sin tasa de Lecaps: faltan puntas de los bonos para armar la curva.</CardNote>}
            <HowItWorks>
              <p>
                La TNA es simple, sobre 365 días, y se cuenta desde la rueda del ajuste. No es la TNA de los bonos del resto de la app, que es 12 veces la
                TEM. A menos de {MIN_ANNUALIZED_DAYS} días del vencimiento no se anualiza.
              </p>
              <p>Lecaps es lo que rinde la curva de tasa fija hasta el mismo día, con la misma cuenta, desde la liquidación del {formatDateAR(settlementISO)}.</p>
              <p>&ldquo;Rueda&rdquo; y &ldquo;Cambio&rdquo; comparan con la rueda anterior{board.previousDate ? `, del ${formatDateAR(board.previousDate)}` : ""}. El × es lo operado sobre el promedio de las 20 ruedas previas.</p>
              <p>Un contrato que no operó igual tiene ajuste: lo fija A3. Sus cierres no traen puntas de compra ni de venta.</p>
            </HowItWorks>
          </MacroCard>
          <PriceSection curve={curve} spot={spot} rem={rem} marketInflation={marketInflation} note={note} issue={issue} />
          <div className="grid gap-4 xl:grid-cols-2">
            <MacroCard
              id="futuros-tasa"
              title="Tasa implícita por vencimiento"
              note={`En ${rate}. ${note}${hasFixed ? ` Lecaps con precios del ${formatDateAR(bondsDateISO)}.` : ""}`}
              issue={issue}
            >
              <TrendBlock
                rows={board.rows
                  .filter((r) => r.rates)
                  .map((r) => ({ date: r.point.maturityDate, values: { hoy: r.rates![metric], antes: r.previousRates?.[metric] ?? null, fija: r.fixed?.[metric] ?? null } }))}
                series={[
                  { key: "hoy", label: `Futuros, ${formatDayMonth(data.futuresDate)}`, color: MAIN_COLOR },
                  ...(previous ? [{ key: "antes", label: `Futuros, ${formatDayMonth(previous.priceDateISO)}`, color: "var(--ink-secondary)", mark: "dashed" as const }] : []),
                  ...(hasFixed ? [{ key: "fija", label: "Lecaps", color: REFERENCE_COLOR }] : []),
                ]}
                frequency="M"
                upcoming
                caption={`Tasa implícita de los futuros por vencimiento, en ${rate}`}
                summary={`Tasa implícita de los futuros en ${rate}, por vencimiento, al ${date}.`}
                format={pct}
                tick={pctTick}
                pad={metric === "temPct" ? 0.1 : 1}
              />
            </MacroCard>
            <MacroCard id="futuros-abiertos" title="Contratos abiertos por vencimiento" note={`En contratos de US$ 1.000. ${note}`} issue={issue}>
              {data.session ? (
                <TrendBlock
                  rows={board.rows.map((r) => ({ date: r.point.maturityDate, values: { abiertos: r.activity?.openInterest ?? null, volumen: r.activity?.volume ?? null } }))}
                  series={[
                    { key: "abiertos", label: "Abiertos", color: REFERENCE_COLOR, mark: "bar" },
                    { key: "volumen", label: "Operados en la rueda", color: MAIN_COLOR, mark: "bar" },
                  ]}
                  frequency="M"
                  upcoming
                  caption="Contratos abiertos y operados por vencimiento"
                  summary={`Contratos abiertos y operados por vencimiento, al ${date}.`}
                  format={count}
                  tick={plainTick}
                />
              ) : (
                <EmptyChart text="Sin dato: la curva guardada no trae contratos abiertos." />
              )}
            </MacroCard>
          </div>
          {data.session && data.session.daily.length > 1 && (
            <MacroCard id="futuros-operado" title="Operado por rueda" note={`Todos los vencimientos, en contratos de US$ 1.000. A3 Mercados, hasta el ${date}.`}>
              <TrendBlock
                rows={data.session.daily.map((d) => ({ date: d.date, values: { volumen: d.volume, abiertos: d.openInterest } }))}
                series={[
                  { key: "volumen", label: "Operados", color: MAIN_COLOR, mark: "bar" },
                  { key: "abiertos", label: "Abiertos" },
                ]}
                frequency="D"
                caption="Contratos operados y abiertos por rueda"
                summary={`Contratos operados por rueda, hasta el ${date}.`}
                format={count}
                tick={plainTick}
                dateTick={formatDayMonth}
                height="min-h-48"
              />
            </MacroCard>
          )}
        </>
      )}
    </div>
  );
}
