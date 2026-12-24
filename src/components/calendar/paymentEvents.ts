import { amountText, listText, paymentTitle } from "@/components/macro/AgendaTable";
import outstandingArs from "@/data/outstanding_ars.json";
import outstandingUsd from "@/data/outstanding_usd.json";
import { OUTSTANDING_VNO_M } from "@/data/outstanding";
import { addDays, dayRange } from "@/engine/calendar/dates";
import { makeEvent, type Range } from "@/engine/calendar/events";
import { getDayStatus, type NewHolidays } from "@/engine/calendar/marketStatus";
import { score } from "@/engine/calendar/profiles";
import { computeFlowRecordDates } from "@/engine/couponCutEngine";
import { groupPayments, listPayments, type DuePayment, type Payer, type PaymentGroup } from "@/engine/macro/payments";
import { corporateBondsWithSchedule } from "@/lib/corporateBonds";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import type { CalendarEvent, CalendarSource, Confirmation, ImpactScores, InstrumentTag } from "@/types/calendar";
import type { BondCatalogItem, BondType, BondValuation, CorporateBondItem } from "@/types/turbonos";

/**
 * Pagos de deuda del calendario. Los montos son los de la agenda macro (`listPayments`): dependen de
 * las valuaciones, así que se arman en el navegador y no en la ruta.
 */

const FAMILY_TAG: Readonly<Record<BondType, InstrumentTag>> = {
  FIXED: "Tasa fija",
  CER: "CER",
  TAMAR: "TAMAR",
  DUAL_CER_TAMAR: "Duales",
  DUAL_TAMAR_DL: "Duales",
  DOLLAR_LINKED: "Dólar linked",
  HARD_DOLLAR: "Soberanos en dólares",
  BOPREAL: "BOPREAL",
};

const PAYERS: Readonly<Record<Payer, { org: string; subcategory: string; source: CalendarSource; stockAsOf: string }>> = {
  TESORO_USD: {
    org: "Tesoro",
    subcategory: "Tesoro, en dólares",
    source: { name: "Catálogo de TURBONOS (fechas) y Secretaría de Finanzas (monto en circulación)", url: outstandingUsd._metadata.sources.tesoro.sourceUrl },
    stockAsOf: outstandingUsd._metadata.sources.tesoro.asOf,
  },
  TESORO_ARS: {
    org: "Tesoro",
    subcategory: "Tesoro, en pesos",
    source: { name: "Catálogo de TURBONOS (fechas) y Secretaría de Finanzas (monto en circulación)", url: outstandingArs._metadata.report.sourceUrl },
    stockAsOf: outstandingArs._metadata.through,
  },
  BCRA: {
    org: "BCRA",
    subcategory: "BOPREAL",
    source: { name: "Catálogo de TURBONOS (fechas) y BCRA (monto en circulación)", url: outstandingUsd._metadata.sources.bopreal.sourceUrl },
    stockAsOf: outstandingUsd._metadata.sources.bopreal.asOf,
  },
};

/** Desde cuánto un pago pesa en el mercado: US$ 1.000 M, o $ 5 billones. */
const BIG_USD_M = 1_000;
const BIG_ARS_M = 5_000_000;

function paymentScores({ payer, amountM }: PaymentGroup): ImpactScores {
  if (payer !== "TESORO_ARS") return (amountM ?? 0) >= BIG_USD_M ? score(2, 3, 3, 1, 3) : score(2, 1, 1, 0, 2);
  return (amountM ?? 0) >= BIG_ARS_M ? score(2, 1, 3, 1, 3) : score(2, 0, 1, 0, 2);
}

/**
 * Sus resoluciones fijan cada cupón en una fecha puntual, en general el último hábil del mes, y el
 * catálogo los tiene el 29 o a fin de mes. Hasta corregir el catálogo, no van como confirmados.
 */
const COUPON_DATE_IN_DOUBT = ["AO27", "AO28", "AO29"];

/** El día de cobro se puede correr si en el medio hay un día que todavía no se sabe si es hábil. */
function dateFirmness(contractual: string, paid: string, added: NewHolidays): { confirmation: Confirmation; confirmationNote?: string } {
  const unknown = dayRange(contractual, paid).filter((day) => {
    const { venues } = getDayStatus(day, added);
    return venues.BANCOS.state === "PENDIENTE" || venues.BYMA_LIQUIDACION.state === "PENDIENTE";
  });
  return unknown.length === 0
    ? { confirmation: "CONFIRMADO" }
    : { confirmation: "TENTATIVO", confirmationNote: `Falta confirmar si los bancos trabajan el ${unknown.map(formatDateAR).join(" y el ")}: según eso se cobra ese día o el hábil siguiente.` };
}

