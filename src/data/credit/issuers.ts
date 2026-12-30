import type { CreditIssuer } from "@/engine/issuerCredit";

/** Los bancos ajustan por inflación desde los ejercicios que empiezan el 1/1/2020 (Comunicación A 6651 del BCRA). */
const BANKS_ADJUST_FROM = "2020-01-01";

/**
 * Registro de empresas por CUIT, uno solo para ONs y acciones: acá están la moneda funcional y el cierre de
 * ejercicio. `CREDIT_ISSUERS` son los que tienen ficha crediticia y `EQUITY_ONLY_ISSUERS`, los que solo cotizan
 * como acción. La especie y el valor nominal de cada acción están en data/equity/universe.json.
 *
 * `name` es el mismo nombre que usa corporate_bonds_catalog.json.
 * CUIT: listado de sociedades emisoras de la CNV.
 *
 * `inflationAdjusted` dice si los balances están en moneda de cierre (NIC 29). Los demás tienen el dólar
 * como moneda funcional y los pasan a pesos. Cambia cómo se suman los trimestres y cómo se llevan a dólares.
 */
export const CREDIT_ISSUERS: readonly CreditIssuer[] = [
  { name: "Aeropuertos Argentina 2000", sector: "Infraestructura", cuit: "30696170580", fiscalYearEndMonth: 12, inflationAdjusted: true },
  {
    name: "Banco Macro",
    sector: "Bancos",
    cuit: "30500010084",
    fiscalYearEndMonth: 12,
    inflationAdjusted: true,
    isBank: true,
    historyFrom: BANKS_ADJUST_FROM,
    note: "Es un banco: deuda sobre EBITDA y cobertura no se aplican. Hacen falta capital regulatorio y mora, que la planilla de la CNV no trae.",
  },
  {
    name: "CGC",
    sector: "Energía",
    cuit: "30506733932",
    fiscalYearEndMonth: 12,
    // Moneda funcional dólar desde el 1/1/2026, según el informe de FIX del 28/8/2026.
    inflationAdjusted: { untilISO: "2025-12-31" },
  },
  {
    name: "Central Puerto",
    sector: "Energía",
    cuit: "33650305499",
    fiscalYearEndMonth: 12,
    // Moneda funcional dólar desde el 1/1/2026: nota 2.2.2 del balance al 30/9/2026 (6-K ante la SEC).
    inflationAdjusted: { untilISO: "2025-12-31" },
    isEbitdaRead: true,
    note: "Desde 2026 su moneda funcional es el dólar. Hasta diciembre de 2026, los 12 meses mezclan los dos criterios.",
  },
  {
    name: "Cresud",
    sector: "Agro",
    cuit: "30509300700",
    fiscalYearEndMonth: 6,
    inflationAdjusted: true,
    note: "El resultado operativo y el EBITDA incluyen el cambio de valor de los inmuebles de IRSA, que no es caja.",
  },
  { name: "Edenor", sector: "Utilities", cuit: "30655116202", fiscalYearEndMonth: 12, inflationAdjusted: true },
  {
    name: "IRSA",
    sector: "Real Estate",
    cuit: "30525322749",
    fiscalYearEndMonth: 6,
    inflationAdjusted: true,
    note: "El resultado operativo y el EBITDA incluyen el cambio de valor de los inmuebles, que no es caja.",
  },
  { name: "Loma Negra", sector: "Materiales", cuit: "30500530851", fiscalYearEndMonth: 12, inflationAdjusted: true },
  {
    name: "Mirgor",
    sector: "Electrónica",
    cuit: "30578036071",
    fiscalYearEndMonth: 12,
    inflationAdjusted: true,
    note: "Tiene ONs en el mercado que todavía no están en el catálogo.",
  },
  { name: "Oldelval", sector: "Energía", cuit: "30658840165", fiscalYearEndMonth: 12, inflationAdjusted: false },
  { name: "Otamerica Ebytem", sector: "Energía", cuit: "30658839523", fiscalYearEndMonth: 12, inflationAdjusted: false },
  {
    name: "Pampa Energía",
    sector: "Energía",
    cuit: "30526552659",
    fiscalYearEndMonth: 12,
    inflationAdjusted: false,
    // Su moneda funcional es el dólar desde el 1/1/2019; el balance de 2018 está en pesos ajustados. Informe anual (20-F) de 2019:
    // https://www.sec.gov/Archives/edgar/data/1469395/000129281420001571/pamform20f_2019.htm
    historyFrom: "2019-01-01",
  },
  { name: "Pan American Energy", sector: "Energía", cuit: "30695542476", fiscalYearEndMonth: 12, inflationAdjusted: false },
  // Moneda constante (NIC 29) en el balance consolidado al 30/9/2026. La ON de 2034 la emitió junto con Luz de Tres Picos.
  { name: "PCR", sector: "Energía", cuit: "30563598111", fiscalYearEndMonth: 12, inflationAdjusted: true },
  { name: "Pecom Servicios Energía", sector: "Energía", cuit: "30654424698", fiscalYearEndMonth: 12, inflationAdjusted: true },
  { name: "Pluspetrol", sector: "Energía", cuit: "30678224010", fiscalYearEndMonth: 12, inflationAdjusted: false },
  { name: "Profertil", sector: "Petroquímica", cuit: "30691576511", fiscalYearEndMonth: 12, inflationAdjusted: false },
  { name: "Tecpetrol", sector: "Energía", cuit: "30592665472", fiscalYearEndMonth: 12, inflationAdjusted: false },
  { name: "Telecom Argentina", sector: "Telecom", cuit: "30639453738", fiscalYearEndMonth: 12, inflationAdjusted: true },
  { name: "Transportadora de Gas del Sur", sector: "Utilities", cuit: "30657862068", fiscalYearEndMonth: 12, inflationAdjusted: true },
  {
    name: "Vista Energy",
    sector: "Energía",
    cuit: "33515950899",
    fiscalYearEndMonth: 12,
    inflationAdjusted: false,
    cedear: "VIST",
    note: "Los datos son de Vista Energy Argentina S.A.U., la empresa que emite las ONs, y no del grupo que cotiza en Nueva York.",
  },
  {
    name: "VMOS",
    sector: "Energía",
    cuit: "30718902645",
    fiscalYearEndMonth: 12,
    inflationAdjusted: false,
    note: "El oleoducto está en construcción y todavía no tiene ingresos.",
  },
  { name: "YPF", sector: "Energía", cuit: "30546689979", fiscalYearEndMonth: 12, inflationAdjusted: false },
  { name: "YPF Luz", sector: "Energía", cuit: "30714128309", fiscalYearEndMonth: 12, inflationAdjusted: false },
];

