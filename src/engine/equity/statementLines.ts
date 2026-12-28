/**
 * Los renglones de los estados contables, con su orden y su nombre en pantalla. Hay tres formularios: el de una empresa
 * y el de un banco en la CNV, y el de una empresa de EE.UU. en la SEC.
 *
 * Los importes van con el signo del balance: los costos, en negativo.
 */

/** Lo que trae la planilla de la CNV además de lo que ya se guarda en `IssuerFiling` y `EquityFiling`. En millones. */
export type StatementLines = Partial<
  Record<
    // Resultados de una empresa
    | "costOfSales"
    | "grossProfit"
    | "adminExpenses"
    | "sellingExpenses"
    | "otherOperating"
    | "depreciationExpense"
    | "financeIncome"
    | "financeExpense"
    | "recpam"
    | "otherFinancial"
    | "pretaxResult"
    | "incomeTax"
    // Resultados de un banco
    | "interestExpense"
    | "feeIncome"
    | "feeExpense"
    | "loanLosses"
    | "otherBanking"
    | "netOperatingIncome"
    | "personnel"
    | "otherExpenses"
    | "associatesResult"
    // Balance de una empresa
    | "receivables"
    | "inventories"
    | "otherCurrentAssets"
    | "currentAssets"
    | "fixedAssets"
    | "intangibles"
    | "longInvestments"
    | "longReceivables"
    | "otherLongAssets"
    | "longAssets"
    | "currentLiabilities"
    | "longLiabilities"
    // Balance de un banco
    | "securities"
    | "loans"
    | "reposAndOtherSecurities"
    | "otherBankAssets"
    | "deposits"
    | "bondsIssued"
    | "otherBankLiabilities"
    // Ajuste por inflación del capital. No se muestra: dice si un aumento de capital fue una capitalización.
    | "capitalAdjustment",
    number
  >
>;

export type StatementTemplate = "empresa" | "banco" | "sec";
export type StatementSection = "resultados" | "balance" | "flujo";

/** Los renglones que no están en `StatementLines`: salen de lo que ya se guardaba o de una resta entre dos. */
type OtherLine =
  | "revenue"
  | "operatingResult"
  | "ebitda"
  | "discontinued"
  | "netIncome"
  | "netIncomeOwners"
  | "cash"
  | "investments"
  | "assets"
  | "debtShort"
  | "otherCurrentLiabilities"
  | "debtLong"
  | "otherLongLiabilities"
  | "liabilities"
  | "equity"
  | "equityOwners"
  | "minorityInterest"
  | "operatingCashFlow"
  | "investingCashFlow"
  | "financingCashFlow"
  | "dividendsPaid"
  | "shareRepurchases"
  | "preferredEquity"
  | "capex"
  | "interestInFinancing"
  | "freeCashFlow";
export type LineKey = keyof StatementLines | OtherLine;

export interface LineSpec {
  key: LineKey;
  label: string;
  /** Subtotal o total: va resaltado. */
  isTotal?: true;
}

const line = (key: LineKey, label: string): LineSpec => ({ key, label });
const total = (key: LineKey, label: string): LineSpec => ({ key, label, isTotal: true });

const EQUITY_LINES = [line("equityOwners", "De los accionistas"), line("minorityInterest", "De terceros en controladas"), total("equity", "Patrimonio")];
const CASH_FLOW = [line("operatingCashFlow", "Operaciones"), line("investingCashFlow", "Inversión"), line("financingCashFlow", "Financiación")];
/** Lo que invierte ya está adentro del flujo de inversión: acá va aparte, para restarlo del operativo. */
const FREE_CASH_FLOW = [
  line("capex", "Compra de bienes de uso e intangibles"),
  line("interestInFinancing", "Intereses pagados que van en financiación"),
  total("freeCashFlow", "Flujo de caja libre"),
];