/** Última rueda en que una compra a 24 hs todavía llega a liquidar en la fecha de registro. null si no se sabe. */
function last24hs(record: string, added: NewHolidays): string | null {
  for (let day = addDays(record, -1), i = 0; i < 12; day = addDays(day, -1), i++) {
    const { canTrade, settlement } = getDayStatus(day, added);
    if (canTrade === null) return null;
    if (settlement?.h24 && settlement.h24 <= record) return day;
  }
  return null;
}

export interface PaymentSources {
  valuations: readonly BondValuation[];
  catalog: readonly BondCatalogItem[];
  corporates: readonly CorporateBondItem[];
  range: Range;
  added: NewHolidays;
  todayISO: string;
}

function treasuryEvents({ valuations, catalog, range, added, todayISO }: PaymentSources): CalendarEvent[] {
  const bonds = new Map(catalog.map((b) => [b.ticker, b]));
  const payments = listPayments({ valuations, vnoM: OUTSTANDING_VNO_M, fromISO: range.from, untilISO: range.until });
  const byRecord = new Map<string, DuePayment[]>();
  const events = groupPayments(payments).map((group) => {
    const { payer, amountM, missing, estimated } = group;
    const about = PAYERS[payer];
    const contractual = [...new Set(group.payments.map((p) => p.contractualDate))].sort();
    const records = [...new Set(group.payments.map((p) => computeFlowRecordDates(p.contractualDate, bonds.get(p.ticker)).recordDate))].sort();
    for (const p of group.payments) {
      const record = computeFlowRecordDates(p.contractualDate, bonds.get(p.ticker)).recordDate;
      byRecord.set(record, [...(byRecord.get(record) ?? []), p]);
    }
    const inDoubt = group.payments.map((p) => p.ticker).filter((t) => COUPON_DATE_IN_DOUBT.includes(t));
    return makeEvent(
      {
        scores: paymentScores(group),
        instruments: [...new Set(group.payments.map((p) => FAMILY_TAG[p.family]))],
        markets: payer === "TESORO_ARS" ? ["Caja de Valores", "Bancos"] : ["Caja de Valores", "Cable"],
        operational: `Se acredita a quien tenía los títulos el ${records.map(formatDateAR).join(" o el ")}, la fecha de registro.`,
        relevance:
          payer === "TESORO_USD"
            ? "Prueba la capacidad de pago en dólares, y una parte de lo cobrado suele volver al mercado."
            : payer === "TESORO_ARS"
              ? "Lo que se cobra y no se renueva en una licitación queda como pesos en el mercado."
              : "Baja las reservas del BCRA por lo que se paga.",
      },
      {
        id: `pago-${payer.toLowerCase().replace("_", "-")}-${group.date}`,
        title: `${paymentTitle(group)}: ${amountText(amountM, payer, estimated)}`,
        description: `Capital e intereses de ${listText(group.payments.map((p) => p.ticker))}.`,
        category: "PAGOS",
        subcategory: about.subcategory,
        org: about.org,
        date: group.date,
        time: null,
        tickers: group.payments.map((p) => p.ticker),
        ...dateFirmness(contractual[0], group.date, added),
        ...(inDoubt.length > 0
          ? { confirmation: "TENTATIVO" as const, confirmationNote: `La resolución de ${listText(inDoubt)} fija el pago, en general, el último hábil del mes. El catálogo usa otra fecha y puede diferir en un día.` }
          : {}),
        facts: [
          { label: "Fecha contractual", value: contractual.map(formatDateAR).join(", ") },
          { label: "Fecha de registro", value: records.map(formatDateAR).join(", ") },
          ...group.payments.map((p) => ({ label: p.ticker, value: `${amountText(p.amountM, payer, p.estimated)}${p.matures ? ", vence" : ""}` })),
          { label: "Títulos en circulación", value: `al ${formatDateAR(about.stockAsOf)}, con los del sector público` },
          ...(missing.length > 0 ? [{ label: "Sin dato de monto", value: missing.join(", ") }] : []),
          ...(estimated ? [{ label: "Monto", value: "estimado: depende de un índice que todavía no se publicó" }] : []),
        ],
        source: about.source,
        checkedAt: todayISO,
      }
    );
  });

  const records = [...byRecord]
    .filter(([record]) => record >= range.from)
    .map(([record, list]) => {
      const last = last24hs(record, added);
      const tickers = [...new Set(list.map((p) => p.ticker))];
      const some = tickers.length > 4 ? `${tickers.slice(0, 3).join(", ")} y ${tickers.length - 3} más` : listText(tickers);
      return makeEvent(
        {
          scores: score(2, 0, 0, 0, 2),
          instruments: [...new Set(list.map((p) => FAMILY_TAG[p.family]))],
          markets: ["BYMA", "Caja de Valores"],
          operational: `${last ? `La última compra a 24 hs que cobra es la del ${formatDateAR(last)}. ` : ""}Comprando en contado inmediato se cobra hasta el mismo ${formatDateAR(record)}.`,
          relevance: "Desde la rueda en que cambia el derecho a cobro, el precio deja de incluir el cupón.",
        },
        {
          id: `registro-${record}`,
          title: `Fecha de registro: ${some}`,
          description: `Cobra quien tenga los títulos acreditados al cierre de este día. Se paga el ${[...new Set(list.map((p) => formatDateAR(p.date)))].join(", ")}.`,
          category: "PAGOS",
          subcategory: "Fecha de registro",
          org: "Caja de Valores",
          date: record,
          time: null,
          tickers,
          confirmation: "ESTIMADO",
          confirmationNote: "Se calcula con la regla de cada título: por lo general, el hábil anterior al pago.",
          source: { name: "Regla de registro de TURBONOS, según el prospecto de cada título", url: null },
          checkedAt: todayISO,
        }
      );
    });
  return [...events, ...records];
}

