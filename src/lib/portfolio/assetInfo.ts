import assetInfoData from "@/data/portfolio/asset_info.json";
import corporateData from "@/data/corporate_bonds_catalog.json";
import provincialData from "@/data/provinciales_catalog.json";
import type { AssetClass, BookHolding } from "@/types/portfolio";
import type { CorporateBondItem, CorporatePaymentPlace } from "@/types/turbonos";

/** Quién emite un papel y a qué se dedica. */
export interface IssuerInfo {
  issuer: string;
  /** null: actividad sin verificar. */
  sector: string | null;
}

export interface CorporateInfo extends IssuerInfo {
  /** null: sin dato de dónde paga. */
  paysIn: CorporatePaymentPlace["where"];
}

export interface AssetInfo {
  name: string;
  sector: string | null;
  country: string | null;
}

export interface ProvincialInfo {
  issuer: string;
  /** null: sin verificar en el catálogo. */
  maturityDate: string | null;
  risk: "USD" | "FLOATING" | "DOLLAR_LINKED";
}

type AssetTable = Record<string, { name: string; sector?: string; country?: string }>;
const STOCKS: AssetTable = assetInfoData.stocks;
const CEDEARS: AssetTable = assetInfoData.cedears;

/** Nombre, sector y país de una acción o un CEDEAR. null si no está en la lista. */
export function assetInfo(assetClass: AssetClass, symbol: string): AssetInfo | null {
  const table = assetClass === "stock" ? STOCKS : assetClass === "cedear" ? CEDEARS : null;
  const row = table && Object.hasOwn(table, symbol) ? table[symbol] : null;
  return row ? { name: row.name, sector: row.sector ?? null, country: row.country ?? null } : null;
}

/** Los sectores de las ONs con el mismo nombre que los de las acciones: una ON y una acción de YPF van juntas. */
const CORPORATE_SECTOR: Record<string, string> = {
  Energía: "Energía",
  Utilities: "Servicios públicos",
  Telecom: "Comunicaciones",
  "Real Estate": "Inmobiliario",
  Materiales: "Materiales",
  Petroquímica: "Materiales",
  Infraestructura: "Industria",
  Agro: "Agro",
  Bancos: "Bancos y finanzas",
};

const CORPORATES = new Map<string, CorporateInfo>(
  (corporateData.bonds as readonly CorporateBondItem[]).map((b) => [
    b.ticker,
    { issuer: b.issuer, sector: CORPORATE_SECTOR[b.sector] ?? b.sector, paysIn: b.paymentPlace?.where ?? null },
  ])
);

/** Emisor, sector y lugar de pago de una ON, por su ticker en pesos. */
export const corporateInfo = (ticker: string): CorporateInfo | null => CORPORATES.get(ticker) ?? null;

/** El nombre con que la app conoce a la empresa detrás de un papel. null si no es de una empresa. */
export const companyOf = (h: Pick<BookHolding, "holdingClass" | "symbol" | "name">): string | null =>
  h.holdingClass === "on"
    ? (corporateInfo(h.symbol)?.issuer ?? null)
    : h.holdingClass === "stock" || h.holdingClass === "cedear"
      ? (assetInfo(h.holdingClass, h.symbol)?.name ?? h.name)
      : null;

interface ProvincialRow {
  ticker: string;
  tickerMEP?: string;
  tickerCCL?: string;
  name: string;
  province: string;
  maturityDate?: string;
}

const PROVINCIALS = new Map<string, ProvincialInfo>(
  (provincialData as readonly ProvincialRow[]).flatMap((b) => {
    const info: ProvincialInfo = {
      issuer: b.province === "CABA" ? "Ciudad de Buenos Aires" : `Provincia de ${b.province}`,
      maturityDate: b.maturityDate ?? null,
      // El catálogo guarda la moneda en que cotizan, no la del bono: eso lo dice el nombre.
      risk: /BADLAR|TAMAR/.test(b.name) ? "FLOATING" : /Linked/i.test(b.name) ? "DOLLAR_LINKED" : "USD",
    };
    return [b.ticker, b.tickerMEP, b.tickerCCL].flatMap((t): Array<[string, ProvincialInfo]> => (t ? [[t, info]] : []));
  })
);

/** Sirve para los que tienen flujos cargados, que entran como bonos, y para el resto, que llega como "otros" desde un archivo importado. */
export const provincialInfo = (symbol: string): ProvincialInfo | null => PROVINCIALS.get(symbol) ?? null;

export const ASSET_INFO_NOTE = "Sectores: clasificación propia de TURBONOS según la actividad principal de cada empresa.";
export const ASSET_INFO_AS_OF = assetInfoData._metadata.asOf;
