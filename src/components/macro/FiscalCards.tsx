"use client";

import { LINK } from "@/components/macro/AgendaTable";
import { CardNote, DataTable, EmptyChart, Figures, MacroCard, MAIN_COLOR, REFERENCE_COLOR, SignedNumber, type Figure } from "@/components/macro/parts";
import { HowItWorks, pctTick, plainTick, TrendBlock } from "@/components/macro/TrendBlock";
import { FISCAL_TARGET } from "@/data/macro/fiscalTarget";
import { readFiscalMonths, readRealGrowth, type FiscalCheck, type FiscalFigure, type FiscalTargetReading } from "@/engine/macro/fiscal";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMacroValue, formatMonthName, signedText } from "@/lib/macro/formatMacro";

interface CardProps {
  series: MacroSeriesPoints;
  issue: string | null;
  className?: string;
}

const EMPTY = "Falta el resultado fiscal que publica la Secretaría de Hacienda.";
const BILLION = 1e6;
/** "$ 16,38 bill." */
const money = (amountM: number) => formatMacroValue(amountM, "ARS_M", { short: true });
/** Para los gráficos y las tablas, que dicen la unidad en el título. */
const inBillions = (value: number) => formatNumberAR(value, 2);
const pct = (value: number) => signedText(value, 1, "%");

/** "diciembre" o "abril a junio". */
const monthsText = (months: readonly string[]) =>
  months.length === 1 ? formatMonthName(months[0]) : `${formatMonthName(months[0])} a ${formatMonthName(months.at(-1)!)}`;

const TargetLink = () => (
  <a href={FISCAL_TARGET.url} target="_blank" rel="noreferrer" className={LINK}>
    {FISCAL_TARGET.source}
  </a>
);

function targetFigures({ year, last, counted, checks, next, rem }: FiscalTargetReading): Figure[] {
  const check = next?.check ?? checks.at(-1);
  const figures: Figure[] = [{ label: `En ${year}`, value: money(counted), hint: last.endsWith("-01") ? "Enero" : `Enero a ${formatMonthName(last)}` }];
  if (check) {
    const { gdpPct, binding, month, amountM } = check.mark;
    const hint = [gdpPct === undefined ? "" : `${formatNumberAR(gdpPct, 1)}% del PBI`, binding ? "" : "Indicativa"].filter(Boolean).join(". ");
    figures.push({ label: `Meta a ${formatMonthName(month)}`, value: money(amountM), ...(hint ? { hint } : {}) });
  }
  if (next) {
    const { months, needed, sameMonthsBefore } = next;
    figures.push({
      label: `${needed > 0 ? (months.length === 1 ? "Falta en" : "Falta de") : "Déficit que admite"} ${monthsText(months)}`,
      value: money(Math.abs(needed)),
      ...(sameMonthsBefore === null ? {} : { hint: `En ${Number(year) - 1} fue ${money(sameMonthsBefore)}` }),
    });
  } else if (check) figures.push({ label: `Contra la meta de ${formatMonthName(check.mark.month)}`, value: `${signedText(check.gap / BILLION, 2)} bill.` });
  if (rem) {
    const pending = last.endsWith("-11") ? "Implica diciembre en" : "Implica en lo que falta";
    figures.push({ label: `REM para todo ${year}`, value: money(rem.year), hint: `${pending} ${money(rem.rest)}` });
  }
  return figures;
}

