/**
 * Activos y carteras para arrancar en Investigación. Es una lista elegida a mano, sin precios: los datos
 * salen siempre de la fuente. Cualquier otro papel que cotice en dólares se agrega por su símbolo.
 */
import type { ResearchAssetId } from "@/types/research";

export const RESEARCH_CATEGORIES = [
  { id: "global", label: "ETFs globales" },
  { id: "sector", label: "Sectores de EE.UU." },
  { id: "fixed_income", label: "Renta fija y caja" },
  { id: "commodity", label: "Materias primas" },
  { id: "mega_cap", label: "Grandes empresas" },
  { id: "ar_adr", label: "Argentina en Nueva York" },
  { id: "ar_bond", label: "Bonos y ONs argentinos" },
] as const;

export type ResearchCategory = (typeof RESEARCH_CATEGORIES)[number]["id"];

export interface ResearchPresetAsset {
  id: ResearchAssetId;
  symbol: string;
  name: string;
  category: ResearchCategory;
}

const yahoo = (category: ResearchCategory, assets: Record<string, string>): ResearchPresetAsset[] =>
  Object.entries(assets).map(([symbol, name]) => ({ id: `yahoo:${symbol}`, symbol, name, category }));

const bonds = (assets: Record<string, string>): ResearchPresetAsset[] =>
  Object.entries(assets).map(([symbol, name]) => ({ id: `turbonos:bonds:${symbol}`, symbol, name, category: "ar_bond" }));

export const RESEARCH_ASSETS: readonly ResearchPresetAsset[] = [
  ...yahoo("global", {
    SPY: "S&P 500",
    QQQ: "Nasdaq 100",
    IWM: "Empresas chicas de EE.UU. (Russell 2000)",
    VTI: "Todo EE.UU.",
    VT: "Todo el mundo",
    VXUS: "Mundo sin EE.UU.",
    EFA: "Desarrollados sin EE.UU. ni Canadá",
    VGK: "Europa",
    EEM: "Emergentes",
    EWZ: "Brasil",
  }),
  ...yahoo("sector", {
    XLK: "Tecnología",
    XLC: "Comunicaciones",
    XLF: "Financieras",
    XLE: "Energía",
    XLV: "Salud",
    XLI: "Industria",
    XLY: "Consumo discrecional",
    XLP: "Consumo básico",
    XLU: "Servicios públicos",
    XLB: "Materiales",
    XLRE: "Inmobiliarias",
  }),
  ...yahoo("fixed_income", {
    BIL: "Letras del Tesoro de 1 a 3 meses",
    SHY: "Tesoro de 1 a 3 años",
    IEF: "Tesoro de 7 a 10 años",
    TLT: "Tesoro de más de 20 años",
    TIP: "Tesoro ajustado por inflación",
    AGG: "Bonos de EE.UU.",
    BND: "Bonos de EE.UU. (Vanguard)",
    BNDX: "Bonos del resto del mundo",
    LQD: "Empresas con grado de inversión",
    HYG: "Empresas de alto rendimiento",
    EMB: "Soberanos emergentes en dólares",
  }),
  ...yahoo("commodity", {
    GLD: "Oro",
    SLV: "Plata",
    DBC: "Canasta de materias primas",
    USO: "Petróleo WTI",
  }),
  ...yahoo("mega_cap", {
    AAPL: "Apple",
    MSFT: "Microsoft",
    NVDA: "NVIDIA",
    GOOGL: "Alphabet",
    AMZN: "Amazon",
    META: "Meta",
    TSLA: "Tesla",
    "BRK-B": "Berkshire Hathaway",
    JPM: "JPMorgan",
    KO: "Coca-Cola",
  }),
  ...yahoo("ar_adr", {
    GGAL: "Grupo Galicia",
    BMA: "Banco Macro",
    YPF: "YPF",
    PAM: "Pampa Energía",
    TGS: "Transportadora de Gas del Sur",
    CEPU: "Central Puerto",
    VIST: "Vista Energy",
    TEO: "Telecom Argentina",
    LOMA: "Loma Negra",
    MELI: "MercadoLibre",
  }),
  ...bonds({
    AL30D: "Bonar 2030",
    GD30D: "Global 2030",
    AL35D: "Bonar 2035",
    GD35D: "Global 2035",
    AE38D: "Bonar 2038",
    GD41D: "Global 2041",
    YMCXD: "ON YPF 2031",
    TLCMD: "ON Telecom 2031",
    MGCMD: "ON Pampa Energía 2031",
  }),
];

const BY_ID: ReadonlyMap<string, ResearchPresetAsset> = new Map(RESEARCH_ASSETS.map((a) => [a.id, a]));
export const presetAsset = (id: string): ResearchPresetAsset | null => BY_ID.get(id) ?? null;

export const DEFAULT_BENCHMARK: ResearchAssetId = "yahoo:SPY";

export interface ResearchPortfolioPreset {
  id: string;
  name: string;
  /** Suman 1. */
  weights: Record<string, number>;
}

export const RESEARCH_PORTFOLIOS: readonly ResearchPortfolioPreset[] = [
  { id: "60-40", name: "60/40", weights: { "yahoo:SPY": 0.6, "yahoo:AGG": 0.4 } },
  {
    id: "all-weather",
    name: "All Weather",
    weights: { "yahoo:VTI": 0.3, "yahoo:TLT": 0.4, "yahoo:IEF": 0.15, "yahoo:GLD": 0.075, "yahoo:DBC": 0.075 },
  },
  { id: "bogleheads-3", name: "Bogleheads 3 Fondos", weights: { "yahoo:VTI": 0.5, "yahoo:VXUS": 0.3, "yahoo:BND": 0.2 } },
  {
    id: "global-argentina",
    name: "Global + Argentina",
    weights: { "yahoo:VT": 0.5, "yahoo:AGG": 0.2, "yahoo:GLD": 0.1, "turbonos:bonds:GD35D": 0.1, "yahoo:YPF": 0.1 },
  },
];
