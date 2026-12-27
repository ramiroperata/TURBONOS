"use client";

import type { CapitalStructure } from "@/engine/equity/capitalStructure";
import { MULTIPLE_GAPS, type Multiple } from "@/engine/equity/multiples";
import type { UsAccounts } from "@/engine/equity/usAccounts";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { NBSP } from "@/lib/macro/formatMacro";
import { DataTable, Legend, MacroCard, MAIN_COLOR, REFERENCE_COLOR } from "../../macro/parts";
import { HowItWorks } from "../../macro/TrendBlock";
import { priceText } from "../EquityChart";
import { amountUnit, moneyText, NO_DATA, timesText, type AmountUnit } from "./companyFormat";
import { SectionLink, SourceLink } from "./companyParts";

interface ValuationProps {
  structure: CapitalStructure;
  ccl: number | null;
  /** Solo de una empresa de EE.UU. */
  us?: UsAccounts | null;
  className?: string;
}

const unitOf = (s: CapitalStructure): AmountUnit =>
  amountUnit(s.base, s.ipcMonth, [s.marketCap, s.enterpriseValue, s.debt, s.multiples.pb.denominator, s.multiples.pe.denominator]);

/** De cuándo son el precio y el balance: nunca es el mismo día. */
function datesNote({ priceISO, closeISO, marketCap, priceCurrency }: CapitalStructure, unit: AmountUnit): string {
  const price = marketCap !== null && priceCurrency === "USD" ? "Último precio de Nueva York" : priceISO ? `Precio del ${formatDateAR(priceISO)}` : marketCap === null ? "Sin precio de la acción" : "Precio sin fecha";
  return `${price} y balance al ${formatDateAR(closeISO)}. En ${unit.label}.`;
}

/** Con el precio en pesos de hoy y el balance en otra moneda o de otro mes, hay que decir cómo se juntan. */
const basisText = ({ base, priceCurrency }: CapitalStructure) =>
  priceCurrency === "USD"
    ? "El precio es el de la acción en Nueva York, no el del CEDEAR."
    : base === "USD"
    ? "La empresa lleva sus cuentas en dólares: el valor de mercado pasa a dólares al CCL."
    : "El balance se lleva con el IPC a pesos del último mes publicado y el precio es el de hoy, en pesos.";

// ---------------------------------------------------------------------------
// Cuánto vale la empresa
// ---------------------------------------------------------------------------

const SEGMENTS = [
  { key: "marketCap", label: "Accionistas", color: MAIN_COLOR },
  { key: "netDebt", label: "Deuda neta", color: REFERENCE_COLOR },
  { key: "minorityInterest", label: "Socios de las controladas", color: "var(--ink-muted)" },
] as const;

/** Qué parte del valor es de cada uno. Con más caja que deuda no hay partes que dibujar. */
function ValueBar({ structure }: { structure: CapitalStructure }) {
  const { enterpriseValue: total, netDebt } = structure;
  if (total === null || total <= 0 || netDebt === null || netDebt <= 0) return null;
  const parts = SEGMENTS.map((s) => ({ ...s, pct: ((structure[s.key] ?? 0) / total) * 100 })).filter((p) => p.pct >= 0.5);
  if (parts.length < 2) return null;
  return (
    <div className="mb-3">
      <Legend items={parts.map(({ label, color, pct }) => ({ label: `${label}: ${formatPct(pct, 0)}`, color, mark: "bar" }))} />
      <div aria-hidden className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
        {parts.map(({ key, color, pct }) => (
          <span key={key} style={{ flexGrow: pct, backgroundColor: color }} />
        ))}
      </div>
    </div>
  );
}

export function CompanyValueCard({ structure, ccl, us, className }: ValuationProps) {
  const { base, price: perShare, priceCurrency, preferredEquity, sharesM, marketCap, debt, liquidity, minorityInterest, enterpriseValue, netDebt } = structure;
  const unit = unitOf(structure);
  const shares = sharesM === null ? null : `${formatNumberAR(sharesM, sharesM >= 100 ? 0 : 1)} millones de acciones`;
  const price = perShare === null || shares === null ? null : `${formatMoney(perShare, priceCurrency)} × ${shares}${base === "USD" && priceCurrency === "ARS" && ccl ? `, al CCL de ${priceText(ccl, "ARS")}` : ""}`;
  const minus = (value: number | null) => (value === null ? NO_DATA : `-${unit.text(value)}`);
  const rows = [
    { key: "cap", label: "Valor de mercado", hint: price, text: unit.text(marketCap), strong: false },
    { key: "deuda", label: "+ Deuda financiera", hint: `préstamos y ${us ? "bonos" : "ONs"}, corto y largo plazo`, text: unit.text(debt), strong: false },
    { key: "caja", label: "− Caja e inversiones corrientes", hint: null, text: minus(liquidity), strong: false },
    ...(minorityInterest === 0 ? [] : [{ key: "terceros", label: "+ Parte de los socios de las controladas", hint: "a valor de libros", text: unit.text(minorityInterest), strong: false }]),
    ...(preferredEquity ? [{ key: "preferidas", label: "+ Acciones preferidas", hint: "a valor de libros; cobran antes que la acción", text: unit.text(preferredEquity), strong: false }] : []),
    { key: "ev", label: "= Valor empresa", hint: base === "ARS" && enterpriseValue !== null && ccl ? `${moneyText(enterpriseValue / ccl, "USD")} al CCL` : null, text: unit.text(enterpriseValue), strong: true },
  ];
  return (
    <MacroCard id="ficha-valor" title="Cuánto vale la empresa" note={datesNote(structure, unit)} className={className}>
      <ValueBar structure={structure} />
      <DataTable
        caption="Del valor de mercado al valor empresa"
        rows={rows}
        rowKey={(r) => r.key}
        columns={[
          {
            key: "concepto",
            header: "Concepto",
            align: "left",
            cell: (r) => (
              <>
                <span className={r.strong ? "font-semibold" : undefined}>{r.label}</span>
                {r.hint && <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{r.hint}</span>}
              </>
            ),
          },
          { key: "importe", header: unit.short, className: "whitespace-nowrap", cell: (r) => <span className={r.strong ? "font-semibold" : undefined}>{r.text}</span> },
        ]}
      />
      <HowItWorks>
        {enterpriseValue !== null && netDebt !== null && netDebt < 0 && "Tiene más caja que deuda: por eso el valor empresa es menor que el de mercado. "}
        {basisText(structure)}
        {us?.sharesBasis === "promedio" && " La cantidad de acciones es el promedio del último trimestre: la empresa la publica abierta por clase."}
        {us?.longInvestments ? ` No descuenta ${moneyText(us.longInvestments, "USD")} de inversiones a más de un año.` : ""}
      </HowItWorks>
    </MacroCard>
  );
}

