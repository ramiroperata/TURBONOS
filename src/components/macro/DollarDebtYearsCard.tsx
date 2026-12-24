"use client";

import { useMemo, useState } from "react";
import { Figures, MacroCard, MAIN_COLOR, REFERENCE_COLOR, Segmented } from "@/components/macro/parts";
import { HowItWorks, plainTick, TrendBlock } from "@/components/macro/TrendBlock";
import { OUTSTANDING_VNO_M } from "@/data/outstanding";
import outstanding from "@/data/outstanding_usd.json";
import { computeMaturitiesAnalytics, type DollarDebtFilter } from "@/engine/maturityEngine";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatMacroValue } from "@/lib/macro/formatMacro";
import type { BondCatalogItem } from "@/types/turbonos";

const STOCK = outstanding._metadata.sources;
const usd = (value: number) => formatMacroValue(value, "USD_M");

const FILTERS: ReadonlyArray<{ value: DollarDebtFilter; label: string }> = [
  { value: "ALL", label: "Todos" },
  { value: "ARG", label: "Ley ARG" },
  { value: "NY", label: "Ley NY" },
  { value: "BOPREAL", label: "BOPREAL" },
];

/** Lo que falta pagar de los bonos en dólares, año por año hasta el último vencimiento. */
export function DollarDebtYearsCard({ catalog, priceDate, className }: { catalog: readonly BondCatalogItem[]; priceDate: string; className?: string }) {
  const [filter, setFilter] = useState<DollarDebtFilter>("ALL");
  const { byYear, totalCapitalUsdM, totalInterestUsdM, next12mUsdM, lastPaymentDate } = useMemo(
    () => computeMaturitiesAnalytics({ catalog, outstandingVnoUsdM: OUTSTANDING_VNO_M, valuationDateISO: priceDate, lawFilter: filter }),
    [catalog, priceDate, filter]
  );
  return (
    <MacroCard
      id="macro-dolares-anios"
      title="Pagos en dólares por año"
      note="Lo que falta pagar de Bonares, Globales y BOPREAL, en millones de dólares."
      controls={<Segmented label="Qué bonos" value={filter} onChange={setFilter} options={FILTERS} />}
      className={className}
    >
      <Figures
        items={[
          { label: "Total", value: usd(totalCapitalUsdM + totalInterestUsdM) },
          { label: "Capital", value: usd(totalCapitalUsdM) },
          { label: "Intereses", value: usd(totalInterestUsdM) },
          { label: "Próximos 12 meses", value: usd(next12mUsdM) },
          ...(lastPaymentDate ? [{ label: "Último pago", value: formatDateAR(lastPaymentDate) }] : []),
        ]}
      />
      <TrendBlock
        rows={byYear.map((y) => ({ date: `${y.year}-12-31`, values: { capital: y.capitalUsdM, intereses: y.interestUsdM, total: y.totalUsdM } }))}
        series={[
          { key: "capital", label: "Capital", color: REFERENCE_COLOR, mark: "stack" },
          { key: "intereses", label: "Intereses", color: MAIN_COLOR, mark: "stack" },
          { key: "total", label: "Total" },
        ]}
        frequency="Y"
        upcoming
        caption="Pagos en dólares por año, en millones"
        summary={`Pagos en dólares por año, en millones. ${byYear.map((y) => `${y.year}: ${formatNumberAR(y.totalUsdM, 0)}`).join(". ")}.`}
        format={(v) => formatNumberAR(v, 0)}
        tick={plainTick}
      />
      <HowItWorks>
        Montos en circulación, con lo que tiene el sector público: Secretaría de Finanzas al {formatDateAR(STOCK.tesoro.asOf)} (AO29, al {formatDateAR(STOCK.AO29.asOf)}) y BCRA al{" "}
        {formatDateAR(STOCK.bopreal.asOf)}. El BCRA publica el total de cada serie del BOPREAL: el reparto entre clases es estimado. El año en curso cuenta desde la próxima liquidación.
      </HowItWorks>
    </MacroCard>
  );
}
