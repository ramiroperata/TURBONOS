"use client";

import { useMemo, useState, type ReactNode } from "react";
import { CurveEditor } from "@/components/futures/CurveEditor";
import { DASH, pct, RATE_OPTIONS, rateName, rateText } from "@/components/futures/futuresParts";
import { SyntheticsTradeDrawer } from "@/components/futures/SyntheticsTradeDrawer";
import { CardNote, DataTable, EmptyChart, HowItWorks, MacroCard, MAIN_COLOR, REFERENCE_COLOR, Segmented } from "@/components/macro/parts";
import { pctTick, TrendBlock } from "@/components/macro/TrendBlock";
import { NumericInput } from "@/components/NumericInput";
import type { RateMetric } from "@/engine/futures/board";
import { buildFuturesCurve, hasFutureBook } from "@/engine/futures/curve";
import { MIN_ANNUALIZED_DAYS } from "@/engine/futures/rateConversion";
import { buildSyntheticBoard, MAX_DIRECT_GAP_DAYS, type SyntheticBoardRow } from "@/engine/futures/syntheticBoard";
import { applyRofexOverrides } from "@/engine/syntheticsEngine";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import { futuresSpotOf } from "@/lib/matbaRofex";
import type { BondCatalogItem, FutureMatchMode, MarketQuote, RofexApiResponse, SyntheticsMode, SyntheticsPriceBasis, SyntheticsRofexOverrides } from "@/types/turbonos";

/** Lo que la vista Futuros recibe solo para esta sección. */
export interface SyntheticsInputs {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  overrides: SyntheticsRofexOverrides;
  /** Costo de una punta, del perfil de costos de la app. */
  commissionBps: number;
  priceBasis: SyntheticsPriceBasis;
  /** Caución de referencia (TNA %): lo que se deja de ganar por la garantía en efectivo. */
  caucionTnaPct: number | null;
  onUpdateOverrides: (next: SyntheticsRofexOverrides) => void;
  onResetOverrides: () => void;
  onOpenBond: (ticker: string) => void;
}

/**
 * Garantía por contrato sobre su valor: $150.000 el primer mes, contra $1.665.000 de ENE27 al 23/12/2026.
 * Argentina Clearing, Com. 523 del 30/4/2026. Hay comunicaciones posteriores: se edita en la pantalla.
 */
const DEFAULT_MARGIN_PCT = 9;

const MODES: ReadonlyArray<{ value: SyntheticsMode; label: string }> = [
  { value: "SYNTHETIC_FIXED", label: "Tasa fija" },
  { value: "SYNTHETIC_DL", label: "Dólar linked" },
];
const MATCHES: ReadonlyArray<{ value: FutureMatchMode; label: string }> = [
  { value: "interpolated", label: "A la fecha" },
  { value: "nearest", label: "Un contrato" },
];
const BASES: ReadonlyArray<{ value: SyntheticsPriceBasis; label: string }> = [
  { value: "executable", label: "Puntas" },
  { value: "mid", label: "Medio" },
];
type MarginIn = "cash" | "bonds";
const MARGIN_IN: ReadonlyArray<{ value: MarginIn; label: string }> = [
  { value: "cash", label: "Efectivo" },
  { value: "bonds", label: "Títulos" },
];

const TEXT = {
  SYNTHETIC_FIXED: {
    title: "Tasa fija con dólar linked y futuro",
    legs: "Comprar el dólar linked y vender el futuro.",
    direct: "Lecaps",
    unit: "por dólar",
  },
  SYNTHETIC_DL: {
    title: "Dólar linked con letra y futuro",
    legs: "Comprar la letra y comprar el futuro.",
    direct: "Linked directo",
    unit: "cada 100 nominales",
  },
} as const;
const FIELD = { ask: "venta", bid: "compra", mid: "medio", last: "último", settlement: "ajuste" } as const;

/** Diferencia en puntos básicos, sin color: que rinda más no la hace mejor. */
const gapText = ({ net, direct }: SyntheticBoardRow, metric: RateMetric) => {
  if (!net || !direct) return DASH;
  const gap = Math.round((net[metric] - direct[metric]) * 100);
  return `${gap > 0 ? "+" : ""}${formatNumberAR(gap, 0)} pb`;
};

