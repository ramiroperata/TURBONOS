"use client";

import { useState } from "react";
import { HowItWorks } from "@/components/macro/TrendBlock";
import type { BondAttribution, BondEffects, UnopenedReason } from "@/engine/portfolio/bondAttribution";
import { formatNumberAR } from "@/lib/format";
import { Card, DataTable, EmptyChart, Segmented, SignedNumber, type DataColumn } from "./ui";
import { CardNote } from "@/components/macro/parts";

type Unit = "money" | "share";

interface Row extends BondEffects {
  key: string;
  label: string;
  detail: string;
  pnl: number;
  isTotal: boolean;
}

const UNOPENED_TEXT: Record<UnopenedReason, string> = {
  variable: "paga una tasa variable y sin saber sus pagos no hay TIR",
  noHistory: "sin historia de precios",
  noYield: "sin una TIR medible en el período",
};

function describeUnopened(rows: BondAttribution["unopened"]): string {
  const groups = new Map<UnopenedReason, string[]>();
  for (const { symbol, reason } of rows) groups.set(reason, [...(groups.get(reason) ?? []), symbol]);
  return [...groups].map(([reason, symbols]) => `${[...new Set(symbols)].join(", ")} (${UNOPENED_TEXT[reason]})`).join("; ");
}

/** De dónde salió el resultado de los bonos: devengamiento, ajuste, TIR, moneda y lo que no se explica. */
export function BondAttributionCard({
  read,
  money,
  currencyLabel,
  isReal,
  isSinceBuy,
}: {
  read: BondAttribution;
  money: (v: number | null, showSign?: boolean) => string;
  currencyLabel: string;
  isReal: boolean;
  isSinceBuy: boolean;
}) {
  const [unit, setUnit] = useState<Unit>("money");
  const { rows, total, unopened } = read;
  const shown: Row[] = [
    ...rows.map((r) => ({ ...r, label: r.symbol, detail: `${r.familyLabel}${r.isOpen ? "" : ", cerrada"}`, isTotal: false })),
    ...(rows.length > 1 ? [{ ...total, key: "total", label: "Total", detail: "", isTotal: true }] : []),
  ];
  const partial = rows.filter((r) => r.openedSessions < r.sessions);

  const cell = (r: Row, value: number | null) => {
    if (value === null) return "—";
    // Contra un resultado casi nulo, el porcentaje no dice nada.
    if (unit === "share" && Math.abs(r.pnl) < 0.005) return "—";
    const node =
      unit === "share" ? (
        <SignedNumber value={(value / Math.abs(r.pnl)) * 100} decimals={0} suffix="%" />
      ) : Math.abs(value) < 0.5 ? (
        money(0, false)
      ) : (
        <span className={value > 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}>{money(value)}</span>
      );
    return r.isTotal ? <strong className="font-semibold">{node}</strong> : node;
  };
  const effects: ReadonlyArray<{ key: keyof BondEffects; header: string }> = [
    { key: "carry", header: "Devengado" },
    ...(total.indexation !== null ? [{ key: "indexation" as const, header: "Ajuste" }] : []),
    { key: "yieldMove", header: "Cambio de TIR" },
    ...(total.fx !== null ? [{ key: "fx" as const, header: isReal ? "Inflación y dólar" : "Tipo de cambio" }] : []),
    { key: "residual", header: "Residuo" },
  ];
  const column = (key: keyof BondEffects | "pnl", header: string): DataColumn<Row> => ({
    key,
    header,
    className: "whitespace-nowrap",
    cell: (r) => cell(r, r[key]),
  });

  return (
    <Card
      id="pf-atribucion"
      title="De dónde salió el resultado de los bonos"
      note={`Las partes suman el resultado de cada bono, en ${currencyLabel}.`}
      controls={
        <Segmented<Unit>
          label="Mostrar las partes"
          value={unit}
          onChange={setUnit}
          options={[
            { value: "money", label: "En plata" },
            { value: "share", label: "En % del resultado" },
          ]}
        />
      }
    >
      {rows.length > 0 ? (
        <>
          {/* En el celular, siete columnas quedarían escondidas a la derecha. */}
          <ul className="divide-y divide-[var(--border-hairline)] @2xl:hidden">
            {shown.map((r) => (
              <li key={r.key} className="py-2 text-[0.8125rem]">
                <div className="flex items-baseline justify-between gap-3 text-[var(--ink-primary)]">
                  <span className="font-semibold">
                    {r.label}
                    {r.detail && <span className="font-normal text-[var(--ink-secondary)]"> · {r.detail}</span>}
                  </span>
                  <span className="font-mono tabular-nums">{cell(r, r.pnl)}</span>
                </div>
                <dl className="mt-1 space-y-0.5">
                  {effects
                    .filter(({ key }) => r[key] !== null)
                    .map(({ key, header }) => (
                      <div key={key} className="flex items-baseline justify-between gap-3">
                        <dt className="text-[var(--ink-secondary)]">{header}</dt>
                        <dd className="font-mono tabular-nums text-[var(--ink-primary)]">{cell(r, r[key])}</dd>
                      </div>
                    ))}
                </dl>
              </li>
            ))}
          </ul>
          <div className="hidden @2xl:block">
            <DataTable
              caption="Resultado de cada bono, abierto en devengamiento, ajuste, cambio de TIR, moneda y residuo"
              rows={shown}
              rowKey={(r) => r.key}
              columns={[
                {
                  key: "bono",
                  header: "Bono",
                  align: "left",
                  cell: (r) => (
                    <span className="block min-w-20">
                      {r.isTotal ? <strong className="font-semibold">{r.label}</strong> : r.label}
                      {r.detail && <span className="block text-xs text-[var(--ink-secondary)]">{r.detail}</span>}
                    </span>
                  ),
                },
                column("pnl", "Resultado"),
                ...effects.map(({ key, header }) => column(key, header)),
              ]}
            />
          </div>
        </>
      ) : (
        <EmptyChart text="Ninguno de los bonos se puede abrir en el período." />
      )}
      <HowItWorks>
        Se mide rueda por rueda. Devengado: lo que pagaba la TIR del cierre anterior por los días que pasaron.
        {total.indexation !== null && " Ajuste: lo que subió el CER o el dólar oficial que usa el bono."} Cambio de TIR: lo que se movió el precio porque el mercado
        pidió otra tasa. Residuo: tus precios de operación contra el cierre, los gastos y lo que no entra en ninguna parte.
        {isSinceBuy && total.fx !== null && !isReal && " El tipo de cambio puede diferir de la tabla de arriba: allá se mide de la compra a hoy, de una sola vez."}
      </HowItWorks>
      {partial.length > 0 && (
        <CardNote>
          Ruedas sin una TIR medible, que quedan en el residuo:{" "}
          {partial.map((r) => `${r.symbol}, ${formatNumberAR(r.sessions - r.openedSessions, 0)} de ${formatNumberAR(r.sessions, 0)}`).join("; ")}.
        </CardNote>
      )}
      {unopened.length > 0 && <CardNote>No entran: {describeUnopened(unopened)}.</CardNote>}
    </Card>
  );
}
