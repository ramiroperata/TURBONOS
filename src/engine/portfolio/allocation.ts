/**
 * Composición de la cartera: cada tenencia cae en un solo grupo de cada corte, y los grupos suman
 * el valor de la cartera.
 */
import { addMonths, format, parseISO } from "date-fns";
import { PROVINCIAL_SUBTYPE } from "@/lib/provincialBonds";
import type { AssetInfo, CorporateInfo, ProvincialInfo } from "@/lib/portfolio/assetInfo";
import type { AssetClass, BookHolding } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";
import { DOLLAR_LINK_MISSING, dollarLink } from "./dollarLink";

export type AllocationCut = "clase" | "sector" | "vencimiento" | "credito" | "moneda" | "dolar" | "emisor" | "grupo";

export const UNCLASSIFIED = "Sin clasificar";
export const NO_MATURITY = "Sin vencimiento";

/** Lo que hay que saber de cada papel para ubicarlo. */
export interface AllocationReference {
  todayISO: string;
  /** Bonos y ONs por ticker en pesos. */
  bonds: ReadonlyMap<string, Pick<BondCatalogItem, "type" | "law" | "subType">>;
  assets: (assetClass: AssetClass, symbol: string) => AssetInfo | null;
  corporates: (ticker: string) => CorporateInfo | null;
  provincials: (symbol: string) => ProvincialInfo | null;
  /** Grupo económico de una empresa, por su nombre. null: no comparte control con otra de la app. */
  groups?: (company: string) => string | null;
  /** Fondos que rescatan en el día. */
  moneyMarketFunds?: ReadonlySet<string>;
}

export type HoldingTags = Record<AllocationCut, string>;

const CREDIT = {
  pesos: "Tesoro en pesos",
  localLaw: "Tesoro en dólares, ley argentina",
  nyLaw: "Tesoro en dólares, ley Nueva York",
  bcra: "BCRA (BOPREAL)",
  provinces: "Provincias",
  corporate: "Empresas argentinas (ONs)",
  equity: "Acciones argentinas",
  foreign: "Exterior (CEDEARs)",
  funds: "Fondos",
  cash: "Efectivo",
} as const;

export const CREDIT_LABELS: readonly string[] = Object.values(CREDIT);
export const TREASURY_USD_CREDIT: ReadonlySet<string> = new Set([CREDIT.localLaw, CREDIT.nyLaw]);

const RISK_CURRENCY = {
  usd: "Dólares",
  fixed: "Pesos a tasa fija",
  floating: "Pesos a tasa variable",
  cer: "Ajustado por inflación",
  linked: "Ajustado por dólar oficial",
  dualCer: "Dual: inflación o TAMAR",
  dualLinked: "Dual: dólar oficial o TAMAR",
  equity: "Acciones argentinas",
  cash: "Pesos en efectivo y mercado de dinero",
  funds: "Fondos, sin dato de qué tienen",
} as const;

export const RISK_CURRENCY_LABELS: readonly string[] = Object.values(RISK_CURRENCY);

const BOND_CURRENCY: Record<BondCatalogItem["type"], string> = {
  FIXED: RISK_CURRENCY.fixed,
  TAMAR: RISK_CURRENCY.floating,
  CER: RISK_CURRENCY.cer,
  DOLLAR_LINKED: RISK_CURRENCY.linked,
  DUAL_CER_TAMAR: RISK_CURRENCY.dualCer,
  DUAL_TAMAR_DL: RISK_CURRENCY.dualLinked,
  HARD_DOLLAR: RISK_CURRENCY.usd,
  BOPREAL: RISK_CURRENCY.usd,
};

const PROVINCIAL_CURRENCY: Record<ProvincialInfo["risk"], string> = {
  USD: RISK_CURRENCY.usd,
  FLOATING: RISK_CURRENCY.floating,
  DOLLAR_LINKED: RISK_CURRENCY.linked,
};

const MATURITY_STEPS: ReadonlyArray<{ months: number; label: string }> = [
  { months: 3, label: "Hasta 3 meses" },
  { months: 12, label: "3 a 12 meses" },
  { months: 24, label: "1 a 2 años" },
  { months: 60, label: "2 a 5 años" },
  { months: 120, label: "5 a 10 años" },
];
const LONGEST = "Más de 10 años";
export const MATURITY_ORDER: readonly string[] = [...MATURITY_STEPS.map((s) => s.label), LONGEST, NO_MATURITY];

export function maturityBucket(maturityDate: string | null, todayISO: string): string {
  if (maturityDate === null) return NO_MATURITY;
  const today = parseISO(todayISO);
  const step = MATURITY_STEPS.find((s) => maturityDate <= format(addMonths(today, s.months), "yyyy-MM-dd"));
  return step?.label ?? LONGEST;
}