// ---------------------------------------------------------------------------
// Múltiplos
// ---------------------------------------------------------------------------

/** De dónde sale el EBITDA. Las que no publican un resultado operativo lo aclaran en su nota. */
function ebitdaText(us: UsAccounts | null | undefined, isRead: boolean): string {
  if (us && us.latest?.operatingResult == null) return "";
  return us || isRead ? "EBITDA: resultado operativo más depreciación y amortización. " : "EBITDA: el que informa la empresa. ";
}

/** El signo va pegado al segundo número: si no entran en un renglón, se corta antes. */
const over = (top: string, bottom: string) => `${top} ÷${NBSP}${bottom}`;

export function MultiplesCard({
  structure,
  isFinancial,
  ccl,
  us,
  isEbitdaRead = false,
  isComparable,
  onCompare,
  className,
}: ValuationProps & {
  isFinancial: boolean;
  /** El EBITDA sale del balance, no del que informa la empresa. */
  isEbitdaRead?: boolean;
  /** Está en la sección Fundamentales, con las demás argentinas. */
  isComparable: boolean;
  /** Dentro de la app cambia de sección; afuera, es un enlace. */
  onCompare?: () => void;
}) {
  const { multiples, filingUrl, closeISO, marketCap, sharesM, base } = structure;
  const { pe, pb, evEbitda, earningsYieldPct } = multiples;
  const unit = unitOf(structure);
  const account = ({ numerator, denominator }: Multiple) => (numerator === null || denominator === null ? null : over(unit.text(numerator), unit.text(denominator)));
  const rows = [
    { key: "pe", label: "P/E", what: "valor de mercado ÷ resultado de 12 meses de los accionistas", value: timesText(pe.value), account: account(pe), gap: pe.gap },
    ...(isFinancial ? [] : [{ key: "ev", label: "EV/EBITDA", what: "valor empresa ÷ EBITDA de 12 meses", value: timesText(evEbitda.value), account: account(evEbitda), gap: evEbitda.gap }]),
    { key: "pb", label: "P/B", what: "valor de mercado ÷ patrimonio de los accionistas", value: timesText(pb.value, 2), account: account(pb), gap: pb.gap },
    {
      key: "yield",
      label: "Rendimiento de ganancias",
      what: "resultado de 12 meses ÷ valor de mercado: el P/E al revés",
      value: formatPct(earningsYieldPct, 1).replace("—", NO_DATA),
      account: earningsYieldPct === null ? null : over(unit.text(pe.denominator), unit.text(pe.numerator)),
      gap: null,
    },
  ];
  return (
    <MacroCard id="ficha-multiplos" title="Múltiplos" note={datesNote(structure, unit)} className={className}>
      {isFinancial && (
        <p className="mb-2 text-[0.8125rem] text-[var(--ink-secondary)]">
          Valor de mercado: <span className="font-semibold tabular-nums text-[var(--ink-primary)]">{moneyText(marketCap, base)}</span>
          {base === "ARS" && marketCap !== null && ccl ? ` (${moneyText(marketCap / ccl, "USD")} al CCL)` : ""}
          {sharesM !== null && `, por ${formatNumberAR(sharesM, sharesM >= 100 ? 0 : 1)} millones de acciones`}.
        </p>
      )}
      <DataTable
        caption="Múltiplos de la acción, con la cuenta de cada uno"
        rows={rows}
        rowKey={(r) => r.key}
        columns={[
          {
            key: "multiplo",
            header: "Múltiplo",
            align: "left",
            cell: (r) => (
              <>
                <span className="font-semibold">{r.label}</span>
                <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{r.gap ? MULTIPLE_GAPS[r.gap] : r.what}</span>
              </>
            ),
          },
          { key: "cuenta", header: "Cuenta", className: "sm:whitespace-nowrap", cell: (r) => <span className="text-[var(--ink-secondary)]">{r.account ?? "—"}</span> },
          { key: "valor", header: "Valor", className: "whitespace-nowrap", cell: (r) => <span className="font-semibold">{r.gap ? "—" : r.value}</span> },
        ]}
      />
      <HowItWorks>
        {us?.notes.map((note) => `${note} `)}
        {isFinancial ? `${basisText(structure)} ` : `${ebitdaText(us, isEbitdaRead)}El valor empresa no descuenta lo que valen sus participaciones en empresas que no controla. `}
        <SourceLink href={filingUrl}>Balance al {formatDateAR(closeISO)}</SourceLink>
      </HowItWorks>
      {isComparable && <SectionLink section="fundamentales" onOpen={onCompare}>Comparar con las demás</SectionLink>}
    </MacroCard>
  );
}
