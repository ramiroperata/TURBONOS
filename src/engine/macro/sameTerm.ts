import { isThin, isZeroCoupon, THIN_USD } from "@/engine/macro/election";
import { cerOfficialPeriod, iterateCerPeriods, lastKnownCerDate } from "@/engine/cerProjection";
import { a3500AnchorDate, getMacroForMonth, getSettlementDateTPlus1, iterateMonthlySegments, projectA3500Fixing, resolveBondCer, teaToTem } from "@/engine/dcfEngine";
import { computeBreakevenInflationCurve, computeImpliedDevaluationCurve, type FixedReference } from "@/engine/strategyEngine";
import type { DeskAssumptions } from "@/engine/macro/deskAssumptions";
import { shiftMonth } from "@/engine/macro/months";
import { computeRofexCurveMetrics, resolveFutureForBond } from "@/engine/syntheticsEngine";
import { adjustFollowingBusinessDay, subArgBusinessDays } from "@/lib/calendarAR";
import { DAYS_PER_MONTH } from "@/lib/dayCount";
import { hasTwoSidedBook } from "@/lib/quoteMid";
import type { MacroPoint } from "@/types/macro";
import type { BondType, BondValuation, MonthlyMacroPoint, RemDefaults, RofexFutureQuote, ScenarioAssumptions } from "@/types/turbonos";

/**
 * Tasa fija, CER y dólar linked que vencen el mismo día: con qué inflación, con qué dólar y con qué
 * suba del dólar por encima de la inflación pagan lo mismo.
 *
 * Los empates son los de la vista Estrategias. Lo que se agrega acá es juntarlos por vencimiento y
 * despejar la inflación de los meses que todavía no se publicaron: una parte del CER de cada bono ya
 * se conoce, y promediarla con el resto esconde lo que de verdad tiene que pasar.
 */

export interface TermBond {
  ticker: string;
  /** TEM la tasa fija; TEA sobre CER o en dólares, los otros dos. En %. */
  ratePct: number;
  /** Se operó tan poco en la rueda que el precio es una referencia. */
  thin: boolean;
}

/** Lo que espera el REM. */
export interface Expected {
  value: number;
  /** Usa algún mes que la encuesta no releva: va el ritmo parejo que completa su pronóstico a 12 meses. */
  estimated: boolean;
}

/** Con qué valor da lo mismo un bono que el otro. */
export interface Tie {
  value: number;
  /** Según de qué lado de las puntas se opere cada uno: en el medio, el cambio no paga lo que cuesta. null si falta alguna. */
  range: { min: number; max: number } | null;
}

export type TermKind = "fixed" | "cer" | "linked";

/**
 * Qué pasa con cada bono si se cumplen la inflación y el dólar de la mesa. Los meses que no cargó van con
 * el REM, y ahí el número es estimado. null donde tampoco llega el REM.
 */
export interface AssumedTerm {
  /** Entra al menos un mes de los que cargó la mesa. Si no, todo es del REM. */
  isOwn: boolean;
  /** Inflación promedio de los datos que faltan publicar: se compara con la que empata. */
  inflation: Expected | null;
  /** Dólar del día en que el linked lo fija: se compara con el que empata. */
  dollar: Expected | null;
  /** Suba del dólar por encima de la inflación, en % anual. */
  realDollar: Expected | null;
  /** Lo que rinde cada uno en pesos, como TEM en %. La tasa fija no depende de ningún supuesto. */
  pesos: { cer: Expected | null; linked: Expected | null };
  /**
   * El que paga más. Van varios si pasar de uno al otro, comprando y vendiendo en las puntas, no deja nada.
   * null si a alguno le falta una punta o la cuenta.
   */
  best: readonly TermKind[] | null;
}