/** El resultado primario del año contra la próxima meta del acuerdo con el FMI. */
export function FiscalTargetCard({ reading, issue, className }: { reading: FiscalTargetReading | null; issue: string | null; className?: string }) {
  const title = "Resultado primario y meta del FMI";
  if (!reading) {
    return (
      <MacroCard id="macro-fiscal-meta" title={title} note="Secretaría de Hacienda, base caja." issue={issue} className={className}>
        <EmptyChart text={EMPTY} />
      </MacroCard>
    );
  }
  const { year, last, counted, months, unadjusted, rem, checks, later, courtExcluded, courtInBefore } = reading;
  const hasTarget = checks.length > 0;
  const before = String(Number(year) - 1);
  const scaled = (value: number | null) => (value === null ? null : value / BILLION);
  return (
    <MacroCard
      id="macro-fiscal-meta"
      title={title}
      note={`Acumulado del año, en billones de pesos. Como lo cuenta el FMI: sin los recursos extraordinarios${courtExcluded ? " ni los pagos a la Ciudad por la cautelar de la Corte" : ""}.`}
      issue={issue}
      className={className}
    >
      <Figures items={targetFigures(reading)} />
      <TrendBlock
        rows={months.map((m) => ({ date: m.date, values: { actual: scaled(m.counted), anterior: scaled(m.before), meta: scaled(m.mark) } }))}
        series={[
          { key: "actual", label: year, color: MAIN_COLOR },
          { key: "anterior", label: before, color: REFERENCE_COLOR, mark: "dashed" },
          ...(hasTarget ? [{ key: "meta", label: "Meta", color: "var(--ink-primary)", mark: "dot" as const }] : []),
        ]}
        frequency="M"
        caption={`Resultado primario acumulado en ${year} y en ${before}${hasTarget ? ", y metas del FMI" : ""}, en billones de pesos`}
        summary={`Resultado primario acumulado en ${year} hasta ${formatMonthName(last)}: ${money(counted)}.`}
        format={inBillions}
        tick={plainTick}
        pad={0.8}
        height="min-h-64"
        upcoming
      />
      <HowItWorks>
        {hasTarget && (
          <>
            Meta: <TargetLink />.{" "}
          </>
        )}
        {later && `La de ${formatMonthName(later.month)} de ${later.month.slice(0, 4)} es ${money(later.amountM)} `}
        {before} va en pesos de ese año{courtInBefore && " y cuenta como gasto los pagos a la Ciudad, como lo midió el FMI ese año"}.
        {rem && ` El REM pregunta por el resultado primario de Hacienda, ${courtExcluded ? "sin ninguno de los dos ajustes" : "que sí incluye los recursos extraordinarios"}.`}
      </HowItWorks>
      {unadjusted.length > 0 && (
        <CardNote>
          Hacienda no informó todos los ajustes de {unadjusted.map((m) => formatMonthLabel(m).toLowerCase()).join(", ")}: la cuenta va sin ellos.
        </CardNote>
      )}
    </MacroCard>
  );
}

interface LedgerRow {
  key: string;
  label: string;
  cell: (check: FiscalCheck) => React.ReactNode;
}

const LEDGER: readonly LedgerRow[] = [
  { key: "primario", label: "Resultado primario", cell: (c) => inBillions(c.primary / BILLION) },
  { key: "extraordinarios", label: "Recursos extraordinarios", cell: (c) => inBillions(-c.extraordinary / BILLION + 0) },
  { key: "corte", label: "Pagos a la Ciudad", cell: (c) => (c.court === null ? "—" : `+${inBillions(c.court / BILLION)}`) },
  { key: "fmi", label: "Como lo cuenta el FMI", cell: (c) => <strong className="font-semibold">{inBillions(c.counted / BILLION)}</strong> },
  { key: "meta", label: "Meta", cell: (c) => inBillions(c.mark.amountM / BILLION) },
  { key: "diferencia", label: "Diferencia", cell: (c) => <SignedNumber value={c.gap / BILLION} decimals={2} /> },
];

/** Del resultado que publica Hacienda al que se compara con la meta, en cada fecha. */
export function FiscalLedgerCard({ reading, className }: { reading: FiscalTargetReading | null; className?: string }) {
  const checks = reading?.checks ?? [];
  const next = reading?.next?.check;
  return (
    <MacroCard
      id="macro-fiscal-cuenta"
      title="De la caja a la meta"
      note="Acumulado desde enero hasta cada mes, en billones de pesos."
      className={className}
    >
      {checks.length === 0 ? (
        <EmptyChart text={reading ? `No hay metas cargadas para ${reading.year}.` : EMPTY} />
      ) : (
        <DataTable
          caption="Resultado primario, recursos extraordinarios y meta del FMI en cada fecha, en billones de pesos"
          rows={LEDGER}
          rowKey={(r) => r.key}
          columns={[
            { key: "concepto", header: <span className="sr-only">Concepto</span>, align: "left", cell: (r) => r.label },
            ...checks.map((check) => ({ key: check.mark.month, header: formatMonthLabel(check.until), className: "whitespace-nowrap", cell: (r: LedgerRow) => r.cell(check) })),
          ]}
        />
      )}
      {checks.length > 0 && (
        <HowItWorks>
          {next && `La meta de la última columna es la de ${formatMonthName(next.mark.month)}. `}
          Los recursos extraordinarios son ventas de acciones de empresas públicas.{" "}
          {checks.some((c) => c.court !== null) &&
            "Desde la tercera revisión, de diciembre de 2026, el FMI no cuenta como gasto lo que se le paga a la Ciudad de Buenos Aires por la medida cautelar de la Corte: así llega al resultado según programa que informa Hacienda. "}
          {checks.some((c) => c.court === null) && "En las fechas con guion, esos pagos sí contaron como gasto."}
        </HowItWorks>
      )}
    </MacroCard>
  );
}

const figure = (label: string, item: FiscalFigure | null): Figure[] =>
  item ? [{ label, value: money(item.value), ...(item.yearAgo === null ? {} : { hint: `Un año antes: ${money(item.yearAgo)}` }) }] : [];

