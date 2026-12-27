"use client";

import { Check, Minus, X } from "lucide-react";
import { asOfYearBefore } from "@/engine/equity/bankMetrics";
import { buildBankPro, type BankOperations } from "@/engine/equity/bankPro";
import { buildDuPont, DUPONT_GAPS, type DuPont } from "@/engine/equity/dupont";
import { fundamentalYearBefore, type CompanyAccounts, type ShareCount } from "@/engine/equity/fundamentals";
import { buildPiotroski, type PiotroskiCheck } from "@/engine/equity/piotroski";
import { buildShareTrend, solvencyRows, type SolvencyRow } from "@/engine/equity/solvency";
import { yearBefore } from "@/engine/issuerCredit";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import type { EquityModel } from "@/types/equityData";
import { AfterPaint } from "../../AfterPaint";
import { DataTable, MacroCard, MAIN_COLOR } from "../../macro/parts";
import { HowItWorks, plainTick, TrendBlock } from "../../macro/TrendBlock";
import { closeMonthText, moneyText, NO_DATA, timesText } from "./companyFormat";
import { SourceLink } from "./companyParts";

const NUMBER = "whitespace-nowrap";
const strong = (text: string) => <span className="font-semibold">{text}</span>;

interface CardProps {
  data: CompanyAccounts;
  className?: string;
}

/** Los dos cierres que compara cada tabla. */
const closeHeaders = (data: CompanyAccounts) => {
  const closeISO = data.latest!.closeISO;
  return { now: closeMonthText(closeISO), before: closeMonthText(fundamentalYearBefore(data)?.closeISO ?? yearBefore(closeISO)) };
};

// ---------------------------------------------------------------------------
// DuPont
// ---------------------------------------------------------------------------

const FACTORS: ReadonlyArray<{ key: Exclude<keyof DuPont, "closeISO">; label: string; hint: string; text: (v: number) => string }> = [
  { key: "marginPct", label: "Margen neto", hint: "resultado de los accionistas ÷ ventas", text: (v) => formatPct(v, 1) },
  { key: "turnover", label: "× Rotación", hint: "ventas ÷ activo promedio", text: (v) => timesText(v, 2) },
  { key: "leverage", label: "× Apalancamiento", hint: "activo promedio ÷ patrimonio promedio", text: (v) => timesText(v, 2) },
  { key: "roePct", label: "= ROE", hint: "resultado ÷ patrimonio promedio", text: (v) => formatPct(v, 1) },
];

/** De dónde sale el ROE: de vender con margen, de usar bien los activos o de financiarse con deuda. */
export function DuPontCard({ data, className }: CardProps) {
  if (!data.latest) return null;
  const { value, gap } = buildDuPont(data);
  const past = asOfYearBefore(data);
  const before = past && buildDuPont(past).value;
  const headers = closeHeaders(data);
  return (
    <MacroCard id="ficha-dupont" title="De dónde sale el ROE" note="Los tres factores, multiplicados, dan el ROE (descomposición DuPont)." className={className}>
      {value === null ? (
        <p className="text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{DUPONT_GAPS[gap]}</p>
      ) : (
        <>
          <DataTable
            caption="Descomposición del ROE contra un año antes"
            rows={FACTORS}
            rowKey={(f) => f.key}
            columns={[
              {
                key: "factor",
                header: "12 meses a",
                align: "left",
                cell: (f) => (
                  <>
                    <span className={f.key === "roePct" ? "font-semibold" : undefined}>{f.label}</span>
                    <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{f.hint}</span>
                  </>
                ),
              },
              { key: "ahora", header: headers.now, className: NUMBER, cell: (f) => strong(f.text(value[f.key])) },
              { key: "antes", header: headers.before, className: NUMBER, cell: (f) => (before ? f.text(before[f.key]) : NO_DATA) },
            ]}
          />
          <HowItWorks>
            Un ROE alto por apalancamiento viene de lo que debe, no del negocio. Los promedios son entre este cierre y el de un año antes
            {before ? "." : "; el de un año antes necesita también el de dos."}
          </HowItWorks>
        </>
      )}
    </MacroCard>
  );
}

// ---------------------------------------------------------------------------
// Controles de Piotroski
// ---------------------------------------------------------------------------

const RESULT = {
  yes: { text: "Sí", Icon: Check, color: "text-[var(--signal-pos)]" },
  no: { text: "No", Icon: X, color: "text-[var(--signal-neg)]" },
  none: { text: "Sin dato", Icon: Minus, color: "text-[var(--ink-secondary)]" },
} as const;