export interface SameTermRow {
  /** Vencimiento de los bonos. */
  date: string;
  days: number;
  /** `ticker` en null: ningún bono a tasa fija vence ese día y la tasa sale de la curva. null: la curva no llega. */
  fixed: { ticker: string | null; temPct: number; thin: boolean } | null;
  cer: TermBond | null;
  linked: TermBond | null;
  /** Inflación promedio, en % mensual, de los datos que faltan publicar y que el bono CER llega a cobrar. */
  inflation: (Tie & { months: string[]; rem: Expected | null }) | null;
  /** El CER que cobra el bono ya está publicado: no hay inflación por estimar. */
  cerKnown: boolean;
  /** Dólar oficial del día en que el linked lo fija, tres hábiles antes de pagar. El futuro y el REM van llevados a ese día. */
  dollar: (Tie & { future: number | null; rem: Expected | null }) | null;
  /** Suba del dólar por encima de la inflación, en % anual. */
  realDollar: (Tie & { rem: Expected | null }) | null;
  /** Lo que rinde cada uno en pesos, como TEM en %. */
  pesos: { cerRem: Expected | null; linkedRem: Expected | null; linkedFuture: number | null };
  /** La misma cuenta con los supuestos de la mesa. */
  assume: (desk: Pick<DeskAssumptions, "inflation" | "dollar">) => AssumedTerm;
}

export interface SameTermReading {
  /** Un renglón por vencimiento con al menos dos de los tres para comparar. */
  rows: SameTermRow[];
  /** Todas las Lecaps y Boncaps, para dibujar la curva. */
  fixed: ReadonlyArray<{ ticker: string; date: string; temPct: number }>;
}

/** Un mes que aporta menos que esto de su inflación no se nombra: es el día o dos que agrega el rezago. */
const MIN_MONTH_SHARE = 0.1;
/** Más corto, un centavo del precio mueve décimas de tasa. Es el corte de los empates de Estrategias. */
const MIN_DAYS = 15;

const annual = (total: number, days: number) => (Math.pow(total, 365 / days) - 1) * 100;
const temOf = (total: number, days: number) => teaToTem(annual(total, days));
const daysBetween = (fromISO: string, toISO: string) => (Date.parse(toISO) - Date.parse(fromISO)) / 86_400_000;
const growthOf = (teaPct: number, days: number) => Math.pow(1 + teaPct / 100, days / 365);

/** Los futuros vencen el último hábil del mes. */
const contractDate = (month: string) => subArgBusinessDays(`${shiftMonth(month, 1)}-01`, 1);

/**
 * El dólar oficial de una fecha con el sendero de la mesa. Se mide como los futuros: de un vencimiento al
 * siguiente, por mes de 30,4 días, y el primero desde la liquidación. Lo que la mesa no cargó sube como en
 * el REM, desde el último A3500 publicado. null si no hay ni uno ni otro.
 */
function assumedDollar(input: {
  spot: number;
  /** Fecha del último A3500. */
  anchorISO: string;
  settlementISO: string;
  untilISO: string;
  desk: DeskAssumptions["dollar"];
  remPct: (month: string) => number | null;
}): Expected | null {
  const { spot, anchorISO, settlementISO, untilISO, desk, remPct } = input;
  let value = spot;
  let estimated = false;
  let start = anchorISO;
  for (let month = anchorISO.slice(0, 7); start < untilISO; month = shiftMonth(month, 1)) {
    const end = [contractDate(month), untilISO].sort()[0];
    const own = desk[month];
    if (own !== undefined) {
      const from = start < settlementISO ? settlementISO : start;
      value *= Math.pow(1 + own / 100, Math.max(0, daysBetween(from, end)) / DAYS_PER_MONTH);
    } else {
      for (const { month: calendarMonth, days, daysInMonth } of iterateMonthlySegments(start, end)) {
        const pct = remPct(calendarMonth);
        if (pct === null) return null;
        value *= Math.pow(1 + pct / 100, days / daysInMonth);
      }
      estimated ||= daysBetween(start, end) >= DAYS_PER_MONTH * MIN_MONTH_SHARE;
    }
    if (end > start) start = end;
  }
  return { value, estimated };
}