/** Lo que entró y salió cada mes, antes y después de los intereses. */
export function FiscalMonthsCard({ series, issue, className }: CardProps) {
  const title = "Resultado fiscal por mes";
  const reading = readFiscalMonths(series);
  if (!reading) {
    return (
      <MacroCard id="macro-fiscal-mes" title={title} note="Secretaría de Hacienda, base caja." issue={issue} className={className}>
        <EmptyChart text={EMPTY} />
      </MacroCard>
    );
  }
  const { date, primary, interest, financial, rows } = reading;
  const month = formatMonthName(date);
  const twelve = [
    ...(primary.twelve === null ? [] : [`${inBillions(primary.twelve / BILLION)} de primario`]),
    ...(financial?.twelve == null ? [] : [`${inBillions(financial.twelve / BILLION)} de financiero`]),
  ];
  const scaled = (value: number | null) => (value === null ? null : value / BILLION);
  return (
    <MacroCard
      id="macro-fiscal-mes"
      title={title}
      note={`Sector Público Nacional en base caja, en billones de pesos, hasta ${month}. Secretaría de Hacienda.`}
      issue={issue}
      className={className}
    >
      <Figures items={[...figure("Primario", primary), ...figure("Intereses", interest), ...figure("Financiero", financial)]} />
      <TrendBlock
        rows={rows.map((r) => ({ date: r.date, values: { primario: scaled(r.primary), intereses: scaled(r.interest), financiero: scaled(r.financial) } }))}
        series={[
          { key: "primario", label: "Primario", color: MAIN_COLOR, mark: "bar" },
          { key: "intereses", label: "Intereses" },
          { key: "financiero", label: "Financiero", color: REFERENCE_COLOR },
        ]}
        frequency="M"
        caption="Resultado primario, intereses y resultado financiero por mes, en billones de pesos"
        summary={`Resultado fiscal de los últimos ${rows.length} meses. En ${month}: primario ${money(primary.value)}${financial ? ` y financiero ${money(financial.value)}` : ""}.`}
        format={inBillions}
        tick={plainTick}
        height="min-h-56"
      />
      {twelve.length > 0 && <CardNote>En los últimos 12 meses sumó {twelve.join(" y ")}.</CardNote>}
      <HowItWorks>El financiero es el primario menos los intereses.</HowItWorks>
    </MacroCard>
  );
}

const GROWTH_MONTHS = 36;

/** Si el resultado cambia por lo que entra o por lo que se gasta. */
export function FiscalGrowthCard({ series, issue, className }: CardProps) {
  const title = "Ingresos y gasto, sin inflación";
  const ipc = series["ipc-indice"];
  const [revenue, spending] = [readRealGrowth(series["fiscal-ingresos"], ipc), readRealGrowth(series["fiscal-gasto"], ipc)];
  const last = revenue.points.at(-1);
  const spent = new Map(spending.points);
  if (!last) {
    return (
      <MacroCard id="macro-fiscal-real" title={title} note="Secretaría de Hacienda e INDEC." issue={issue} className={className}>
        <EmptyChart text="Faltan los ingresos y el gasto de Hacienda, o el IPC, para hacer la cuenta." />
      </MacroCard>
    );
  }
  const month = formatMonthName(last[0]);
  const lastSpent = spent.get(last[0]) ?? null;
  const inYear = (value: number | null) => (value === null ? {} : { hint: `En ${last[0].slice(0, 4)}: ${pct(value)}` });
  return (
    <MacroCard
      id="macro-fiscal-real"
      title={title}
      note={`Cuánto cambiaron contra el mismo mes de un año antes, hasta ${month}. Cada mes a precios de su IPC.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: "Ingresos", value: pct(last[1]), ...inYear(revenue.yearToDate) },
          ...(lastSpent === null ? [] : [{ label: "Gasto primario", value: pct(lastSpent), ...inYear(spending.yearToDate) }]),
        ]}
      />
      <TrendBlock
        rows={revenue.points.slice(-GROWTH_MONTHS).map(([date, value]) => ({ date, values: { ingresos: value, gasto: spent.get(date) ?? null } }))}
        series={[
          { key: "ingresos", label: "Ingresos", color: MAIN_COLOR },
          { key: "gasto", label: "Gasto primario", color: REFERENCE_COLOR },
        ]}
        frequency="M"
        caption="Cambio interanual de los ingresos y del gasto primario, descontada la inflación, en %"
        summary={`En ${month}, contra un año antes y sin inflación: ingresos ${pct(last[1])}${lastSpent === null ? "" : ` y gasto primario ${pct(lastSpent)}`}.`}
        format={pct}
        tick={pctTick}
        pad={2}
        zeroLine
        height="min-h-56"
      />
      <HowItWorks>Los ingresos incluyen los recursos extraordinarios.</HowItWorks>
    </MacroCard>
  );
}