function Control({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-[var(--ink-secondary)]">{label}</span>
      {children}
    </div>
  );
}

function CostInput({ id, label, suffix, value, max, onChange }: { id: string; label: string; suffix: string; value: number; max: number; onChange: (value: number) => void }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-[var(--ink-secondary)]">
        {label}
      </label>
      <div className="w-24">
        <NumericInput id={id} value={value} min={0} max={max} decimals={2} comma suffix={suffix} onChange={(next) => next !== undefined && onChange(next)} className="min-h-9 px-2" />
      </div>
    </div>
  );
}

export function SyntheticsSection({
  data,
  settlementISO,
  bondsDateISO,
  issue,
  metric,
  onChangeMetric,
  inputs,
}: {
  data: RofexApiResponse;
  settlementISO: string;
  bondsDateISO: string;
  issue: string | null;
  metric: RateMetric;
  onChangeMetric: (metric: RateMetric) => void;
  inputs: SyntheticsInputs;
}) {
  const { catalog, quotes, overrides } = inputs;
  const [mode, setMode] = useState<SyntheticsMode>("SYNTHETIC_FIXED");
  const [matchMode, setMatchMode] = useState<FutureMatchMode>("interpolated");
  const [chosenBasis, setChosenBasis] = useState<SyntheticsPriceBasis | null>(null);
  const [chosenCommission, setChosenCommission] = useState<number | null>(null);
  const [marginPct, setMarginPct] = useState(DEFAULT_MARGIN_PCT);
  const [marginIn, setMarginIn] = useState<MarginIn>("cash");
  const [chosenRate, setChosenRate] = useState<number | null>(null);
  const [openTicker, setOpenTicker] = useState<string | null>(null);

  const priceBasis = chosenBasis ?? inputs.priceBasis;
  const commissionBps = chosenCommission ?? inputs.commissionBps;
  const cashRate = chosenRate ?? inputs.caucionTnaPct ?? 0;
  const collateralTnaPct = marginIn === "cash" ? cashRate : 0;

  const { applied, spot, curve } = useMemo(() => {
    const applied = applyRofexOverrides(data.futures, data.spotA3500.value, overrides);
    const session = futuresSpotOf(data);
    const spot = { value: applied.isSpotOverridden ? applied.spotA3500 : session.value, date: session.date, isOverridden: applied.isSpotOverridden };
    return { applied, spot, curve: buildFuturesCurve({ futures: applied.futures, spot: spot.value, priceDateISO: data.futuresDate }) };
  }, [data, overrides]);
  const board = useMemo(
    () =>
      buildSyntheticBoard({
        mode,
        catalog,
        quotes,
        curve,
        spotA3500: applied.spotA3500,
        settlementDateISO: settlementISO,
        matchMode,
        priceBasis,
        commissionBps,
        marginPct,
        collateralTnaPct,
      }),
    [mode, catalog, quotes, curve, applied, settlementISO, matchMode, priceBasis, commissionBps, marginPct, collateralTnaPct]
  );

  const text = TEXT[mode];
  const rate = rateName(metric);
  const hasBook = hasFutureBook(applied.futures);
  const open = board.rows.find((r) => r.row.bondTicker === openTicker) ?? null;
  const drawn = board.rows.filter((r) => r.net);
  const isFixed = mode === "SYNTHETIC_FIXED";
  const note = `${text.legs} Futuros: ajuste del ${formatDateAR(data.futuresDate)}, A3 Mercados. Bonos: precios del ${formatDateAR(bondsDateISO)}.`;

  return (
    <div className="space-y-4">
      <MacroCard
        id="futuros-sinteticos"
        title={text.title}
        note={note}
        issue={issue}
        controls={
          <div className="flex flex-wrap gap-2">
            <Segmented label="Qué se arma" options={MODES} value={mode} onChange={setMode} />
            <Segmented label="Tasa" options={RATE_OPTIONS} value={metric} onChange={onChangeMetric} />
          </div>
        }
      >
        <div className="mb-4 flex flex-wrap items-end gap-x-4 gap-y-3">
          <Control label={hasBook ? "Precios" : "Precio del bono"}>
            <Segmented label="Precios" options={BASES} value={priceBasis} onChange={setChosenBasis} />
          </Control>
          <Control label="Futuro">
            <Segmented label="Con qué futuro se cubre" options={MATCHES} value={matchMode} onChange={setMatchMode} />
          </Control>
          <CostInput id="synth-commission-bps" label="Comisión" suffix="%" value={commissionBps / 100} max={3} onChange={(v) => setChosenCommission(v * 100)} />
          <CostInput id="synth-margin-pct" label="Garantía" suffix="%" value={marginPct} max={100} onChange={setMarginPct} />
          <Control label="Garantía en">
            <Segmented label="Con qué se integra la garantía" options={MARGIN_IN} value={marginIn} onChange={setMarginIn} />
          </Control>
          {marginIn === "cash" && <CostInput id="synth-collateral-tna" label="Rinde, TNA" suffix="%" value={cashRate} max={300} onChange={setChosenRate} />}
        </div>

        {board.rows.length === 0 ? (
          <EmptyChart text={board.isExecutable ? "Ningún bono tiene las dos puntas que hacen falta." : "No hay bonos con precio que venzan antes del último futuro."} />
        ) : (
          <DataTable<SyntheticBoardRow>
            caption={`${text.title}: ${rate} neta contra comprar directo`}
            rows={board.rows}
            rowKey={(r) => r.row.bondTicker}
            columns={[
              {
                key: "bono",
                header: "Bono",
                align: "left",
                cell: ({ row }) => (
                  <button
                    type="button"
                    id={`synth-row-${row.bondTicker}`}
                    aria-haspopup="dialog"
                    onClick={() => setOpenTicker(row.bondTicker)}
                    className="min-h-8 cursor-pointer font-mono font-semibold underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-current"
                  >
                    {row.bondTicker}
                  </button>
                ),
              },
              {
                key: "vence",
                header: "Vence",
                className: "hidden md:table-cell whitespace-nowrap",
                cell: ({ row }) => <Two main={formatDateAR(row.maturityDate)} sub={`${row.days} días`} />,
              },
              {
                key: "futuro",
                header: "Futuro",
                className: "hidden md:table-cell whitespace-nowrap",
                cell: ({ row }) => (
                  <Two
                    main={formatNumberAR(row.futurePrice, 2)}
                    sub={row.isInterpolated ? row.futureLabel.replace("Interp. ", "") : `${row.futureSymbol.replace("DLR/", "")}${row.mismatchDays ? `, ${row.mismatchDays > 0 ? "+" : ""}${row.mismatchDays} días` : ""}`}
                  />
                ),
              },
              {
                key: "precio",
                header: "Precio",
                className: "hidden md:table-cell whitespace-nowrap",
                cell: ({ row }) => <Two main={formatNumberAR(row.bondPriceUnit, 2)} sub={FIELD[row.bondPriceField]} />,
              },
              {
                key: "neta",
                header: "Sintético",
                cell: (r) => <Two main={<strong className="font-semibold">{rateText(r.net, metric)}</strong>} sub={r.gross && <span className="hidden whitespace-nowrap sm:inline">bruta {rateText(r.gross, metric)}</span>} />,
              },
              {
                key: "directo",
                header: text.direct,
                cell: (r) => <Two main={rateText(r.direct, metric)} sub={r.direct && `${r.row.benchmarkLabel}${r.directDaysOff ? `, ${r.directDaysOff > 0 ? "+" : ""}${r.directDaysOff} días` : ""}`} />,
              },
              { key: "diferencia", header: "Diferencia", className: "whitespace-nowrap", cell: (r) => gapText(r, metric) },
            ]}
          />
        )}

        {!hasBook && <CardNote>Los futuros no tienen puntas y entran al ajuste: estas tasas son de referencia, no operables.</CardNote>}
        {hasBook && !board.isExecutable && <CardNote>Con precios medios: son de referencia, no operables.</CardNote>}
        {board.withoutAsk.length > 0 && <CardNote>Afuera por no tener punta de venta: {board.withoutAsk.join(", ")}.</CardNote>}
        {isFixed && <CardNote>El dólar linked se fija tres días hábiles antes del pago. Está leído en las resoluciones de D10Y7 y TZVD8; en los demás, sin verificar.</CardNote>}
        <HowItWorks>
          {isFixed ? (
            <p>El dólar linked paga en pesos según el A3500. Al vender el futuro, ese dólar queda fijo y el resultado es una tasa en pesos, que se compara con la curva de Lecaps al mismo plazo.</p>
          ) : (
            <p>La letra paga pesos fijos. Al comprar el futuro, esos pesos quedan atados al A3500 y el resultado es una tasa en dólares, que se compara con el dólar linked más cercano.</p>
          )}
          <p>
            &ldquo;A la fecha&rdquo; lleva el futuro al día exacto, entre los dos contratos que lo rodean. &ldquo;Un contrato&rdquo; usa el más cercano, que es lo que se puede operar: los días
            que no coinciden quedan sin cubrir.
          </p>
          <p>
            La tasa es neta de comisiones y de lo que deja de rendir la garantía en efectivo. El 9% sale de la Comunicación 523 de Argentina Clearing, del 30/4/2026, para el primer mes:
            confirmalo con tu bróker. Con títulos no hay costo de efectivo, pero el bono se toma con un aforo. No incluye las diferencias diarias del futuro, que se pagan y cobran en efectivo.
          </p>
          <p>
            Son tasas como las de A3: {rate === "TNA" ? "TNA simple" : rate} sobre {metric === "temPct" ? "30,4" : "365"} días, desde la liquidación del {formatDateAR(settlementISO)}. A menos de{" "}
            {MIN_ANNUALIZED_DAYS} días no se anualiza, y sin un bono directo a {MAX_DIRECT_GAP_DAYS} días o menos no se compara.
          </p>
        </HowItWorks>
      </MacroCard>

      {drawn.length > 1 && (
        <MacroCard id="futuros-dos-tasas" title={isFixed ? "Sintético contra Lecaps" : "Sintético contra dólar linked"} note={`En ${rate}, neta, por vencimiento del bono. ${note}`} issue={issue}>
          <TrendBlock
            rows={drawn.map((r) => ({ date: r.row.maturityDate, values: { sintetico: r.net![metric], directo: r.direct?.[metric] ?? null } }))}
            series={[
              { key: "sintetico", label: "Sintético", color: MAIN_COLOR, mark: "dot" },
              { key: "directo", label: text.direct, color: REFERENCE_COLOR },
            ]}
            frequency="D"
            upcoming
            dateTick={formatDayMonth}
            caption={`Sintético y ${text.direct} por vencimiento, en ${rate}`}
            summary={`${rate} del sintético y de comprar directo, por vencimiento.`}
            format={pct}
            tick={pctTick}
          />
        </MacroCard>
      )}

      {curve && (
        <CurveEditor
          data={data}
          curve={curve}
          spot={spot}
          overrides={overrides}
          hasOverrides={applied.hasAnyOverride}
          onUpdate={inputs.onUpdateOverrides}
          onReset={inputs.onResetOverrides}
        />
      )}

      <SyntheticsTradeDrawer
        item={open}
        metric={metric}
        unitLabel={text.unit}
        directLabel={text.direct}
        commissionBps={commissionBps}
        marginPct={marginPct}
        onChangeMarginPct={setMarginPct}
        collateralTnaPct={collateralTnaPct}
        isMarginInBonds={marginIn === "bonds"}
        onClose={() => setOpenTicker(null)}
        onOpenBondDetail={inputs.onOpenBond}
      />
    </div>
  );
}

function Two({ main, sub }: { main: ReactNode; sub: ReactNode }) {
  return (
    <>
      <span className="block">{main}</span>
      {sub && <span className="block text-xs text-[var(--ink-secondary)]">{sub}</span>}
    </>
  );
}
