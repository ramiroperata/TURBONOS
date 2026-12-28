import { isTotalKnown } from "@/engine/portfolio/book";
import type { PortfolioBook } from "@/types/portfolio";
import type { BondValuation } from "@/types/turbonos";

function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  let str = String(value);
  // Una planilla ejecuta como fórmula un texto que empieza así, y un nombre puede venir de un archivo ajeno.
  if (/^[=+\-@\t\r]/.test(str) && !/^[+-]?\d+(\.\d+)?$/.test(str)) str = `'${str}`;
  if (/[",\r\n;]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toFixedOrEmpty(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  return value.toFixed(digits);
}

export function buildValuationsCsv(valuations: BondValuation[]): string {
  const headers = [
    "Ticker",
    "Especie",
    "Tipo",
    "Moneda",
    "Vencimiento",
    "Dias",
    "Bid",
    "Ask",
    "Mid",
    "SpreadPct",
    "MD",
    "DV01",
    "TIR_TEA_Pct",
    "TIR_Real_Pct",
    "TIR_DL_Pct",
    "Paridad_Pct",
    "VP_DCF",
    "LongEdge_Pct",
    "ShortEdge_Pct",
    "Edge_pb",
    "Capa",
    "Tasa_Hasta",
  ];

  const lines = [headers.join(",")];
  for (const v of valuations) {
    lines.push(
      [
        escapeCsvCell(v.bond.ticker),
        escapeCsvCell(v.quoteTicker),
        escapeCsvCell(v.bond.type),
        escapeCsvCell(v.displayCurrency),
        escapeCsvCell(v.bond.maturityDate),
        escapeCsvCell(v.daysToMaturity),
        escapeCsvCell(toFixedOrEmpty(v.quote?.bid, 4)),
        escapeCsvCell(toFixedOrEmpty(v.quote?.ask, 4)),
        escapeCsvCell(toFixedOrEmpty(v.quote?.mid, 4)),
        escapeCsvCell(toFixedOrEmpty(v.bidAskSpreadPct, 2)),
        escapeCsvCell(toFixedOrEmpty(v.modifiedDuration, 3)),
        escapeCsvCell(toFixedOrEmpty(v.dv01, 5)),
        escapeCsvCell(toFixedOrEmpty(v.impliedTEA, 2)),
        escapeCsvCell(toFixedOrEmpty(v.realTIR, 2)),
        escapeCsvCell(toFixedOrEmpty(v.usdOfficialTIR, 2)),
        escapeCsvCell(toFixedOrEmpty(v.parityPct, 2)),
        escapeCsvCell(toFixedOrEmpty(v.presentValue, 4)),
        escapeCsvCell(toFixedOrEmpty(v.longEdgePct, 2)),
        escapeCsvCell(toFixedOrEmpty(v.shortEdgePct, 2)),
        escapeCsvCell(toFixedOrEmpty(v.edgeBps, 0)),
        escapeCsvCell(v.source),
        escapeCsvCell(v.putHorizon ? `put ${v.putHorizon.date}` : "vencimiento"),
      ].join(",")
    );
  }

  return `\uFEFF${lines.join("\r\n")}`;
}

/** Acepta el libro de operaciones (ledger) o el análisis legacy: ambos exponen holdings. */
/** Las tenencias de la cartera, una por fila. Los números van con punto decimal, para Excel y Python. */
export function buildBookCsv(book: Pick<PortfolioBook, "holdings">): string {
  const headers = [
    "Activo",
    "Nombre",
    "Tipo",
    "Especie",
    "Moneda",
    "Cantidad",
    "Precio",
    "Precio_cada",
    "Origen_precio",
    "Fecha_precio",
    "Valor_ARS",
    "Valor_USD_MEP",
    "Peso_Pct",
    "Var_dia_Pct",
    "Costo_unitario",
    "Costo_ARS",
    "Costo_USD",
    "PnL_ARS",
    "PnL_ARS_Pct",
    "PnL_USD",
    "PnL_USD_Pct",
    "Primera_compra",
    "Vencimiento",
    "MD",
    "DV01_USD",
    "Tasa_Pct",
    "Tipo_tasa",
  ];
  const source = { live: "cotizacion", file: "cargado", missing: "sin_precio" } as const;
  const isKnown = isTotalKnown(book);
  const lines = book.holdings.map((h) =>
    [
      h.symbol,
      h.name,
      h.familyLabel,
      h.species?.toUpperCase(),
      h.currency,
      h.quantity,
      toFixedOrEmpty(h.price, 4),
      h.priceUnit,
      source[h.priceSource],
      h.priceDate,
      toFixedOrEmpty(h.valueArs, 2),
      toFixedOrEmpty(h.valueUsd, 2),
      toFixedOrEmpty(isKnown ? h.weightPct : null, 2),
      toFixedOrEmpty(h.dayChangePct, 2),
      toFixedOrEmpty(h.avgCost, 4),
      toFixedOrEmpty(h.costArs, 2),
      toFixedOrEmpty(h.costUsd, 2),
      toFixedOrEmpty(h.pnlArs, 2),
      toFixedOrEmpty(h.pnlArsPct, 2),
      toFixedOrEmpty(h.pnlUsd, 2),
      toFixedOrEmpty(h.pnlUsdPct, 2),
      h.firstBuyDate,
      h.maturityDate,
      toFixedOrEmpty(h.modifiedDuration, 3),
      toFixedOrEmpty(h.dv01Usd, 4),
      toFixedOrEmpty(h.yieldPct, 2),
      h.yieldLabel,
    ]
      .map(escapeCsvCell)
      .join(",")
  );
  return `\uFEFF${[headers.join(","), ...lines].join("\r\n")}`;
}

export function triggerCsvDownload(filename: string, csvContent: string): void {
  triggerBlobDownload(filename, new Blob([csvContent], { type: "text/csv;charset=utf-8;" }));
}

export function triggerBlobDownload(filename: string, blob: Blob): void {
  if (typeof window === "undefined") return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
