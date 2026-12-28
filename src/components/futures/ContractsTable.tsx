"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { DASH, count, pct, RateChange, rateName, rateText } from "@/components/futures/futuresParts";
import { DataTable, SignedNumber } from "@/components/macro/parts";
import type { ContractRow, RateMetric } from "@/engine/futures/board";
import { NORMAL_SESSIONS } from "@/engine/futures/session";
import { formatDateAR, formatNumberAR } from "@/lib/format";

/** En el celular entran cuatro columnas: el resto se abre tocando el contrato. */
const WIDE = "hidden lg:table-cell";

const changeText = ({ changePct }: ContractRow) => (changePct === null ? DASH : <SignedNumber value={changePct} decimals={2} suffix="%" />);

function volumeText({ activity, volumeRatio }: ContractRow) {
  if (activity?.volume == null) return DASH;
  if (activity.volume === 0) return "no operó";
  return (
    <>
      {count(activity.volume)}
      {volumeRatio !== null && (
        <span className="ml-1.5 text-[var(--ink-secondary)]">
          {formatNumberAR(volumeRatio, 1)}×{activity.normalSessions < NORMAL_SESSIONS && ` (${activity.normalSessions} r.)`}
        </span>
      )}
    </>
  );
}

const openText = ({ activity }: ContractRow) => (activity?.openInterest == null ? DASH : count(activity.openInterest));
const openChange = ({ activity }: ContractRow) => (activity?.openInterestChange == null ? DASH : <SignedNumber value={activity.openInterestChange} />);

export function ContractsTable({ rows, metric }: { rows: readonly ContractRow[]; metric: RateMetric }) {
  const [openSymbol, setOpenSymbol] = useState<string | null>(null);
  const rate = rateName(metric);
  const details = (r: ContractRow) => [
    { label: "Vencimiento", value: `${formatDateAR(r.point.maturityDate)}, ${r.point.days} días` },
    { label: `Cambio de la ${rate}`, value: <RateChange now={r.rates} before={r.previousRates} metric={metric} /> },
    { label: "Sobre el A3500", value: pct(r.point.directDevalPct) },
    { label: `Lecaps, ${rate}`, value: rateText(r.fixed, metric) },
    { label: "Volumen", value: volumeText(r) },
    { label: "Abiertos", value: openText(r) },
    { label: "Cambio de abiertos", value: openChange(r) },
  ];
  return (
    <DataTable
      caption={`Futuros de dólar por contrato: ajuste, tasa implícita en ${rate}, volumen y contratos abiertos`}
      rows={rows}
      rowKey={(r) => r.point.symbol}
      detail={(r) =>
        r.point.symbol === openSymbol && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 lg:hidden">
            {details(r).map(({ label, value }) => (
              <div key={label} className="contents">
                <dt>{label}</dt>
                <dd className="text-right font-mono tabular-nums text-[var(--ink-primary)]">{value}</dd>
              </div>
            ))}
          </dl>
        )
      }
      columns={[
        {
          key: "contrato",
          header: "Contrato",
          align: "left",
          className: "whitespace-nowrap",
          cell: ({ point: { symbol, label } }) => (
            <>
              <span className="hidden lg:inline">{label}</span>
              <button
                type="button"
                aria-expanded={symbol === openSymbol}
                onClick={() => setOpenSymbol(symbol === openSymbol ? null : symbol)}
                className="-my-1.5 inline-flex min-h-8 cursor-pointer items-center gap-1 lg:hidden"
              >
                {label}
                <ChevronDown aria-hidden className={`h-3.5 w-3.5 text-[var(--ink-secondary)] transition-transform ${symbol === openSymbol ? "rotate-180" : ""}`} />
              </button>
            </>
          ),
        },
        { key: "vence", header: "Vence", className: `${WIDE} whitespace-nowrap`, cell: (r) => formatDateAR(r.point.maturityDate) },
        { key: "dias", header: "Días", className: WIDE, cell: (r) => r.point.days },
        { key: "ajuste", header: "Ajuste", cell: (r) => formatNumberAR(r.point.midPrice, 2) },
        { key: "cambio", header: "Rueda", cell: changeText },
        { key: "directa", header: "Sobre A3500", className: WIDE, cell: (r) => pct(r.point.directDevalPct) },
        { key: "tasa", header: rate, cell: (r) => <strong className="font-semibold">{rateText(r.rates, metric)}</strong> },
        { key: "cambioTasa", header: "Cambio", className: `${WIDE} whitespace-nowrap`, cell: (r) => <RateChange now={r.rates} before={r.previousRates} metric={metric} /> },
        { key: "fija", header: "Lecaps", className: WIDE, cell: (r) => rateText(r.fixed, metric) },
        { key: "volumen", header: "Volumen", className: `${WIDE} whitespace-nowrap`, cell: volumeText },
        { key: "abiertos", header: "Abiertos", className: WIDE, cell: openText },
        { key: "cambioAbiertos", header: "Cambio", className: WIDE, cell: openChange },
      ]}
    />
  );
}
