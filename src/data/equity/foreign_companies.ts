import { CAPTIVE_FINANCE, type UsCompany } from "./us_companies";

/**
 * Una empresa de afuera de EE.UU. con CEDEAR. A la SEC le presenta un balance por año (20-F o 40-F): los trimestres salen
 * de Yahoo Finance y se controlan contra ese balance (`foreignFundamentals.ts`).
 */
export interface ForeignCompany extends UsCompany {
  /**
   * Acciones de la empresa, como las cuenta Yahoo, que representa un papel de Nueva York. Cada ratio se comprobó con el
   * precio de la bolsa local a diciembre de 2026, salvo en las que cotizan solo en EE.UU.
   */
  sharesPerPaper: number;
  /** Yahoo le resta al resultado la parte de las acciones preferidas, que acá se cuentan con las demás. */
  allClasses?: true;
  /** Acciones por cada título que declara la tapa del balance, si no declara acciones. */
  sharesPerCoverUnit?: number;
  /** Etiqueta del balance con los bonos perpetuos que un banco cuenta como patrimonio: no son de quien tiene la acción. */
  hybridsIn?: string;
}

const PERPETUAL = "El patrimonio incluye bonos perpetuos, que no son de quien tiene la acción: el P/B da algo más bajo que el real.";
const COUPONS = "El resultado no descuenta lo que cobran sus bonos convertibles contingentes: el P/E da algo más bajo que el real.";

