import { SPECIES_NAME } from "@/engine/yieldDisplay";
import type { PortfolioHealthReport } from "@/engine/portfolio/health";
import { allocationBars, type AllocationCut, type TaggedHolding } from "@/engine/portfolio/allocation";
import { compareTargets, type TargetStatus } from "@/engine/portfolio/targets";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import { unsummedPaymentsText } from "@/lib/portfolio/unsummedPayments";
import type { TargetPlan } from "@/lib/portfolio/targetsStorage";
import type { BookHolding, PortfolioBook } from "@/types/portfolio";

/**
 * El informe de la cartera como tablas, sin formato: la planilla y el PDF salen de acá y dicen lo mismo.
 * Lleva siempre la fecha de los precios y qué parte del valor tiene precio de mercado.
 */

export type CellKind = "text" | "ars" | "usd" | "number" | "pct" | "date";
/** null es un dato que falta; "" es que no corresponde. */
export type CellValue = string | number | null;
export interface ReportColumn {
  header: string;
  kind: CellKind;
  /** Solo en la planilla: en la hoja impresa no entra. */
  isSheetOnly?: boolean;
}
export interface ReportSection {
  name: string;
  note?: string;
  columns: ReportColumn[];
  rows: CellValue[][];
}
export interface ReportFact {
  label: string;
  kind: CellKind;
  value: CellValue;
}
export interface PortfolioReport {
  title: string;
  dateISO: string;
  facts: ReportFact[];
  /** Lo que hay que saber antes de usar los números. */
  warnings: string[];
  sections: ReportSection[];
}

export const NO_DATA = "sin dato";

export interface PortfolioReportInput {
  portfolioName: string;
  /** null: todas las cuentas. */
  accountName: string | null;
  book: PortfolioBook;
  /** El total en pesos. null si no se puede saber. */
  totalArs: number | null;
  /** null: no se puede medir. */
  coveragePct: number | null;
  health: PortfolioHealthReport;
  isInvestedOnly: boolean;
  rows: readonly TaggedHolding[];
  plan: TargetPlan;
}

const CUT_NAME: Record<AllocationCut, string> = {
  clase: "Clase",
  sector: "Sector",
  vencimiento: "Vencimiento",
  credito: "Crédito",
  moneda: "Moneda",
  dolar: "Dólar",
  emisor: "Emisor",
  grupo: "Grupo económico",
};
const CUTS = Object.keys(CUT_NAME) as AllocationCut[];
/** En papel van los cortes cortos; por sector, emisor y grupo están en la planilla. */
const PRINTED_CUTS: ReadonlySet<AllocationCut> = new Set(["clase", "moneda", "vencimiento", "credito"]);

export const TARGET_STATUS: Record<TargetStatus, string> = {
  in_range: "En rango",
  over: "Por encima",
  under: "Por debajo",
  no_target: "Sin objetivo",
};

function holdingRow(h: BookHolding, isTotalKnown: boolean): CellValue[] {
  const isCash = h.holdingClass === "cash";
  const isValued = isCash || (h.price !== null && !h.missingLiveFx);
  const value = <T extends number | null>(v: T) => (isValued ? v : null);
  const result = (v: number | null) => (isCash ? "" : v);
  const priceDate = isCash ? "" : h.priceEstimatedFrom ? `Estimado con la especie ${SPECIES_NAME[h.priceEstimatedFrom]}` : h.priceSource === "live" ? "Cotización" : h.priceDate ? formatDateAR(h.priceDate) : h.priceSource === "file" ? "Cargado a mano" : null;
  return [
    h.symbol,
    h.name,
    h.familyLabel,
    h.species === "mep" ? "D (MEP)" : h.species === "ccl" ? "C (cable)" : h.species === null ? "" : "Pesos",
    h.quantity,
    isCash ? "" : h.price,
    h.currency === "USD" ? "USD" : "ARS",
    priceDate,
    value(h.valueArs),
    value(h.valueUsd),
    value(isTotalKnown ? h.weightPct : null),
    result(h.costArs),
    result(h.pnlArs),
    result(h.pnlArsPct),
    result(h.pnlUsd),
    h.maturityDate ?? "",
  ];
}

