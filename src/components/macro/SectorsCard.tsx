"use client";

import { DataTable, EmptyChart, Figures, MacroCard, MAIN_COLOR, SignedNumber } from "@/components/macro/parts";
import { pctTick, TrendBlock } from "@/components/macro/TrendBlock";
import { averageOf } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildSectorDiffusion, listSectors, SECTORS } from "@/engine/macro/sectorDiffusion";
import { yearAgo } from "@/engine/macro/trade";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMonthName } from "@/lib/macro/formatMacro";

const MONTHS = 36;
const share = (value: number) => `${formatNumberAR(value, 0)}%`;

interface CardProps {
  series: MacroSeriesPoints;
  issue: string | null;
  className?: string;
}

export function SectorDiffusionCard({ series, issue, className }: CardProps) {
  const title = "Difusión de la actividad";
  const points = buildSectorDiffusion(series);
  const last = points.at(-1);
  if (!last || points.length < 2) {
    return (
      <MacroCard id="macro-difusion-actividad" title={title} note="EMAE por sector del INDEC." issue={issue} className={className}>
        <EmptyChart text="Falta el EMAE por sector del INDEC." />
      </MacroCard>
    );
  }
  const before = yearAgo(points, last[0]);
  const shown = points.slice(-MONTHS);
  return (
    <MacroCard
      id="macro-difusion-actividad"
      title={title}
      note={`Qué parte de los ${SECTORS.length} rubros del EMAE crece contra el mismo mes del año anterior, hasta ${formatMonthName(last[0])}. Cuenta propia con datos del INDEC.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: "Rubros que crecen", value: share(last[1]), hint: `${Math.round((last[1] / 100) * SECTORS.length)} de ${SECTORS.length}` },
          ...(before === null ? [] : [{ label: "Un año antes", value: share(before) }]),
          { label: "Promedio de 12 meses", value: share(averageOf(points.slice(-12))!) },
        ]}
      />
      <TrendBlock
        rows={shown.map(([date, value]) => ({ date, values: { difusion: value } }))}
        series={[{ key: "difusion", label: "Rubros que crecen", color: MAIN_COLOR, mark: "bar" }]}
        frequency="M"
        caption="Porcentaje de rubros que crecen contra un año antes"
        summary={`Porcentaje de rubros del EMAE que crecen, por mes desde ${formatMonthLabel(shown[0][0].slice(0, 7))}. En ${formatMonthName(last[0])}: ${share(last[1])}.`}
        format={share}
        tick={pctTick}
        height="min-h-48"
      />
    </MacroCard>
  );
}

export function SectorsCard({ series, issue, className }: CardProps) {
  const title = "Actividad por rubro";
  const sectors = listSectors(series);
  if (!sectors) {
    return (
      <MacroCard id="macro-rubros-actividad" title={title} note="EMAE por sector del INDEC." issue={issue} className={className}>
        <EmptyChart text="Falta el EMAE por sector del INDEC." />
      </MacroCard>
    );
  }
  const { date, before, rows } = sectors;
  return (
    <MacroCard
      id="macro-rubros-actividad"
      title={title}
      note="Cada rubro del EMAE contra el mismo mes del año anterior. INDEC."
      issue={issue}
      className={className}
    >
      <DataTable
        caption="Variación de cada rubro contra un año antes"
        rows={rows}
        rowKey={(r) => r.id}
        columns={[
          { key: "rubro", header: "Rubro", align: "left", cell: (r) => r.label },
          {
            key: "antes",
            header: formatMonthLabel(before.slice(0, 7)),
            cell: (r) => (r.threeMonthsAgo === null ? "—" : <SignedNumber value={r.threeMonthsAgo} decimals={1} suffix="%" />),
          },
          { key: "ultimo", header: formatMonthLabel(date.slice(0, 7)), cell: (r) => <SignedNumber value={r.value} decimals={1} suffix="%" /> },
        ]}
      />
    </MacroCard>
  );
}