/** Cuánto se aparta cada punta del precio con el que se midió la tasa. null sin las dos. */
function book(v: BondValuation): { bid: number; ask: number } | null {
  if (!v.marketPrice || !hasTwoSidedBook(v.quote)) return null;
  return { bid: v.quote!.bid! / v.marketPrice, ask: v.quote!.ask! / v.marketPrice };
}

/** Con un solo pago, lo que rinde un bono es inverso a su precio: el empate se corre con las puntas de los dos. */
function rangeOf(bought: BondValuation, sold: BondValuation | "curva", at: (factor: number) => number): Tie["range"] {
  const own = book(bought);
  // Donde la tasa fija sale de la curva no hay puntas propias: cuentan las del otro bono.
  const other = sold === "curva" ? { bid: 1, ask: 1 } : book(sold);
  return own && other ? { min: at(own.bid / other.ask), max: at(own.ask / other.bid) } : null;
}

/** El que más paga, y los que quedan tan cerca que venderlos al bid para comprarlo al ask no deja nada. */
function bestOf(offers: ReadonlyArray<{ kind: TermKind; total: number | null; book: { bid: number; ask: number } | null }>): TermKind[] | null {
  const ready = offers.flatMap(({ kind, total, book }) => (total === null || !book ? [] : [{ kind, total, ...book }]));
  if (ready.length < offers.length || ready.length < 2) return null;
  const top = ready.reduce((best, offer) => (offer.total > best.total ? offer : best));
  return ready.filter((o) => o === top || top.total / top.ask <= o.total / o.bid).map((o) => o.kind);
}