const HOLDING_COLUMNS: ReportColumn[] = [
  { header: "Activo", kind: "text" },
  { header: "Nombre", kind: "text", isSheetOnly: true },
  { header: "Clase", kind: "text" },
  { header: "Especie", kind: "text", isSheetOnly: true },
  { header: "Cantidad", kind: "number" },
  { header: "Precio", kind: "number" },
  { header: "Moneda", kind: "text" },
  { header: "Origen del precio", kind: "text", isSheetOnly: true },
  { header: "Valor en pesos", kind: "ars" },
  { header: "Valor en USD MEP", kind: "usd" },
  { header: "Peso", kind: "pct" },
  { header: "Costo en pesos", kind: "ars", isSheetOnly: true },
  { header: "Resultado en pesos", kind: "ars" },
  { header: "Resultado en pesos, %", kind: "pct", isSheetOnly: true },
  { header: "Resultado en USD MEP", kind: "usd", isSheetOnly: true },
  { header: "Vencimiento o put", kind: "date", isSheetOnly: true },
];

export function buildPortfolioReport(input: PortfolioReportInput): PortfolioReport {
  const { book, rows, plan, health } = input;
  const hasCost = book.investedArs > 0 || book.cashResult.ars !== 0 || book.cashResult.usd !== 0;
  const facts: ReportFact[] = [
    { label: "Fecha de corte", kind: "date", value: book.dateISO },
    { label: "Cuenta", kind: "text", value: input.accountName ?? "Todas" },
    { label: "Patrimonio en pesos", kind: "ars", value: input.totalArs },
    { label: "Patrimonio en USD MEP", kind: "usd", value: input.totalArs === null ? null : book.totalUsd },
    { label: "Valor con precio de mercado", kind: "pct", value: input.coveragePct },
    // La cobertura es sobre lo que se pudo valuar: lo que no tiene precio se nombra aparte.
    { label: "Activos sin precio", kind: "text", value: [...new Set([...book.withoutPrice, ...book.withoutFx])].join(", ") || "Ninguno" },
    { label: "Resultado en pesos", kind: "ars", value: hasCost ? book.totalPnlArs : null },
    { label: "Resultado en USD MEP", kind: "usd", value: hasCost ? book.totalPnlUsd : null },
    ...(book.cashResult.ars !== 0 || book.cashResult.usd !== 0
      ? [{ label: "De eso, gastos, impuestos e intereses de la caja, en pesos", kind: "ars" as const, value: book.cashResult.ars }]
      : []),
    { label: "Dólar MEP", kind: "number", value: book.fx.mep },
    { label: "Dólar CCL", kind: "number", value: book.fx.ccl },
  ];

  // Si el navegador guarda la cartera es un tema de la app, no de los números.
  const warnings = health.indicators.filter((i) => i.severity !== "ok" && i.id !== "local_persistence_backup").map((i) => `${i.label}: ${i.summary}`);
  if (input.isInvestedOnly) warnings.unshift("Retorno sobre capital invertido (sin caja): el patrimonio no incluye el efectivo.");

  const unsummed = unsummedPaymentsText(book.ledger.pendingIndexCashflows);
  if (unsummed) warnings.unshift(`${unsummed} ${input.isInvestedOnly ? "El resultado da" : "La caja y el resultado dan"} de menos.`);

  // Sin el total no hay pesos: un porcentaje sobre una parte engaña.
  const isKnown = input.totalArs !== null;
  if (!isKnown) warnings.unshift("Falta un precio o un dólar para saber el total: los pesos quedan sin dato y no se comparan los objetivos.");
  const sections: ReportSection[] = [
    { name: "Tenencias", note: "Cantidad en VN y precio cada 100 en bonos y ONs.", columns: HOLDING_COLUMNS, rows: book.holdings.map((h) => holdingRow(h, isKnown)) },
  ];

  const weightNote = book.holdings.some((h) => h.valueArs < 0) ? "Sobre lo que se tiene, sin restar la caja negativa." : undefined;
  for (const cut of CUTS) {
    const weights = plan.cuts[cut];
    if (!weights || !isKnown) continue;
    const { rows: compared, assignedPct } = compareTargets(allocationBars(rows, cut), weights, plan.tolerancePp, book.fx.mep);
    sections.push({
      name: `Objetivos por ${CUT_NAME[cut].toLowerCase()}`,
      note: [
        `En rango: hasta ${formatNumberAR(plan.tolerancePp, 0)} puntos de diferencia. Los objetivos suman ${formatPct(assignedPct, 1)}. No incluye costos.`,
        weightNote,
      ]
        .filter(Boolean)
        .join(" "),
      columns: [
        { header: "Grupo", kind: "text" },
        { header: "Hoy", kind: "pct" },
        { header: "Objetivo", kind: "pct" },
        { header: "Diferencia, en puntos", kind: "number" },
        { header: "Para llegar, en pesos", kind: "ars" },
        { header: "Para llegar, en USD MEP", kind: "usd" },
        { header: "Estado", kind: "text" },
      ],
      rows: compared.map((r) => [
        r.label,
        r.currentPct,
        r.targetPct ?? "",
        r.gapPp ?? "",
        r.moveArs ?? "",
        r.status === "no_target" ? "" : r.moveUsd,
        TARGET_STATUS[r.status],
      ]),
    });
  }

  if (rows.length > 0) {
    for (const cut of CUTS) {
      sections.push({
        name: `Por ${CUT_NAME[cut].toLowerCase()}`,
        note: weightNote,
        columns: [
          { header: CUT_NAME[cut], kind: "text", isSheetOnly: !PRINTED_CUTS.has(cut) },
          { header: "Valor en pesos", kind: "ars", isSheetOnly: !PRINTED_CUTS.has(cut) },
          { header: "Valor en USD MEP", kind: "usd", isSheetOnly: !PRINTED_CUTS.has(cut) },
          { header: "Peso", kind: "pct", isSheetOnly: !PRINTED_CUTS.has(cut) },
        ],
        rows: allocationBars(rows, cut).map((b) => [b.label, b.valueArs, b.valueUsd, isKnown ? b.weightPct : null]),
      });
    }
  }

  return { title: `Cartera ${input.portfolioName}`, dateISO: book.dateISO, facts, warnings, sections };
}

/** Un valor como se lee en papel. */
export function cellText(value: CellValue, kind: CellKind): string {
  if (value === null) return NO_DATA;
  if (typeof value === "string") return kind === "date" && value !== "" ? formatDateAR(value) : value;
  switch (kind) {
    case "pct":
      return formatPct(value, 1);
    case "ars":
      return formatNumberAR(value, 0);
    case "usd":
      return formatNumberAR(value, 0);
    default:
      return formatNumberAR(value, Number.isInteger(value) ? 0 : 2);
  }
}

/** Lo que entra en una hoja: sin las columnas de la planilla ni las tablas que quedan vacías. */
export const printableSections = (report: PortfolioReport): ReportSection[] =>
  report.sections.flatMap((s) => {
    const kept = s.columns.flatMap((c, i) => (c.isSheetOnly ? [] : [i]));
    return kept.length === 0 ? [] : [{ ...s, columns: kept.map((i) => s.columns[i]), rows: s.rows.map((r) => kept.map((i) => r[i])) }];
  });

export const reportFileName = (report: PortfolioReport): string =>
  `turbonos-${report.title.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, " ").trim().replaceAll(" ", "-")}-${report.dateISO}`;