function CheckResult({ passed }: { passed: PiotroskiCheck["passed"] }) {
  const { text, Icon, color } = RESULT[passed === null ? "none" : passed ? "yes" : "no"];
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap font-sans font-medium ${color}`}>
      <Icon aria-hidden className="h-3.5 w-3.5" />
      {text}
    </span>
  );
}

/** Nueve hechos del balance, cada uno con su cifra. Van sueltos: no se suman. */
export function AccountingChecksCard({ data, model, shares, className }: CardProps & { model: EquityModel; shares: readonly ShareCount[] }) {
  const checks = buildPiotroski(data, model, shares);
  if (!checks) return null;
  return (
    <MacroCard
      id="ficha-controles"
      title="Nueve controles contables"
      note={
        <>
          Los de Joseph Piotroski, uno por uno. <SourceLink href={data.latest!.filing.url}>Balance al {formatDateAR(data.latest!.closeISO)}</SourceLink>
        </>
      }
      className={className}
    >
      <DataTable
        caption="Controles contables, con la cifra que decide cada uno"
        rows={checks}
        rowKey={(c) => c.id}
        columns={[
          { key: "control", header: "Control", align: "left", cell: (c) => c.label },
          {
            key: "cifra",
            header: "Cifra",
            cell: (c) => (
              <span className="font-sans">
                {c.valueText && <span className="font-mono tabular-nums">{c.valueText}</span>}
                {(c.comparisonText || c.missingReason) && <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{c.missingReason ?? c.comparisonText}</span>}
              </span>
            ),
          },
          { key: "resultado", header: "Se cumple", cell: (c) => <CheckResult passed={c.passed} /> },
        ]}
      />
      <HowItWorks>
        Cada uno es un hecho del balance y se lee solo: no se suman. Resultados de 12 meses, activo promedio y acciones de hoy. {model === "inmobiliaria" ? "El resultado incluye el cambio de valor de campos e inmuebles, que no es caja." : ""}
      </HowItWorks>
    </MacroCard>
  );
}

// ---------------------------------------------------------------------------
// Solvencia y acciones en circulación
// ---------------------------------------------------------------------------

const SHARE_TEXT = { recompra: "hay menos que un año antes", emision: "hay más que un año antes", "sin-cambios": "las mismas que un año antes" } as const;

function SharesBlock({ data, shares }: { data: CompanyAccounts; shares: readonly ShareCount[] }) {
  const { points, yearChangePct, direction } = buildShareTrend(shares);
  const last = points.at(-1);
  if (!last) return <p className="text-[0.8125rem] text-[var(--ink-secondary)]">Sin la cantidad de acciones de cada balance.</p>;
  const { shareRepurchases = null } = data.latest?.detail ?? {};
  return (
    <div className="flex min-w-0 flex-col">
      <h4 className="mb-1 text-[0.8125rem] font-medium text-[var(--ink-primary)]">Acciones en circulación</h4>
      <p className="mb-2 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
        <span className="font-semibold text-[var(--ink-primary)]">{formatNumberAR(last.sharesM, 1)} millones</span>
        {direction && `, ${SHARE_TEXT[direction]}`}
        {direction && direction !== "sin-cambios" && ` (${yearChangePct! > 0 ? "+" : ""}${formatPct(yearChangePct, 1)})`}.
        {shareRepurchases !== null && shareRepurchases > 0 && ` Recompró por ${moneyText(shareRepurchases, "USD")} en 12 meses.`}
      </p>
      <TrendBlock
        rows={points.map((p) => ({ date: p.closeISO, values: { acciones: p.sharesM } }))}
        series={[{ key: "acciones", label: "Millones de acciones", color: MAIN_COLOR, mark: "bar" }]}
        frequency="M"
        dateLabel={closeMonthText}
        dateTick={closeMonthText}
        summary="Acciones en circulación en cada balance, en millones de acciones de hoy."
        caption="Acciones en circulación, en millones"
        format={(v) => formatNumberAR(v, 1)}
        tick={plainTick}
        height="min-h-48"
      />
      <HowItWorks>En acciones de hoy: un split o una capitalización, que reparten acciones sin plata nueva, no cuentan como emisión.</HowItWorks>
    </div>
  );
}

const solvencyText = (value: number | null, { unit }: SolvencyRow, base: "ARS" | "USD") =>
  value === null ? NO_DATA : unit === "importe" ? moneyText(value, base) : unit === "pct" ? formatPct(value, 0) : timesText(value, 2);

/** Si puede pagar lo que debe, y si hay más o menos acciones que antes. En un banco van solo las acciones. */
export function SolvencyCard({ data, model, shares, className }: CardProps & { model: EquityModel; shares: readonly ShareCount[] }) {
  const { latest } = data;
  if (!latest) return null;
  const rows = solvencyRows(data, model);
  const headers = closeHeaders(data);
  return (
    <MacroCard
      id="ficha-solvencia"
      title={rows.length > 0 ? "Solvencia y acciones en circulación" : "Acciones en circulación"}
      note={
        <>
          {rows.length > 0 && "Costos y resultados de 12 meses. "}
          <SourceLink href={latest.filing.url}>Balance al {formatDateAR(latest.closeISO)}</SourceLink>
        </>
      }
      className={className}
    >
      <div className={`grid gap-x-8 gap-y-5 ${rows.length > 0 ? "@4xl:grid-cols-2" : ""}`}>
        {rows.length > 0 && (
          <div className="min-w-0">
            <DataTable
              caption="Cobertura, deuda y liquidez contra un año antes"
              rows={rows}
              rowKey={(r) => r.key}
              columns={[
                {
                  key: "indicador",
                  header: "Indicador",
                  align: "left",
                  cell: (r) => (
                    <>
                      {r.label}
                      {r.missing && <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{r.missing}</span>}
                    </>
                  ),
                },
                { key: "ahora", header: headers.now, className: NUMBER, cell: (r) => (r.now === null ? "—" : strong(solvencyText(r.now, r, latest.base))) },
                { key: "antes", header: headers.before, className: NUMBER, cell: (r) => (r.before === null ? "—" : solvencyText(r.before, r, latest.base)) },
              ]}
            />
            <HowItWorks>
              Cobertura: cuántas veces paga los costos financieros con lo que gana; con menos de 1, no le alcanza. Liquidez corriente: activo corriente ÷ pasivo corriente. Capital de trabajo: la diferencia entre los
              dos.
            </HowItWorks>
          </div>
        )}
        <AfterPaint fallback={<div className="min-h-64" />}>
          <SharesBlock data={data} shares={shares} />
        </AfterPaint>
      </div>
    </MacroCard>
  );
}

// ---------------------------------------------------------------------------
// Bancos
// ---------------------------------------------------------------------------

const BANK_ROWS: ReadonlyArray<{ key: Exclude<keyof BankOperations, "closeISO">; label: string; hint: string }> = [
  { key: "netInterestMarginPct", label: "Margen financiero", hint: "intereses cobrados menos pagados, 12 meses ÷ activo promedio" },
  { key: "efficiencyPct", label: "Eficiencia", hint: "gastos ÷ ingreso operativo neto, 12 meses: más bajo, gasta menos por peso que ingresa" },
  { key: "loansToDepositsPct", label: "Préstamos / depósitos", hint: "al cierre" },
];
const missingBank = "Falta algún balance con planilla para sumar los 12 meses";

/** Cómo gana plata el banco, con la misma cuenta para todos. */
export function BankOperationsCard({ data, className }: CardProps) {
  const bank = buildBankPro(data);
  if (!bank) return null;
  const headers = closeHeaders(data);
  return (
    <MacroCard
      id="ficha-banco-margen"
      title="Margen, eficiencia y préstamos"
      note={
        <>
          De la sociedad que cotiza. <SourceLink href={data.latest!.filing.url}>Balance al {formatDateAR(data.latest!.closeISO)}</SourceLink>
        </>
      }
      className={className}
    >
      <DataTable
        caption="Margen financiero, eficiencia y préstamos sobre depósitos contra un año antes"
        rows={BANK_ROWS}
        rowKey={(r) => r.key}
        columns={[
          {
            key: "indicador",
            header: "Indicador",
            align: "left",
            cell: (r) => (
              <>
                {r.label}
                <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{bank.now[r.key] === null ? missingBank : r.hint}</span>
              </>
            ),
          },
          { key: "ahora", header: headers.now, className: NUMBER, cell: (r) => (bank.now[r.key] === null ? "—" : strong(formatPct(bank.now[r.key], 1))) },
          { key: "antes", header: headers.before, className: NUMBER, cell: (r) => (bank.yearBefore?.[r.key] == null ? "—" : formatPct(bank.yearBefore[r.key], 1)) },
        ]}
      />
      <HowItWorks>
        La misma fórmula para todos los bancos, sobre la planilla de la CNV y en pesos del mismo mes. Puede no coincidir con la que publica cada uno, que usa su propio criterio. El ingreso operativo neto ya tiene
        descontado el cargo por incobrabilidad.
      </HowItWorks>
    </MacroCard>
  );
}
