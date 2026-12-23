import type { BondValuation, PortfolioHoldingValuation } from "@/types/turbonos";

function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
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
export function buildPortfolioCsv(analytics: { holdings: PortfolioHoldingValuation[] }): string {
  const headers = [
    "Ticker",
    "Nombre",
    "Familia",
    "Especie",
    "Moneda",
    "Nominales_VN",
    "Precio_c100",
    "Valor_ARS",
    "Valor_USD_MEP",
    "Peso_Pct",
    "MD",
    "DV01_ARS",
    "TIR_Nativa_Pct",
    "Tipo_TIR",
    "Costo_ARS",
    "PnL_ARS",
    "PnL_Pct",
  ];

  const lines = [headers.join(",")];
  for (const h of analytics.holdings) {
    lines.push(
      [
        escapeCsvCell(h.position.ticker),
        escapeCsvCell(h.bondName),
        escapeCsvCell(h.familyLabel),
        escapeCsvCell(h.position.species.toUpperCase()),
        escapeCsvCell(h.currency),
        escapeCsvCell(h.position.nominalVN),
        escapeCsvCell(toFixedOrEmpty(h.pricePer100, 4)),
        escapeCsvCell(toFixedOrEmpty(h.marketValueArs, 2)),
        escapeCsvCell(toFixedOrEmpty(h.marketValueUsd, 2)),
        escapeCsvCell(toFixedOrEmpty(h.weightPct, 2)),
        escapeCsvCell(toFixedOrEmpty(h.modifiedDuration, 3)),
        escapeCsvCell(toFixedOrEmpty(h.dv01Ars, 2)),
        escapeCsvCell(toFixedOrEmpty(h.nativeYieldPct, 2)),
        escapeCsvCell(h.nativeYieldLabel),
        escapeCsvCell(toFixedOrEmpty(h.costValueArs, 2)),
        escapeCsvCell(toFixedOrEmpty(h.unrealizedPnlArs, 2)),
        escapeCsvCell(toFixedOrEmpty(h.unrealizedPnlPct, 2)),
      ].join(",")
    );
  }

  return `\uFEFF${lines.join("\r\n")}`;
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