export function buildSameTerm(input: {
  /** Valuados a precio medio. */
  valuations: readonly BondValuation[];
  /** Con la serie del CER. */
  rem: RemDefaults;
  scenario: ScenarioAssumptions;
  valuationDateISO: string;
  /** Curva de Lecaps. null si faltan precios. */
  fixedReference: FixedReference | null;
  /** Inflación mensual del INDEC. */
  published: readonly MacroPoint[];
  /** Los meses que releva la encuesta del REM: los demás son un ritmo parejo que completa el año. */
  surveyed: { inflation: readonly MacroPoint[]; dollar: readonly MacroPoint[] };
  remPath: readonly Pick<MonthlyMacroPoint, "month" | "inflationMonthlyPct" | "devalMonthlyPct">[];
  futures: readonly RofexFutureQuote[];
  sessionElapsed?: number;
}): SameTermReading {
  const { rem, scenario, valuationDateISO, fixedReference, remPath, sessionElapsed = 1 } = input;
  const settlementISO = getSettlementDateTPlus1(valuationDateISO);
  const spot = scenario.fxA3500Current;
  const thin = (v: BondValuation) => isThin(v.quote, spot, THIN_USD * sessionElapsed);
  const usable = input.valuations.filter((v) => isZeroCoupon(v.bond) && !v.isAnomalousQuote && !v.quoteQuality?.excludedFromCurve);
  const ofType = (type: BondType) => new Map(usable.filter((v) => v.bond.type === type).map((v) => [v.bond.maturityDate, v]));
  const fixedBonds = ofType("FIXED");
  const cerBonds = ofType("CER");
  const linkedBonds = ofType("DOLLAR_LINKED");

  // Los meses publicados van por delante del sendero: así ninguno se toma como pendiente ni al revés.
  const tamarTNA = scenario.longTerm.tamarTNA;
  const official = new Map(input.published.map(([date, pct]) => [date.slice(0, 7), pct]));
  // El CER que ya se conoce alcanza para saber hasta qué mes salió el IPC, aunque el INDEC no responda.
  const lastPublished = [[...official.keys()].at(-1) ?? "", cerOfficialPeriod(lastKnownCerDate(rem)).ipcMonth].sort()[1];
  const published = [...new Map([...Object.entries(rem.ipcByMonth ?? {}), ...official])]
    .filter(([month]) => month <= lastPublished)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, pct]) => ({ month, inflationMonthlyPct: pct, devalMonthlyPct: 0, tamarTNA }));
  const surveyedInflation = new Map(input.surveyed.inflation.map(([date, pct]) => [date.slice(0, 7), pct]));
  const lastSurveyedDollar = input.surveyed.dollar.at(-1)?.[0].slice(0, 7) ?? "";
  const lastRemMonth = remPath.at(-1)?.month ?? "";
  // El sendero cargado arranca en el mes en curso: el dato del mes pasado puede no haber salido, y está en la encuesta.
  const remInflation = new Map([...remPath.map((m) => [m.month, m.inflationMonthlyPct] as const), ...surveyedInflation]);
  const remScenario: ScenarioAssumptions = {
    ...scenario,
    monthly: [
      ...published,
      ...[...remInflation]
        .filter(([month]) => month > lastPublished)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, inflationMonthlyPct]) => ({ month, inflationMonthlyPct, devalMonthlyPct: 0, tamarTNA })),
    ],
  };
  /** Sin inflación en lo que falta publicar: queda lo que el CER ya tiene asegurado. */
  const knownOnly: ScenarioAssumptions = { ...scenario, monthly: published, longTerm: { ...scenario.longTerm, inflationMonthlyPct: 0 } };
  /** Cuánto sube el CER que cobra el bono, de la liquidación al vencimiento. */
  const cerGrowth = (v: BondValuation, payDate: string, path: ScenarioAssumptions) =>
    resolveBondCer(v.bond, rem, path, payDate, settlementISO).cerValue / resolveBondCer(v.bond, rem, path, settlementISO).cerValue;

  const common = {
    valuations: usable,
    catalog: [],
    quotes: {},
    rem,
    globalScenario: scenario,
    // El dólar del REM va con su propio sendero: los meses publicados no traen dólar.
    expectations: { ...scenario, monthly: remPath.map((m) => ({ ...m, tamarTNA })) },
    valuationDateISO,
  };
  const inflationRows = fixedReference ? computeBreakevenInflationCurve({ ...common, fixedReference }) : [];
  const dollarRows = fixedReference ? computeImpliedDevaluationCurve({ ...common, fixedReference }) : [];
  const curve = computeRofexCurveMetrics([...input.futures], spot, settlementISO);
  const remPct = (month: string) => (month > lastRemMonth ? null : getMacroForMonth(month, common.expectations).devalMonthlyPct);

  const dates = [...new Set([...cerBonds.keys(), ...linkedBonds.keys()])].sort();
  const rows = dates.flatMap((date): SameTermRow[] => {
    const cer = cerBonds.get(date);
    const linked = linkedBonds.get(date);
    const cerTie = inflationRows.find((r) => r.ticker === cer?.bond.ticker && r.fixedRefSource === "fixed_curve");
    const dollarTie = dollarRows.find((r) => r.ticker === linked?.bond.ticker && r.arsRefSource === "fixed_curve");
    const days = (cer ?? linked)!.daysToMaturity;
    const fixedTeaPct = cerTie?.fixedRefTeaPct ?? dollarTie?.arsRefTeaPct ?? null;
    if (days < MIN_DAYS || (fixedTeaPct === null && !(cer && linked))) return [];
    const payDate = adjustFollowingBusinessDay(date);
    const fixed = fixedBonds.get(date);
    const realTeaPct = cer?.realTIR ?? null;
    const dollarTeaPct = linked?.usdOfficialTIR ?? null;

    let inflation: SameTermRow["inflation"] = null;
    let cerKnown = false;
    let remGrowth: Expected | null = null;
    let pendingMonths: readonly string[] = [];
    /** Lo mismo con la inflación de la mesa: cuánto sube el CER, y a qué promedio mensual equivale. */
    let growthWith: ((desk: DeskAssumptions["inflation"]) => { growth: Expected; average: number | null } | null) | null = null;
    if (cer && realTeaPct !== null) {
      const known = cerGrowth(cer, payDate, knownOnly);
      const refDate = (iso: string) => resolveBondCer(cer.bond, rem, knownOnly, iso, settlementISO).cerRefDate;
      const pending = iterateCerPeriods(refDate(settlementISO), refDate(payDate)).filter((p) => p.ipcMonth > lastPublished);
      const months = pending.filter((p) => p.days >= p.periodDays * MIN_MONTH_SHARE).map((p) => p.ipcMonth);
      cerKnown = months.length === 0;
      pendingMonths = months;
      if (pending.every((p) => remInflation.has(p.ipcMonth))) {
        remGrowth = { value: cerGrowth(cer, payDate, remScenario), estimated: months.some((m) => !surveyedInflation.has(m)) };
      }
      // Con inflación pareja x en lo que falta, el CER crece known × (1 + x)^weight.
      const weight = pending.reduce((sum, p) => sum + p.days / p.periodDays, 0);
      const monthly = (growth: number) => (Math.pow(growth / known, 1 / weight) - 1) * 100;
      growthWith = (desk) => {
        let growth = known;
        for (const { ipcMonth, days: covered, periodDays } of pending) {
          const pct = desk[ipcMonth] ?? remInflation.get(ipcMonth);
          if (pct === undefined) return null;
          growth *= Math.pow(1 + pct / 100, covered / periodDays);
        }
        return { growth: { value: growth, estimated: months.some((m) => desk[m] === undefined) }, average: cerKnown ? null : monthly(growth) };
      };
      if (!cerKnown && cerTie) {
        const total = growthOf(cerTie.beiTeaPct, cerTie.horizonDays);
        inflation = {
          value: monthly(total),
          range: rangeOf(cer, fixed ?? "curva", (factor) => monthly(total * factor)),
          months,
          rem: remGrowth && { value: monthly(remGrowth.value), estimated: remGrowth.estimated },
        };
      }
    }

    let dollar: SameTermRow["dollar"] = null;
    let remDollar: Expected | null = null;
    let future: number | null = null;
    let fixingMonth = "";
    let dollarWith: ((desk: DeskAssumptions["dollar"]) => Expected | null) | null = null;
    if (linked && dollarTeaPct !== null) {
      const month = date.slice(0, 7);
      const atMaturity = dollarRows.find((r) => r.ticker === linked.bond.ticker)?.scenarioFxAtMaturity;
      remDollar = atMaturity && month <= lastRemMonth ? { value: atMaturity, estimated: month > lastSurveyedDollar } : null;
      const { fxFixDate } = projectA3500Fixing(rem, scenario, payDate, settlementISO);
      const match = resolveFutureForBond({
        bondMaturityISO: fxFixDate,
        bondDays: daysBetween(settlementISO, fxFixDate),
        curve,
        spotA3500: spot,
        matchMode: "interpolated",
        side: "sell",
        priceBasis: "mid",
      });
      future = match?.price ?? null;
      fixingMonth = fxFixDate.slice(0, 7);
      dollarWith = (desk) => assumedDollar({ spot, anchorISO: a3500AnchorDate(rem, settlementISO), settlementISO, untilISO: fxFixDate, desk, remPct });
      if (dollarTie) {
        const value = dollarTie.impliedFxAtMaturity;
        dollar = { value, range: rangeOf(linked, fixed ?? "curva", (factor) => value * factor), future, rem: remDollar };
      }
    }

    let realDollar: SameTermRow["realDollar"] = null;
    if (cer && linked && realTeaPct !== null && dollarTeaPct !== null && !cerKnown) {
      const total = growthOf(realTeaPct, days) / growthOf(dollarTeaPct, days);
      realDollar = {
        value: annual(total, days),
        range: rangeOf(linked, cer, (factor) => annual(total * factor, days)),
        rem:
          remDollar && remGrowth
            ? { value: annual(remDollar.value / spot / remGrowth.value, days), estimated: remDollar.estimated || remGrowth.estimated }
            : null,
      };
    }

    const inPesos = (teaPct: number | null, growth: number | null) =>
      teaPct === null || growth === null ? null : temOf(growthOf(teaPct, days) * growth, days);
    const expected = (value: number | null, from: Expected | null): Expected | null => (value === null || !from ? null : { value, estimated: from.estimated });

    const assume: SameTermRow["assume"] = (desk) => {
      const path = growthWith?.(desk.inflation) ?? null;
      const cpi = path?.growth ?? null;
      const fx = dollarWith?.(desk.dollar) ?? null;
      /** Pesos al vencimiento por cada peso puesto a precio medio. */
      const total = (teaPct: number | null, growth: number | null) => (teaPct === null || growth === null ? null : growthOf(teaPct, days) * growth);
      const offers: ReadonlyArray<{ kind: TermKind; total: number | null; book: ReturnType<typeof book> }> = [
        // Donde la tasa fija sale de la curva no hay puntas propias: cuentan las del otro bono.
        ...(fixedTeaPct === null ? [] : [{ kind: "fixed" as const, total: total(fixedTeaPct, 1), book: fixed ? book(fixed) : { bid: 1, ask: 1 } }]),
        ...(cer ? [{ kind: "cer" as const, total: total(realTeaPct, cpi && cpi.value), book: book(cer) }] : []),
        ...(linked ? [{ kind: "linked" as const, total: total(dollarTeaPct, fx && fx.value / spot), book: book(linked) }] : []),
      ];
      return {
        isOwn:
          pendingMonths.some((m) => desk.inflation[m] !== undefined) || Object.keys(desk.dollar).some((m) => m >= settlementISO.slice(0, 7) && m <= fixingMonth),
        inflation: cpi && path!.average !== null ? { value: path!.average, estimated: cpi.estimated } : null,
        dollar: fx,
        realDollar: cpi && fx && !cerKnown ? { value: annual(fx.value / spot / cpi.value, days), estimated: cpi.estimated || fx.estimated } : null,
        pesos: { cer: expected(inPesos(realTeaPct, cpi && cpi.value), cpi), linked: expected(inPesos(dollarTeaPct, fx && fx.value / spot), fx) },
        best: bestOf(offers),
      };
    };
    return [
      {
        date,
        days,
        fixed: fixedTeaPct === null ? null : { ticker: fixed?.bond.ticker ?? null, temPct: teaToTem(fixedTeaPct), thin: fixed ? thin(fixed) : false },
        cer: cer && realTeaPct !== null ? { ticker: cer.bond.ticker, ratePct: realTeaPct, thin: thin(cer) } : null,
        linked: linked && dollarTeaPct !== null ? { ticker: linked.bond.ticker, ratePct: dollarTeaPct, thin: thin(linked) } : null,
        inflation,
        cerKnown,
        dollar,
        realDollar,
        pesos: {
          cerRem: expected(inPesos(realTeaPct, remGrowth?.value ?? null), remGrowth),
          linkedRem: expected(inPesos(dollarTeaPct, remDollar && remDollar.value / spot), remDollar),
          linkedFuture: inPesos(dollarTeaPct, future && future / spot),
        },
        assume,
      },
    ];
  });
  const fixed = [...fixedBonds.values()].flatMap((v) =>
    v.impliedTEA === null || v.daysToMaturity < MIN_DAYS ? [] : [{ ticker: v.bond.ticker, date: v.bond.maturityDate, temPct: teaToTem(v.impliedTEA) }]
  );
  return { rows, fixed: fixed.sort((a, b) => a.date.localeCompare(b.date)) };
}