function corporateEvents({ corporates, range, added, todayISO }: PaymentSources): CalendarEvent[] {
  const issuers = new Map(corporates.map((c) => [c.ticker, c.issuer]));
  const byDate = new Map<string, Array<{ ticker: string; contractual: string; record: string; interest: number; amortization: number; matures: boolean }>>();
  for (const bond of corporateBondsWithSchedule([...corporates])) {
    for (const flow of bond.cashflows) {
      const { adjustedPaymentDate: paid, recordDate } = computeFlowRecordDates(flow.date, bond);
      if (paid < range.from || paid > range.until) continue;
      const item = { ticker: bond.ticker, contractual: flow.date, record: recordDate, interest: flow.interest ?? 0, amortization: flow.amortization ?? 0, matures: flow.date === bond.maturityDate };
      byDate.set(paid, [...(byDate.get(paid) ?? []), item]);
    }
  }
  return [...byDate].map(([date, list]) => {
    const names = [...new Set(list.map((i) => issuers.get(i.ticker)!))];
    const maturing = list.filter((i) => i.matures);
    return makeEvent(
      {
        scores: score(1, 0, 0, 0, 2),
        instruments: ["ONs"],
        markets: ["Caja de Valores", "Cable"],
        operational: maturing.length > 0 ? `Vence ${listText(maturing.map((i) => i.ticker))}: hay que decidir dónde poner el capital.` : "Se acredita a quien tenía los títulos en la fecha de registro.",
        relevance: null,
      },
      {
        id: `on-${date}`,
        title: `Paga${list.length > 1 ? "n" : ""} ${names.length > 3 ? `${list.length} ONs` : `ONs de ${listText(names)}`}`,
        description: `Cobros de ${listText(list.map((i) => i.ticker))}.`,
        category: "CORPORATIVO",
        subcategory: "Pagos de ONs",
        org: "Emisores privados",
        date,
        time: null,
        tickers: list.map((i) => i.ticker),
        ...dateFirmness([...list.map((i) => i.contractual)].sort()[0], date, added),
        facts: list.map((i) => ({
          label: `${i.ticker} (${issuers.get(i.ticker)})`,
          value: `${[i.interest > 0 && `renta ${formatNumberAR(i.interest, 3)}`, i.amortization > 0 && `capital ${formatNumberAR(i.amortization, 2)}`].filter(Boolean).join(" y ")} cada 100 VN. Registro: ${formatDateAR(i.record)}`,
        })),
        source: { name: "Prospectos de cada ON, en el catálogo de TURBONOS", url: null },
        checkedAt: todayISO,
      }
    );
  });
}

/** Pagos y fechas de registro desde hoy. Los que ya pasaron están en el histórico de cada bono. */
export function buildPaymentEvents(input: PaymentSources): CalendarEvent[] {
  const from = input.range.from > input.todayISO ? input.range.from : input.todayISO;
  const sources = { ...input, range: { ...input.range, from } };
  return [...treasuryEvents(sources), ...corporateEvents(sources)];
}