/** En qué grupo cae la tenencia en cada corte. */
export function holdingTags(h: BookHolding, ref: AllocationReference): HoldingTags {
  const tags = ownTags(h, ref);
  const isCompany = h.holdingClass === "on" || h.holdingClass === "stock" || h.holdingClass === "cedear";
  return { ...tags, dolar: dollarLink(h, ref)?.label ?? UNCLASSIFIED, grupo: (isCompany && ref.groups?.(tags.emisor)) || tags.emisor };
}

function ownTags(h: BookHolding, ref: AllocationReference): Omit<HoldingTags, "grupo" | "dolar"> {
  const vencimiento = maturityBucket(h.maturityDate, ref.todayISO);
  switch (h.holdingClass) {
    case "bond": {
      const bond = ref.bonds.get(h.symbol);
      const base = { clase: h.familyLabel, vencimiento };
      if (!bond) return { ...base, sector: UNCLASSIFIED, credito: UNCLASSIFIED, moneda: UNCLASSIFIED, emisor: h.name };
      const moneda = BOND_CURRENCY[bond.type];
      if (bond.subType === PROVINCIAL_SUBTYPE) {
        return { ...base, sector: "Provincias", credito: CREDIT.provinces, moneda, emisor: ref.provincials(h.symbol)?.issuer ?? h.name };
      }
      if (bond.type === "BOPREAL") return { ...base, sector: "BCRA", credito: CREDIT.bcra, moneda, emisor: "BCRA" };
      const credito = bond.type !== "HARD_DOLLAR" ? CREDIT.pesos : bond.law === "NY" ? CREDIT.nyLaw : CREDIT.localLaw;
      return { ...base, sector: "Tesoro Nacional", credito, moneda, emisor: "Tesoro Nacional" };
    }
    case "on": {
      const info = ref.corporates(h.symbol);
      return {
        clase: h.familyLabel,
        sector: info?.sector ?? UNCLASSIFIED,
        vencimiento,
        credito: CREDIT.corporate,
        moneda: RISK_CURRENCY.usd,
        emisor: info?.issuer ?? h.name,
      };
    }
    case "stock":
    case "cedear": {
      const info = ref.assets(h.holdingClass, h.symbol);
      const isStock = h.holdingClass === "stock";
      return {
        clase: h.familyLabel,
        sector: info?.sector ?? UNCLASSIFIED,
        vencimiento,
        credito: isStock ? CREDIT.equity : CREDIT.foreign,
        moneda: isStock ? RISK_CURRENCY.equity : RISK_CURRENCY.usd,
        emisor: info?.name ?? h.name,
      };
    }
    case "fci": {
      const isMoneyMarket = ref.moneyMarketFunds?.has(h.symbol) ?? false;
      return {
        clase: h.familyLabel,
        sector: "Fondos",
        vencimiento,
        credito: CREDIT.funds,
        moneda: h.currency === "USD" ? RISK_CURRENCY.usd : isMoneyMarket ? RISK_CURRENCY.cash : RISK_CURRENCY.funds,
        emisor: h.name,
      };
    }
    case "cash":
      return {
        clase: h.familyLabel,
        sector: "Efectivo",
        vencimiento,
        credito: CREDIT.cash,
        moneda: h.currency === "USD" ? RISK_CURRENCY.usd : RISK_CURRENCY.cash,
        emisor: h.currency === "USD" ? "Dólares en efectivo" : "Pesos en efectivo",
      };
    case "other": {
      const provincial = ref.provincials(h.symbol);
      if (!provincial) {
        return { clase: h.familyLabel, sector: UNCLASSIFIED, vencimiento, credito: UNCLASSIFIED, moneda: UNCLASSIFIED, emisor: h.name };
      }
      return {
        clase: "Provinciales",
        sector: "Provincias",
        vencimiento: provincial.maturityDate === null ? UNCLASSIFIED : maturityBucket(provincial.maturityDate, ref.todayISO),
        credito: CREDIT.provinces,
        moneda: PROVINCIAL_CURRENCY[provincial.risk],
        emisor: provincial.issuer,
      };
    }
  }
}

export interface TaggedHolding {
  holding: BookHolding;
  tags: HoldingTags;
}

/** Solo lo que tiene valor: un activo sin precio no puede pesar. */
export const tagHoldings = (holdings: readonly BookHolding[], ref: AllocationReference): TaggedHolding[] =>
  holdings.filter((h) => h.valueArs > 0).map((holding) => ({ holding, tags: holdingTags(holding, ref) }));

export interface AllocationBar {
  label: string;
  valueArs: number;
  valueUsd: number | null;
  weightPct: number;
  /** De mayor a menor. */
  members: BookHolding[];
}