/** Empresas que cotizan como acción y no tienen ONs en el catálogo. */
export const EQUITY_ONLY_ISSUERS: readonly CreditIssuer[] = [
  { name: "Aluar", sector: "Materiales", cuit: "30522780606", fiscalYearEndMonth: 6, inflationAdjusted: true },
  { name: "Banco de Valores", sector: "Bancos", cuit: "30576124275", fiscalYearEndMonth: 12, inflationAdjusted: true, isBank: true, historyFrom: BANKS_ADJUST_FROM },
  { name: "BBVA Argentina", sector: "Bancos", cuit: "30500003193", fiscalYearEndMonth: 12, inflationAdjusted: true, isBank: true, historyFrom: BANKS_ADJUST_FROM },
  { name: "BYMA", sector: "Mercados", cuit: "30715471953", fiscalYearEndMonth: 12, inflationAdjusted: true },
  { name: "Ecogas", sector: "Utilities", cuit: "30658275522", fiscalYearEndMonth: 12, inflationAdjusted: true, isEbitdaRead: true },
  { name: "Grupo Financiero Galicia", sector: "Bancos", cuit: "30704962807", fiscalYearEndMonth: 12, inflationAdjusted: true, isBank: true, historyFrom: BANKS_ADJUST_FROM },
  { name: "Grupo Supervielle", sector: "Bancos", cuit: "30617442937", fiscalYearEndMonth: 12, inflationAdjusted: true, isBank: true, historyFrom: BANKS_ADJUST_FROM },
  { name: "Metrogas", sector: "Utilities", cuit: "30657863676", fiscalYearEndMonth: 12, inflationAdjusted: true },
  { name: "Sociedad Comercial del Plata", sector: "Holding", cuit: "33526316989", fiscalYearEndMonth: 12, inflationAdjusted: true, isEbitdaRead: true },
  // Moneda funcional dólar: nota 19 del balance al 30/9/2026.
  { name: "Ternium Argentina", sector: "Materiales", cuit: "30516888241", fiscalYearEndMonth: 12, inflationAdjusted: false },
  { name: "Transener", sector: "Utilities", cuit: "30663148776", fiscalYearEndMonth: 12, inflationAdjusted: true },
  { name: "Transportadora de Gas del Norte", sector: "Utilities", cuit: "30657863056", fiscalYearEndMonth: 12, inflationAdjusted: true },
];

export const COMPANIES: readonly CreditIssuer[] = [...CREDIT_ISSUERS, ...EQUITY_ONLY_ISSUERS];
