"use client";

import { useState, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ChartFrame,
  DataTable,
  EmptyChart,
  Figures,
  GRID_PROPS,
  Insight,
  Legend,
  MacroCard,
  MAIN_COLOR,
  REFERENCE_COLOR,
  TableToggle,
  TIME_AXIS_PROPS,
  TooltipBox,
  Y_AXIS_PROPS,
} from "@/components/macro/parts";
import { OFFICIAL_NET_RESERVES } from "@/data/macro/reservesMeasures";
import { monthStarts, toTimestamp } from "@/engine/macro/chartRows";
import type { DatedNetReserves, DeductionKey, NetReservesReading } from "@/engine/macro/netReserves";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroValue, formatMonthName, NBSP } from "@/lib/macro/formatMacro";

const usd = (value: number) => formatMacroValue(value, "USD_M");
const millions = (value: number) => formatNumberAR(value, 0);

const TITLE = "Reservas netas y supernetas";

export function NetReservesCard({
  reading,
  nextTemplate,
  issue,
  className,
}: {
  reading: NetReservesReading | null;
  /** Cuándo sale la próxima planilla y de qué mes es. null si no está anunciada. */
  nextTemplate: { date: string; period: string } | null;
  issue: string | null;
  className?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  if (!reading) {
    return (
      <MacroCard id="macro-netas" title={TITLE} note="Planilla de reservas del BCRA." issue={issue} className={className}>
        <EmptyChart text="Falta la planilla de reservas del BCRA para hacer la cuenta." />
      </MacroCard>
    );
  }
  const { official, estimate, templates, error } = reading;
  const month = formatMonthName(official.date);
  const now = estimate ?? official;
  const when = estimate ? `estimadas al ${formatDayMonth(estimate.date)}` : `a fin de ${month}`;
  const hint = (key: "netas" | "supernetas") => (estimate ? `Planilla de ${month}: ${usd(official[key])}` : undefined);
  return (
    <MacroCard
      id="macro-netas"
      title={TITLE}
      note={`Millones de dólares a fin de mes, con la planilla oficial del BCRA hasta ${month}.${estimate ? " Después, estimación por día." : ""}`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: `Netas, ${when}`, value: usd(now.netas), hint: hint("netas") },
          { label: `Supernetas, ${when}`, value: usd(now.supernetas), hint: hint("supernetas") },
          ...(nextTemplate
            ? [{ label: "Próxima planilla", value: formatDayMonth(nextTemplate.date), hint: `La de ${formatMonthName(nextTemplate.period)}` }]
            : []),
        ]}
      />
      {showTable ? (
        <>
          <DataTable
            caption="Reservas brutas, netas y supernetas por mes, en millones de dólares"
            minHeight="min-h-80"
            rows={[...(estimate ? [{ ...estimate, isEstimate: true }] : []), ...[...templates].reverse().map((t) => ({ ...t, isEstimate: false }))]}
            rowKey={(r) => r.date}
            columns={[
              {
                key: "mes",
                header: "Mes",
                align: "left",
                cell: (r) => (r.isEstimate ? `${formatDayMonth(r.date)}, estimado` : formatMonthLabel(r.date.slice(0, 7))),
              },
              { key: "brutas", header: "Brutas", cell: (r) => millions(r.brutas) },
              { key: "netas", header: "Netas", cell: (r) => millions(r.netas) },
              { key: "supernetas", header: "Supernetas", cell: (r) => millions(r.supernetas) },
            ]}
          />
          <p className="mt-2 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
            La planilla de diciembre de 2025 no detalla US$ 2.500 M que vencían entre uno y tres meses. Acá van con los préstamos de organismos,
            que es como figuran en enero. Contados como BOPREAL, las netas de ese mes darían US$ 2.500 M más; las supernetas no cambian.
          </p>
        </>
      ) : (
        <NetReservesChart reading={reading} />
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
      {estimate && error && (
        <div className="mt-2">
          <Insight>
            La estimación usa las reservas, los encajes y los depósitos del Tesoro de cada día. El swap, los REPO y el BOPREAL salen de la planilla
            de {month}. En {error.cases} comparaciones con el mismo atraso, lo que se arrastra cambió menos de{" "}
            <Strong>{usd(error.netas.typical)}</Strong> la mitad de las veces en las netas y menos de{" "}
            <Strong>{usd(error.supernetas.typical)}</Strong> en las supernetas. El cambio más grande fue de {usd(error.supernetas.max)}.
          </Insight>
        </div>
      )}
    </MacroCard>
  );
}

const Strong = ({ children }: { children: ReactNode }) => <strong className="font-semibold text-[var(--ink-primary)]">{children}</strong>;

interface ChartRow {
  date: string;
  ts: number;
  brutas: number;
  netas: number | null;
  supernetas: number | null;
  netasEstimate: number | null;
  supernetasEstimate: number | null;
}

function buildRows({ templates, daily }: NetReservesReading): ChartRow[] {
  const base = ({ date, brutas }: DatedNetReserves) => ({ date, ts: toTimestamp(date), brutas });
  const last = templates.length - 1;
  return [
    ...templates.map((t, i) => ({
      ...base(t),
      netas: t.netas,
      supernetas: t.supernetas,
      // La estimación arranca en la última planilla, para que la línea no se corte.
      netasEstimate: i === last ? t.netas : null,
      supernetasEstimate: i === last ? t.supernetas : null,
    })),
    ...daily.map((d) => ({ ...base(d), netas: null, supernetas: null, netasEstimate: d.netas, supernetasEstimate: d.supernetas })),
  ];
}

function NetReservesChart({ reading }: { reading: NetReservesReading }) {
  const rows = buildRows(reading);
  const axis = buildLinearAxis(
    rows.flatMap((r) => [r.netas, r.supernetas, r.netasEstimate, r.supernetasEstimate]).filter((v): v is number => v !== null),
    { pad: 800, targetCount: 7 }
  );
  const first = rows[0];
  const last = rows[rows.length - 1];
  const ticks = monthStarts(first.date, last.date)
    .filter((d) => ["01", "04", "07", "10"].includes(d.slice(5, 7)))
    .map(toTimestamp);
  const { official, estimate } = reading;
  const line = { strokeWidth: 2, isAnimationActive: false } as const;
  const dots = (color: string) => ({ r: 2.5, fill: color, stroke: color, strokeWidth: 0 });
  return (
    <>
      <Legend
        items={[
          { label: "Netas", color: MAIN_COLOR, mark: "line" },
          { label: "Supernetas", color: REFERENCE_COLOR, mark: "line" },
          ...(estimate
            ? [
                { label: "Netas, estimación", color: MAIN_COLOR, mark: "dashed" as const },
                { label: "Supernetas, estimación", color: REFERENCE_COLOR, mark: "dashed" as const },
              ]
            : []),
        ]}
      />
      <ChartFrame
        className="min-h-80"
        label={`Reservas netas y supernetas por mes desde ${formatMonthLabel(first.date.slice(0, 7))}. A fin de ${formatMonthName(official.date)}: ${usd(official.netas)} y ${usd(official.supernetas)}.${estimate ? ` Estimadas al ${formatDateAR(estimate.date)}: ${usd(estimate.netas)} y ${usd(estimate.supernetas)}.` : ""}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 6, right: 10, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...TIME_AXIS_PROPS} ticks={ticks} />
            <YAxis {...Y_AXIS_PROPS} width={60} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => formatNumberAR(v, 0)} />
            <ReferenceLine y={0} stroke="var(--border-strong)" />
            <Tooltip
              cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as ChartRow | undefined) : undefined;
                if (!row) return null;
                const isTemplate = row.netas !== null;
                return (
                  <TooltipBox
                    title={isTemplate ? formatDateAR(row.date) : `${formatDateAR(row.date)}, estimación`}
                    rows={[
                      { label: "Netas", value: usd((row.netas ?? row.netasEstimate)!), color: MAIN_COLOR },
                      { label: "Supernetas", value: usd((row.supernetas ?? row.supernetasEstimate)!), color: REFERENCE_COLOR },
                      { label: "Brutas", value: usd(row.brutas) },
                    ]}
                  />
                );
              }}
            />
            <Line dataKey="supernetasEstimate" stroke={REFERENCE_COLOR} strokeDasharray="4 3" dot={false} {...line} />
            <Line dataKey="netasEstimate" stroke={MAIN_COLOR} strokeDasharray="4 3" dot={false} {...line} />
            <Line dataKey="supernetas" stroke={REFERENCE_COLOR} dot={dots(REFERENCE_COLOR)} {...line} />
            <Line dataKey="netas" stroke={MAIN_COLOR} dot={dots(MAIN_COLOR)} {...line} />
          </LineChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}

const DEDUCTIONS: Record<DeductionKey, string> = {
  encajes: "Encajes de los bancos",
  swap: "Swap con China",
  repo: "REPO y organismos",
  otras: "Otras cuentas",
  tesoro: "Dólares del Tesoro",
  bopreal: `BOPREAL a 12${NBSP}meses`,
};
/** Lo que no sale por día: en la estimación queda el de la planilla. */
const CARRIED: readonly DeductionKey[] = ["repo", "otras", "bopreal"];

interface BreakdownRow {
  key: string;
  label: string;
  official: number;
  estimate: number | null;
  kind: "saldo" | "resta" | "arrastre";
}

function breakdown({ official, estimate }: NetReservesReading): BreakdownRow[] {
  const balance = (key: "brutas" | "netas" | "supernetas", label: string): BreakdownRow => ({
    key,
    label,
    official: official[key],
    estimate: estimate?.[key] ?? null,
    kind: "saldo",
  });
  const less = (key: DeductionKey): BreakdownRow => ({
    key,
    label: DEDUCTIONS[key],
    official: -official.parts[key],
    estimate: estimate ? -estimate.parts[key] : null,
    kind: CARRIED.includes(key) ? "arrastre" : "resta",
  });
  return [
    balance("brutas", "Reservas brutas"),
    less("encajes"),
    less("swap"),
    less("repo"),
    less("otras"),
    balance("netas", "Netas"),
    less("tesoro"),
    less("bopreal"),
    balance("supernetas", "Supernetas"),
  ];
}

/** De las brutas a las supernetas, renglón por renglón, y qué dan las otras cuentas. */
export function NetReservesBreakdownCard({ reading, issue, className }: { reading: NetReservesReading | null; issue: string | null; className?: string }) {
  const title = "De las brutas a las supernetas";
  if (!reading) {
    return (
      <MacroCard id="macro-netas-cuenta" title={title} note="Planilla de reservas del BCRA." issue={issue} className={className}>
        <EmptyChart text="Falta la planilla de reservas del BCRA para hacer la cuenta." />
      </MacroCard>
    );
  }
  const { official, estimate, templates } = reading;
  const strong = (row: BreakdownRow, content: ReactNode) => (row.kind === "saldo" ? <Strong>{content}</Strong> : content);
  const { month, bcra, fmi, source } = OFFICIAL_NET_RESERVES;
  const then = templates.find((t) => t.date.startsWith(month));
  return (
    <MacroCard
      id="macro-netas-cuenta"
      title={title}
      note="Millones de dólares. Se resta lo que el BCRA debe en moneda extranjera y vence en los próximos 12 meses."
      issue={issue}
      className={className}
    >
      <DataTable
        caption="Reservas brutas menos cada pasivo, hasta las netas y las supernetas"
        rows={breakdown(reading)}
        rowKey={(r) => r.key}
        columns={[
          { key: "concepto", header: "", align: "left", cell: (r) => strong(r, r.label) },
          { key: "planilla", header: `Planilla ${formatDayMonth(official.date)}`, cell: (r) => strong(r, millions(r.official)) },
          ...(estimate
            ? [
                {
                  key: "estimado",
                  header: `Estimado ${formatDayMonth(estimate.date)}`,
                  cell: (r: BreakdownRow) =>
                    r.kind === "arrastre" ? (
                      <span className="text-[var(--ink-secondary)]">{millions(r.estimate!)}</span>
                    ) : (
                      strong(r, millions(r.estimate!))
                    ),
                },
              ]
            : []),
        ]}
      />
      <p className="mt-2 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
        {estimate && "En gris, lo que se repite de la planilla. El swap está en yuanes y va al cambio de cada fecha. "}
        La planilla no nombra al BOPREAL: es lo que queda después de restar todo lo que sí detalla.
      </p>
      {then && (
        <>
          <h4 className="mb-1 mt-4 text-[0.8125rem] font-medium text-[var(--ink-primary)]">
            Netas a fin de {formatMonthName(month)} de {month.slice(0, 4)}, según quién las calcula
          </h4>
          <DataTable
            caption="Reservas netas en la misma fecha según TURBONOS, el BCRA y el FMI"
            rows={[
              { key: "turbonos", label: "Esta vista", detail: "Resta lo que vence en 12 meses", value: then.netas },
              { key: "bcra", label: "BCRA", detail: "No resta los REPO tomados a más de un año", value: bcra },
              { key: "fmi", label: "FMI", detail: "Resta también lo que el FMI prestó en el programa", value: fmi },
            ]}
            rowKey={(r) => r.key}
            columns={[
              {
                key: "quien",
                header: "",
                align: "left",
                cell: (r) => (
                  <>
                    {r.label}
                    <span className="block text-xs text-[var(--ink-secondary)]">{r.detail}</span>
                  </>
                ),
              },
              { key: "netas", header: "Netas", cell: (r) => millions(r.value) },
            ]}
          />
          <p className="mt-2 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
            Fuente de las dos cuentas oficiales:{" "}
            <a href={source.url} target="_blank" rel="noreferrer" className="underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]">
              {source.name}
            </a>
            .
          </p>
        </>
      )}
    </MacroCard>
  );
}
