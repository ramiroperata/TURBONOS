/**
 * Lo que hay que saber de una empresa para no comparar mal sus múltiplos con los de las demás. Solo hechos del balance
 * que mueven un múltiplo 10% o más, con la hoja del PDF. Sin múltiplos corregidos: dependen del precio, que cambia todos
 * los días. No dice si una acción está cara o barata.
 *
 * Cada nota vale para el balance de `closeISO`. Cuando entra uno nuevo, `comparables.test.ts` no pasa hasta releerla.
 */
export interface ComparabilityNote {
  text: string;
  /** Balance y hoja del PDF. */
  source: string;
  closeISO: string;
}

const closeISO = "2026-09-30";

export const COMPARABILITY_NOTES: Readonly<Record<string, ComparabilityNote>> = {
  YPFD: {
    text: "El resultado de 12 meses carga con un impuesto por única vez de $ 1,52 billones por el cómputo de quebrantos anteriores: equivale a cerca de la mitad de lo que ganó. Sus participaciones en empresas que no controla valen US$ 2.236 M en libros, y lo que ganan no está en el EBITDA.",
    source: "Balance de diciembre de 2025, hojas 76 y 77; de septiembre de 2026, hojas 9, 10 y 28",
    closeISO,
  },
  PAMP: {
    text: "Cerca de una quinta parte de su EBITDA es lo que le toca del resultado de empresas que no controla, como TGS y Transener. En YPF, Ternium y Comercial del Plata esa parte no está en el EBITDA.",
    source: "Balance de septiembre de 2026, hojas 8, 27 y 34",
    closeISO,
  },
  CEPU: {
    text: "Lleva sus cuentas en dólares desde enero de 2026: los 12 meses suman nueve meses en dólares y un trimestre en pesos. Lo que ganó con sus acciones de la minera AbraSilver, vendidas en septiembre, equivale a una quinta parte del resultado, antes de impuestos. El EBITDA del último trimestre de 2025 resta unos $ 106.000 M por la baja de valor de sus bosques y suma $ 60.950 M por una reversa de desvalorización, que no son caja.",
    source: "Balance de septiembre de 2026, hojas 4, 14 y 40; de diciembre de 2025, hojas 4, 9 y 87; de septiembre de 2025, hoja 9",
    closeISO,
  },
  EDN: {
    text: "La deuda no incluye $ 387.027 M que le debe a CAMMESA en cuotas. Tiene pendiente la compra del 70% de Metrogas por US$ 780 M, de los que ya pagó 78. No hay con qué comparar sus ventas: el balance de septiembre de 2024 es individual y los siguientes, consolidados.",
    source: "Balance de septiembre de 2026, hojas 31 y 39",
    closeISO,
  },
  METR: {
    text: "Lleva sus activos a valor revaluado: en 2026 la revaluación sumó $ 313.055 M, una quinta parte del patrimonio que tiene hoy.",
    source: "Balance de septiembre de 2026, hojas 6, 7 y 19",
    closeISO,
  },
  TXAR: {
    text: "Sus participaciones en Ternium México y Usiminas valen $ 4,07 billones en libros, más de la mitad de su patrimonio, y dejaron más de la mitad del resultado de 12 meses. El valor empresa las cuenta y el EBITDA no incluye lo que ganan.",
    source: "Balance de septiembre de 2026, hojas 3, 4 y 13; de diciembre de 2025, hoja 3",
    closeISO,
  },
  COME: {
    text: "Su parte de CGC, una petrolera que no controla, vale $ 218.467 M en libros, casi un tercio de su patrimonio, y aportó más que todo el resultado de 12 meses. El valor empresa la cuenta y el EBITDA no incluye lo que gana.",
    source: "Balance de septiembre de 2026, hojas 5, 27 y 31; de diciembre de 2025, hoja 45",
    closeISO,
  },
  MIRG: {
    text: "Su resultado operativo incluye las diferencias de cambio: en nueve meses de 2026 fueron una ganancia de $ 161.308 M, sobre un resultado operativo de $ 155.015 M. Va sin EBITDA: el que informó para 2025 no es coherente con su resultado operativo.",
    source: "Balance de septiembre de 2026, hojas 16 y 52",
    closeISO,
  },
  TECO2: {
    text: "En nueve meses de 2026, la diferencia de cambio sobre su deuda le dejó $ 936.936 M antes de impuestos, más que todo el resultado de los accionistas en esos meses. El EBITDA todavía cuenta los 6 millones de clientes móviles que le transfiere a Metrotel desde octubre.",
    source: "Balance de septiembre de 2026, hojas 7, 35 y 38",
    closeISO,
  },
  IRSA: {
    text: "Su resultado incluye el cambio de valor de sus inmuebles, que no es caja: en 12 meses, una pérdida de $ 162.476 M. El patrimonio todavía no resta el dividendo de $ 211.000 M aprobado en octubre.",
    source: "Balance de septiembre de 2026, hojas 6 y 29; de junio de 2026, hoja 6",
    closeISO,
  },
  CRES: {
    text: "Consolida a IRSA. Su resultado incluye el cambio de valor de los inmuebles, que no es caja: en 12 meses, una pérdida de $ 161.579 M, con la parte de los otros accionistas. El patrimonio todavía no resta el dividendo de $ 116.000 M aprobado en octubre.",
    source: "Balance de septiembre de 2026, hojas 6 y 37; de junio de 2026, hoja 6",
    closeISO,
  },
  GGAL: {
    text: "El resultado de 12 meses incluye el cuarto trimestre de 2025, que dio una pérdida de $ 103.294 M.",
    source: "Balance de septiembre de 2026, hojas 5 y 6; de diciembre de 2025, hoja 5",
    closeISO,
  },
  SUPV: {
    text: "Los intangibles son el 22% de su patrimonio.",
    source: "Balance de septiembre de 2026, hojas 5 y 6",
    closeISO,
  },
  VALO: {
    text: "La llave de negocio es el 15% de su patrimonio. Después del balance dispuso emitir 2% más de acciones para su personal y acordó una fusión que les daría a otros accionistas el 4,5% del banco: no están en estos números.",
    source: "Balance de septiembre de 2026, hojas 5, 32 y 62",
    closeISO,
  },
};