export const STATEMENT_LINES: Readonly<Record<StatementTemplate, Readonly<Record<StatementSection, readonly LineSpec[]>>>> = {
  empresa: {
    resultados: [
      total("revenue", "Ventas"),
      line("costOfSales", "Costo de ventas"),
      total("grossProfit", "Resultado bruto"),
      line("adminExpenses", "Gastos de administración"),
      line("sellingExpenses", "Gastos de comercialización"),
      line("depreciationExpense", "Depreciaciones y amortizaciones"),
      line("otherOperating", "Otros ingresos y egresos operativos"),
      total("operatingResult", "Resultado operativo"),
      line("financeIncome", "Ingresos financieros"),
      line("financeExpense", "Costos financieros"),
      line("recpam", "RECPAM"),
      line("otherFinancial", "Otros resultados"),
      total("pretaxResult", "Resultado antes de impuestos"),
      line("incomeTax", "Impuesto a las ganancias"),
      line("discontinued", "Operaciones discontinuadas"),
      total("netIncome", "Resultado neto"),
      line("netIncomeOwners", "De los accionistas"),
      line("ebitda", "EBITDA"),
    ],
    balance: [
      line("cash", "Efectivo y equivalentes"),
      line("investments", "Inversiones corrientes"),
      line("receivables", "Créditos"),
      line("inventories", "Inventarios"),
      line("otherCurrentAssets", "Otros activos corrientes"),
      total("currentAssets", "Activo corriente"),
      line("fixedAssets", "Propiedades, planta y equipo"),
      line("intangibles", "Intangibles"),
      line("longInvestments", "Inversiones no corrientes"),
      line("longReceivables", "Créditos no corrientes"),
      line("otherLongAssets", "Otros activos no corrientes"),
      total("longAssets", "Activo no corriente"),
      total("assets", "Activo"),
      line("debtShort", "Deuda financiera corriente"),
      line("otherCurrentLiabilities", "Otros pasivos corrientes"),
      total("currentLiabilities", "Pasivo corriente"),
      line("debtLong", "Deuda financiera no corriente"),
      line("otherLongLiabilities", "Otros pasivos no corrientes"),
      total("longLiabilities", "Pasivo no corriente"),
      total("liabilities", "Pasivo"),
      ...EQUITY_LINES,
    ],
    flujo: [...CASH_FLOW, ...FREE_CASH_FLOW],
  },
  banco: {
    resultados: [
      line("revenue", "Ingresos por intereses"),
      line("interestExpense", "Egresos por intereses"),
      line("feeIncome", "Ingresos por comisiones"),
      line("feeExpense", "Egresos por comisiones"),
      line("otherBanking", "Títulos, cambio y otros ingresos"),
      line("loanLosses", "Cargo por incobrabilidad"),
      total("netOperatingIncome", "Ingreso operativo neto"),
      line("personnel", "Gastos de personal"),
      line("adminExpenses", "Gastos de administración"),
      line("depreciationExpense", "Depreciaciones y amortizaciones"),
      line("otherExpenses", "Otros gastos operativos"),
      line("associatesResult", "Resultado de asociadas"),
      line("recpam", "RECPAM"),
      total("pretaxResult", "Resultado antes de impuestos"),
      line("incomeTax", "Impuesto a las ganancias"),
      total("netIncome", "Resultado neto"),
      line("netIncomeOwners", "De los accionistas"),
    ],
    balance: [
      line("cash", "Efectivo y depósitos en bancos"),
      line("securities", "Títulos a valor razonable"),
      line("loans", "Préstamos y otras financiaciones"),
      line("reposAndOtherSecurities", "Pases, derivados y otros títulos"),
      line("investments", "Otros activos financieros"),
      line("otherBankAssets", "Otros activos"),
      total("assets", "Activo"),
      line("deposits", "Depósitos"),
      line("bondsIssued", "Obligaciones negociables"),
      line("otherBankLiabilities", "Otros pasivos"),
      total("liabilities", "Pasivo"),
      ...EQUITY_LINES,
    ],
    flujo: CASH_FLOW,
  },
  sec: {
    resultados: [
      total("revenue", "Ventas"),
      line("costOfSales", "Costo de ventas"),
      total("grossProfit", "Resultado bruto"),
      total("operatingResult", "Resultado operativo"),
      line("financeExpense", "Gasto en intereses"),
      total("pretaxResult", "Resultado antes de impuestos"),
      line("incomeTax", "Impuesto a las ganancias"),
      total("netIncome", "Resultado neto"),
      line("netIncomeOwners", "De las acciones comunes"),
      line("ebitda", "EBITDA"),
    ],
    balance: [
      line("cash", "Efectivo y equivalentes"),
      line("investments", "Inversiones corrientes"),
      total("currentAssets", "Activo corriente"),
      line("longInvestments", "Inversiones no corrientes"),
      total("assets", "Activo"),
      total("currentLiabilities", "Pasivo corriente"),
      line("debtShort", "Deuda financiera corriente"),
      line("debtLong", "Deuda financiera no corriente"),
      total("liabilities", "Pasivo"),
      line("preferredEquity", "Acciones preferidas"),
      line("equityOwners", "Patrimonio de los accionistas"),
      line("minorityInterest", "De terceros en controladas"),
    ],
    flujo: [...CASH_FLOW, line("dividendsPaid", "Dividendos pagados"), line("shareRepurchases", "Recompra de acciones"), ...FREE_CASH_FLOW],
  },
};