/** Las que cierran contra su último balance anual. */
export const FOREIGN_COMPANIES: readonly ForeignCompany[] = [
  { cedear: "ABEV", symbol: "ABEV", name: "Ambev", cik: 1565025, model: "no_financiera", sharesPerPaper: 1, allClasses: true },
  { cedear: "ADGO", symbol: "AGRO", name: "Adecoagro", cik: 1499505, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "AEG", symbol: "AEG", name: "Aegon", cik: 769218, model: "aseguradora", sharesPerPaper: 1 },
  { cedear: "AEM", symbol: "AEM", name: "Agnico Eagle Mines", cik: 2809, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "AKO.B", symbol: "AKO.B", name: "Embotelladora Andina", cik: 925261, model: "no_financiera", sharesPerPaper: 6 },
  { cedear: "AMX", symbol: "AMX", name: "América Móvil", cik: 1129137, model: "no_financiera", sharesPerPaper: 20 },
  { cedear: "ARCO", symbol: "ARCO", name: "Arcos Dorados", cik: 1508478, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "ARM", symbol: "ARM", name: "Arm Holdings", cik: 1973239, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "ASML", symbol: "ASML", name: "ASML", cik: 937966, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "ASR", symbol: "ASR", name: "Grupo Aeroportuario del Sureste", cik: 1123452, model: "no_financiera", sharesPerPaper: 10 },
  { cedear: "AZN", symbol: "AZN", name: "AstraZeneca", cik: 901832, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "B", symbol: "B", name: "Barrick Mining", cik: 756894, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "BABA", symbol: "BABA", name: "Alibaba", cik: 1577552, model: "no_financiera", sharesPerPaper: 8 },
  { cedear: "BAK", symbol: "BAK", name: "Braskem", cik: 1071438, model: "no_financiera", sharesPerPaper: 2, allClasses: true },
  { cedear: "BBD", symbol: "BBD", name: "Banco Bradesco", cik: 1160330, model: "banco", sharesPerPaper: 1, allClasses: true },
  { cedear: "BBV", symbol: "BBVA", name: "BBVA", cik: 842180, model: "banco", sharesPerPaper: 1, note: COUPONS },
  { cedear: "BCS", symbol: "BCS", name: "Barclays", cik: 312069, model: "banco", sharesPerPaper: 4, hybridsIn: "OtherEquityInterest" },
  { cedear: "BIDU", symbol: "BIDU", name: "Baidu", cik: 1329099, model: "no_financiera", sharesPerPaper: 8 },
  { cedear: "BIOX", symbol: "BIOX", name: "Bioceres Crop Solutions", cik: 1769484, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "BP", symbol: "BP", name: "BP", cik: 313807, model: "no_financiera", sharesPerPaper: 6 },
  { cedear: "BSBR", symbol: "BSBR", name: "Santander Brasil", cik: 1471055, model: "banco", sharesPerPaper: 2, allClasses: true },
  { cedear: "CAAP", symbol: "CAAP", name: "Corporación América Airports", cik: 1717393, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "CCJ", symbol: "CCJ", name: "Cameco", cik: 1009001, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "CX", symbol: "CX", name: "Cemex", cik: 1076378, model: "no_financiera", sharesPerPaper: 30, sharesPerCoverUnit: 3 },
  { cedear: "DEO", symbol: "DEO", name: "Diageo", cik: 835403, model: "no_financiera", sharesPerPaper: 4 },
  { cedear: "E", symbol: "E", name: "Eni", cik: 1002242, model: "no_financiera", sharesPerPaper: 2, note: PERPETUAL },
  { cedear: "ELPC", symbol: "ELPC", name: "Copel", cik: 1041792, model: "no_financiera", sharesPerPaper: 4, allClasses: true },
  { cedear: "EMBJ", symbol: "EMBJ", name: "Embraer", cik: 1355444, model: "no_financiera", sharesPerPaper: 1, allClasses: true },
  { cedear: "EQNR", symbol: "EQNR", name: "Equinor", cik: 1140625, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "ERIC", symbol: "ERIC", name: "Ericsson", cik: 717826, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "FMX", symbol: "FMX", name: "FEMSA", cik: 1061736, model: "no_financiera", sharesPerPaper: 10 },
  { cedear: "GFI", symbol: "GFI", name: "Gold Fields", cik: 1172724, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "GGB", symbol: "GGB", name: "Gerdau", cik: 1073404, model: "no_financiera", sharesPerPaper: 1, allClasses: true },
  { cedear: "GLNG", symbol: "GLNG", name: "Golar LNG", cik: 1207179, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "GLOB", symbol: "GLOB", name: "Globant", cik: 1557860, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "GPRK", symbol: "GPRK", name: "GeoPark", cik: 1464591, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "GSK", symbol: "GSK", name: "GSK", cik: 1131399, model: "no_financiera", sharesPerPaper: 2 },
  { cedear: "HDB", symbol: "HDB", name: "HDFC Bank", cik: 1144967, model: "banco", sharesPerPaper: 3 },
  { cedear: "HMC", symbol: "HMC", name: "Honda", cik: 715153, model: "no_financiera", sharesPerPaper: 3, noFreeCashFlow: CAPTIVE_FINANCE },
  { cedear: "HSBC", symbol: "HSBC", name: "HSBC", cik: 1089113, model: "banco", sharesPerPaper: 5, hybridsIn: "OtherEquityInterest" },
  { cedear: "INFY", symbol: "INFY", name: "Infosys", cik: 1067491, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "ITUB", symbol: "ITUB", name: "Itaú Unibanco", cik: 1132597, model: "banco", sharesPerPaper: 1, allClasses: true },
  { cedear: "JD", symbol: "JD", name: "JD.com", cik: 1549802, model: "no_financiera", sharesPerPaper: 2 },
  { cedear: "JMIA", symbol: "JMIA", name: "Jumia", cik: 1756708, model: "no_financiera", sharesPerPaper: 2 },
  { cedear: "JOYY", symbol: "JOYY", name: "JOYY", cik: 1530238, model: "no_financiera", sharesPerPaper: 20 },
  { cedear: "KB", symbol: "KB", name: "KB Financial", cik: 1445930, model: "banco", sharesPerPaper: 1, note: PERPETUAL },
  { cedear: "KEP", symbol: "KEP", name: "Korea Electric Power", cik: 887225, model: "no_financiera", sharesPerPaper: 0.5 },
  { cedear: "KGC", symbol: "KGC", name: "Kinross Gold", cik: 701818, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "KOFM", symbol: "KOF", name: "Coca-Cola FEMSA", cik: 910631, model: "no_financiera", sharesPerPaper: 10 },
  { cedear: "LAR", symbol: "LAR", name: "Lithium Argentina", cik: 1440972, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "LYG", symbol: "LYG", name: "Lloyds Banking Group", cik: 1160106, model: "banco", sharesPerPaper: 4, hybridsIn: "OtherEquityInterest" },
  { cedear: "NBIS", symbol: "NBIS", name: "Nebius", cik: 1513845, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "NGG", symbol: "NGG", name: "National Grid", cik: 1004315, model: "no_financiera", sharesPerPaper: 5 },
  { cedear: "NIO", symbol: "NIO", name: "NIO", cik: 1736541, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "NMR", symbol: "NMR", name: "Nomura", cik: 1163653, model: "mercado", sharesPerPaper: 1 },
  { cedear: "NOKA", symbol: "NOK", name: "Nokia", cik: 924613, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "NTES", symbol: "NTES", name: "NetEase", cik: 1110646, model: "no_financiera", sharesPerPaper: 5 },
  { cedear: "NU", symbol: "NU", name: "Nu Holdings (Nubank)", cik: 1691493, model: "banco", sharesPerPaper: 1 },
  { cedear: "NVO", symbol: "NVO", name: "Novo Nordisk", cik: 353278, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "NVS", symbol: "NVS", name: "Novartis", cik: 1114448, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "NXE", symbol: "NXE", name: "NexGen Energy", cik: 1698535, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "PAAS", symbol: "PAAS", name: "Pan American Silver", cik: 771992, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "PAC", symbol: "PAC", name: "Grupo Aeroportuario del Pacífico", cik: 1347557, model: "no_financiera", sharesPerPaper: 10 },
  { cedear: "PAGS", symbol: "PAGS", name: "PagSeguro", cik: 1712807, model: "no_financiera", sharesPerPaper: 1, allClasses: true },
  { cedear: "PBR", symbol: "PBR", name: "Petrobras", cik: 1119639, model: "no_financiera", sharesPerPaper: 2, allClasses: true },
  { cedear: "PDD", symbol: "PDD", name: "PDD Holdings (Temu)", cik: 1737806, model: "no_financiera", sharesPerPaper: 4 },
  { cedear: "PHG", symbol: "PHG", name: "Philips", cik: 313216, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "PKS", symbol: "PKX", name: "POSCO", cik: 889132, model: "no_financiera", sharesPerPaper: 0.25 },
  { cedear: "RACE", symbol: "RACE", name: "Ferrari", cik: 1648416, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "RIO", symbol: "RIO", name: "Rio Tinto", cik: 863064, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "SAN", symbol: "SAN", name: "Banco Santander", cik: 891478, model: "banco", sharesPerPaper: 1 },
  { cedear: "SAP", symbol: "SAP", name: "SAP", cik: 1000184, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "SBS", symbol: "SBS", name: "Sabesp", cik: 1170858, model: "no_financiera", sharesPerPaper: 1, allClasses: true },
  { cedear: "SE", symbol: "SE", name: "Sea", cik: 1703399, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "SHEL", symbol: "SHEL", name: "Shell", cik: 1306965, model: "no_financiera", sharesPerPaper: 2 },
  { cedear: "SID", symbol: "SID", name: "CSN (Companhia Siderúrgica Nacional)", cik: 1049659, model: "no_financiera", sharesPerPaper: 1, allClasses: true },
  { cedear: "SONY", symbol: "SONY", name: "Sony", cik: 313838, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "SPOT", symbol: "SPOT", name: "Spotify", cik: 1639920, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "STLA", symbol: "STLA", name: "Stellantis", cik: 1605484, model: "no_financiera", sharesPerPaper: 1, noFreeCashFlow: CAPTIVE_FINANCE },
  { cedear: "STNE", symbol: "STNE", name: "StoneCo", cik: 1745431, model: "no_financiera", sharesPerPaper: 1, allClasses: true },
  { cedear: "SUZ", symbol: "SUZ", name: "Suzano", cik: 909327, model: "no_financiera", sharesPerPaper: 1, allClasses: true },
  { cedear: "TCOM", symbol: "TCOM", name: "Trip.com", cik: 1269238, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "TEN", symbol: "TS", name: "Tenaris", cik: 1190723, model: "no_financiera", sharesPerPaper: 2 },
  { cedear: "TIMB", symbol: "TIMB", name: "TIM Brasil", cik: 1826168, model: "no_financiera", sharesPerPaper: 5, allClasses: true },
  { cedear: "TM", symbol: "TM", name: "Toyota", cik: 1094517, model: "no_financiera", sharesPerPaper: 10, noFreeCashFlow: CAPTIVE_FINANCE },
  { cedear: "TSM", symbol: "TSM", name: "TSMC", cik: 1046179, model: "no_financiera", sharesPerPaper: 5 },
  { cedear: "TTE", symbol: "TTE", name: "TotalEnergies", cik: 879764, model: "no_financiera", sharesPerPaper: 1, note: PERPETUAL },
  { cedear: "TXR", symbol: "TX", name: "Ternium", cik: 1342874, model: "no_financiera", sharesPerPaper: 10 },
  { cedear: "UGP", symbol: "UGP", name: "Ultrapar", cik: 1094972, model: "no_financiera", sharesPerPaper: 1, allClasses: true },
  { cedear: "UL", symbol: "UL", name: "Unilever", cik: 217410, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "VALE", symbol: "VALE", name: "Vale", cik: 917851, model: "no_financiera", sharesPerPaper: 1, allClasses: true },
  { cedear: "VIV", symbol: "VIV", name: "Telefônica Brasil", cik: 1066119, model: "no_financiera", sharesPerPaper: 2, allClasses: true },
  { cedear: "VOD", symbol: "VOD", name: "Vodafone", cik: 839923, model: "no_financiera", sharesPerPaper: 10 },
  { cedear: "WBO", symbol: "WB", name: "Weibo", cik: 1595761, model: "no_financiera", sharesPerPaper: 1 },
  { cedear: "XP", symbol: "XP", name: "XP", cik: 1787425, model: "mercado", sharesPerPaper: 1, allClasses: true },
  { cedear: "XPEV", symbol: "XPEV", name: "XPeng", cik: 1810997, model: "no_financiera", sharesPerPaper: 2 },
];