/** De mayor a menor, con lo que no se pudo clasificar al final. Los vencimientos van por plazo. */
export function allocationBars(rows: readonly TaggedHolding[], cut: AllocationCut): AllocationBar[] {
  const total = rows.reduce((s, r) => s + r.holding.valueArs, 0);
  const groups = new Map<string, BookHolding[]>();
  for (const { holding, tags } of rows) groups.set(tags[cut], [...(groups.get(tags[cut]) ?? []), holding]);
  const bars = [...groups].map(([label, members]): AllocationBar => {
    const valueArs = members.reduce((s, h) => s + h.valueArs, 0);
    const hasAllUsd = members.every((h) => h.valueUsd !== null);
    return {
      label,
      valueArs,
      valueUsd: hasAllUsd ? members.reduce((s, h) => s + (h.valueUsd ?? 0), 0) : null,
      weightPct: total > 0 ? (valueArs / total) * 100 : 0,
      members: [...members].sort((a, b) => b.valueArs - a.valueArs),
    };
  });
  const last = (label: string) => (label === UNCLASSIFIED ? 2 : cut === "dolar" && DOLLAR_LINK_MISSING.has(label) ? 1 : 0);
  const order = (label: string) => (cut === "vencimiento" ? MATURITY_ORDER.indexOf(label) : 0);
  return bars.sort((a, b) => last(a.label) - last(b.label) || order(a.label) - order(b.label) || b.valueArs - a.valueArs);
}

export interface ConcentrationItem {
  label: string;
  valueArs: number;
  /** Sobre toda la cartera, efectivo incluido. */
  weightPct: number;
}

export interface Concentration {
  /** Los cinco activos más grandes, con las especies de un mismo bono juntas. */
  top: ConcentrationItem[];
  topWeightPct: number;
  /** El emisor que más pesa. Sin fondos ni ETF, que ya reparten entre muchos. */
  topIssuer: ConcentrationItem | null;
  /** Lo mismo, sumando las empresas de un mismo grupo económico. */
  topGroup: ConcentrationItem | null;
  /** 1/Σw² con los pesos sobre lo invertido: a cuántas posiciones iguales equivale. null sin inversiones. */
  effectivePositions: number | null;
  positions: number;
}

const TOP_COUNT = 5;

/** Concentración. El efectivo no cuenta como posición. */
export function concentration(rows: readonly TaggedHolding[]): Concentration {
  const total = rows.reduce((s, r) => s + r.holding.valueArs, 0);
  const invested = rows.filter((r) => r.holding.holdingClass !== "cash");
  const sumBy = (list: readonly TaggedHolding[], label: (r: TaggedHolding) => string): ConcentrationItem[] => {
    const values = new Map<string, number>();
    for (const r of list) values.set(label(r), (values.get(label(r)) ?? 0) + r.holding.valueArs);
    return [...values]
      .map(([name, valueArs]) => ({ label: name, valueArs, weightPct: total > 0 ? (valueArs / total) * 100 : 0 }))
      .sort((a, b) => b.valueArs - a.valueArs);
  };
  const positions = sumBy(invested, (r) => r.holding.symbol);
  const investedArs = positions.reduce((s, p) => s + p.valueArs, 0);
  const squares = positions.reduce((s, p) => s + p.valueArs ** 2, 0);
  const top = positions.slice(0, TOP_COUNT);
  const single = invested.filter((r) => r.holding.holdingClass !== "fci" && !r.tags.sector.startsWith("ETF"));
  return {
    top,
    topWeightPct: top.reduce((s, p) => s + p.weightPct, 0),
    topIssuer: sumBy(single, (r) => r.tags.emisor)[0] ?? null,
    topGroup: sumBy(single, (r) => r.tags.grupo)[0] ?? null,
    effectivePositions: squares > 0 ? investedArs ** 2 / squares : null,
    positions: positions.length,
  };
}

export interface CrossTable {
  columns: string[];
  rows: Array<{ label: string; /** Peso sobre la cartera, en %. null: no hay nada. */ cells: Array<number | null>; totalPct: number }>;
  columnTotals: number[];
}

/** Cruce de dos cortes, en % de la cartera. */
export function crossTable(rows: readonly TaggedHolding[], rowCut: AllocationCut, columnCut: AllocationCut): CrossTable {
  const columns = allocationBars(rows, columnCut);
  const total = rows.reduce((s, r) => s + r.holding.valueArs, 0);
  const values = new Map<string, number>();
  const cellKey = (row: string, column: string) => `${row}\n${column}`;
  for (const { holding, tags } of rows) {
    const key = cellKey(tags[rowCut], tags[columnCut]);
    values.set(key, (values.get(key) ?? 0) + holding.valueArs);
  }
  return {
    columns: columns.map((c) => c.label),
    columnTotals: columns.map((c) => c.weightPct),
    rows: allocationBars(rows, rowCut).map((r) => ({
      label: r.label,
      totalPct: r.weightPct,
      cells: columns.map((c) => {
        const value = values.get(cellKey(r.label, c.label));
        return value === undefined || total <= 0 ? null : (value / total) * 100;
      }),
    })),
  };
}
