import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import { historicalSettlementDate } from "@/engine/bondTrack";
import { cerReferenceDate } from "@/engine/cerProjection";
import { diffCalendarDays } from "@/engine/dcfEngine";
import { attributeBonds, type BondAttributionRow } from "@/engine/portfolio/bondAttribution";
import type { ContributionLeg } from "@/engine/portfolio/contribution";
import type { HeldPath } from "@/engine/portfolio/performance";
import { buildReturnPanel, pesosPer } from "@/engine/portfolio/returnPanel";
import { bondFlowsSince, exSessionOf, flowAmount } from "@/lib/pastBondFlows";
import type { PortfolioHistoryResponse, ReturnCurrency } from "@/types/portfolio";
import type { BondsCatalogFile } from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const bondBy = (ticker: string) => catalog.find((b) => b.ticker === ticker)!;
const CER_DAILY = 1.0008;

/** Ruedas de lunes a viernes del 2/10 al 18/12/2026. */
const dates: string[] = [];
for (let t = Date.UTC(2026, 9, 2); t <= Date.UTC(2026, 11, 18); t += 86_400_000) {
  if (new Date(t).getUTCDay() % 6 !== 0) dates.push(new Date(t).toISOString().slice(0, 10));
}
const cerOn = (iso: string) => 700 * CER_DAILY ** diffCalendarDays(dates[0], iso);

/** Precio con esa TIR, con los pagos que todavía incluye, en la unidad propia del bono. */
function priceAt(ticker: string, date: string, teaPct: number): number {
  const bond = bondBy(ticker);
  const settlement = historicalSettlementDate(date);
  return bondFlowsSince(bond, dates[0]).reduce((sum, f) => {
    const { exSession, paidOn } = exSessionOf(bond, f.date);
    const amount = f.usdAmount ?? flowAmount(f)!;
    return exSession > date ? sum + amount / (1 + teaPct / 100) ** (Math.max(0, diffCalendarDays(settlement, paidOn)) / 365) : sum;
  }, 0);
}

function panelOf(feed: string, prices: Array<number | null>, over: { usd?: boolean; mep?: number[]; official?: number[]; payments?: Array<{ date: string; amount: number }> } = {}) {
  const flat = (v: number) => dates.map(() => v);
  return buildReturnPanel({
    updatedAt: "",
    dates,
    prices: { [feed]: prices },
    currency: { [feed]: over.usd ? "USD" : "ARS" },
    payments: { [feed]: over.payments ?? [] },
    adjustments: [],
    lastTrades: {},
    missing: [],
    fx: { mep: over.mep ?? flat(1500), ccl: flat(1500), official: over.official ?? flat(1450) },
    cer: dates.map(cerOn),
    rates: { plazoFijo: flat(30), tamar: flat(35) },
  } satisfies PortfolioHistoryResponse);
}

/** 100 VN desde el cierre `base`, con lo que pagó afuera de la cuenta desde que se cobra. */
function attribute(key: string, panel: ReturnType<typeof panelOf>, currency: ReturnCurrency = "ARS", base = 0) {
  const [feed] = Object.keys(panel.history.prices);
  const isUsd = panel.history.currency[feed] === "USD";
  const to = pesosPer(panel, currency);
  let last = 0;
  const value = panel.history.prices[feed].map((p, i) => (last = p === null ? last : (p * (isUsd ? panel.history.fx.mep[i]! : 1)) / to[i]!));
  const paid = panel.history.payments[feed].reduce((s, p) => (p.date > dates[base] ? s + p.amount! : s), 0);
  const opening = value.map((_, i) => (i > base ? value[i - 1] : 0));
  const paysUsd = bondBy(key.split(":")[1]).type === "HARD_DOLLAR";
  const level = dates.map((_, i) => (paysUsd ? panel.history.fx.mep[i]! : 1) / to[i]!);
  const isSame = level.every((v) => Math.abs(v - level[0]) < 1e-12);
  const fxPnl = isSame || currency === "REAL" ? null : opening.reduce((s, v, i) => (i > base ? s + v * (level[i] / level[i - 1] - 1) : s), 0);
  const leg = { key, symbol: key.split(":")[1], name: "", holdingClass: "bond", familyLabel: "Bonos", isOpen: true, pnl: value.at(-1)! - value[base] + paid, capital: [value[base]], split: null } as ContributionLeg;
  return attributeBonds([leg], new Map<string, HeldPath>([[key, { opening, fxPnl }]]), panel, catalog, currency)!;
}

function expectCloses(r: BondAttributionRow) {
  expect(r.carry + (r.indexation ?? 0) + r.yieldMove + (r.fx ?? 0) + r.residual).toBeCloseTo(r.pnl, 8);
}

const lecap = catalog.find((b) => b.subType === "BONCAP" && b.maturityDate > "2027-03-01")!.ticker;
const half = Math.floor(dates.length / 2);

describe("attributeBonds", () => {
  it("con la TIR quieta, todo el resultado de una tasa fija es devengamiento", () => {
    const panel = panelOf(`bonds:${lecap}`, dates.map((d) => priceAt(lecap, d, 32)));
    const [row] = attribute(`bond:${lecap}:ars`, panel).rows;
    expectCloses(row);
    expect(row.carry).toBeCloseTo(row.pnl, 6);
    expect(row.yieldMove).toBeCloseTo(0, 6);
    expect(row).toMatchObject({ indexation: null, fx: null });
    expect(row.openedSessions).toBe(row.sessions);
  });

  it("una suba de la TIR resta por su lado, sin tocar el devengamiento anterior", () => {
    const quiet = priceAt(lecap, dates[half], 32);
    const panel = panelOf(`bonds:${lecap}`, dates.map((d, i) => priceAt(lecap, d, i < half ? 32 : 40)));
    const [row] = attribute(`bond:${lecap}:ars`, panel).rows;
    expectCloses(row);
    expect(row.yieldMove).toBeCloseTo(priceAt(lecap, dates[half], 40) - quiet, 6);
    expect(Math.abs(row.residual)).toBeLessThan(1e-6);
  });

  it("separa el ajuste por CER de la TIR real, también cuando el bono paga en el medio", () => {
    const bond = bondBy("TX28");
    const real = (iso: string) => cerOn(cerReferenceDate(iso, bond.cerLagBusinessDays)) / bond.cerBase!;
    const prices = dates.map((d) => priceAt("TX28", d, 7) * real(historicalSettlementDate(d)));
    const flow = bondFlowsSince(bond, dates[0]).find((f) => f.date === "2026-11-09")!;
    const { exSession, paidOn } = exSessionOf(bond, flow.date);
    const panel = panelOf("bonds:TX28", prices, { payments: [{ date: exSession, amount: flowAmount(flow)! * real(paidOn) }] });
    // Las primeras ruedas miran un CER anterior a la historia: se mide desde que se conoce.
    const base = 12;
    const [row] = attribute("bond:TX28:ars", panel, "ARS", base).rows;
    expectCloses(row);
    const start = prices[base];
    expect(row.carry / start).toBeGreaterThan(0.008);
    expect(row.indexation! / start).toBeGreaterThan(0.03);
    expect(Math.abs(row.yieldMove) / start).toBeLessThan(1e-6);
    // Lo que queda son los efectos cruzados y los días entre que el precio suelta el pago y se cobra.
    expect(Math.abs(row.residual) / start).toBeLessThan(5e-4);

    // En pesos reales, la inflación se lleva lo que sumó el ajuste.
    const [inReal] = attribute("bond:TX28:ars", panel, "REAL", base).rows;
    expect(inReal.fx).toBeLessThan(0);
    expect(Math.abs(inReal.indexation! + inReal.fx!) / start).toBeLessThan(2e-3);
  });

  it("deja en el residuo las ruedas sin CER conocido y lo cuenta", () => {
    const panel = panelOf("bonds:TX28", dates.map((d) => priceAt("TX28", d, 7) * 30));
    const [row] = attribute("bond:TX28:ars", panel).rows;
    expectCloses(row);
    expect(row.openedSessions).toBeLessThan(row.sessions);
  });

  it("lee la TIR en dólares aunque el bono se tenga en pesos, y el dólar va aparte", () => {
    const mep = dates.map((_, i) => 1400 + i * 5);
    const dollars = dates.map((d) => priceAt("AL30", d, 12));
    const inArs = attribute("bond:AL30:ars", panelOf("bonds:AL30", dollars.map((p, i) => p * mep[i]), { mep })).rows[0];
    const inUsd = attribute("bond:AL30:mep", panelOf("bonds:AL30D", dollars, { mep, usd: true }), "MEP").rows[0];
    expectCloses(inArs);
    expectCloses(inUsd);
    expect(inUsd.fx).toBeNull();
    expect(inUsd.carry).toBeCloseTo(inUsd.pnl, 6);
    // La TIR se busca con un margen de una millonésima en el precio.
    expect(inArs.yieldMove / inArs.pnl).toBeCloseTo(0, 4);
    expect(inArs.fx! / inArs.pnl).toBeGreaterThan(0.5);
    expect(Math.abs(inArs.residual / inArs.pnl)).toBeLessThan(0.01);
    expect(inArs.carry / dollars[0] / mep[0]).toBeGreaterThan(0.02);
  });

  it("junta las ruedas sin precio en la siguiente", () => {
    const panel = panelOf(`bonds:${lecap}`, dates.map((d, i) => (i > 3 && i < 8 ? null : priceAt(lecap, d, 32))));
    const [row] = attribute(`bond:${lecap}:ars`, panel).rows;
    expect(row.carry).toBeCloseTo(row.pnl, 6);
    expect(row.openedSessions).toBe(row.sessions);
  });

  it("mide el TY30P a su put", () => {
    const put = bondBy("TY30P").embeddedPut!;
    const { paidOn } = exSessionOf(bondBy("TY30P"), put.date);
    const held = bondFlowsSince(bondBy("TY30P"), dates[0]).filter((f) => f.date <= put.date);
    const toPut = (d: string) => {
      const settlement = historicalSettlementDate(d);
      return held.reduce((s, f) => {
        const flow = exSessionOf(bondBy("TY30P"), f.date);
        const amount = flowAmount(f)! + (flow.paidOn === paidOn ? put.strikePrice : 0);
        return flow.exSession > d ? s + amount / 1.35 ** (Math.max(0, diffCalendarDays(settlement, flow.paidOn)) / 365) : s;
      }, 0);
    };
    const base = dates.indexOf("2026-12-01");
    const [row] = attribute("bond:TY30P:ars", panelOf("bonds:TY30P", dates.map(toPut)), "ARS", base).rows;
    expect(row.carry).toBeCloseTo(row.pnl, 6);
  });

  it("no abre los que pagan una tasa variable, y lo dice", () => {
    const panel = panelOf("bonds:TXMJ9", dates.map(() => 120));
    const read = attribute("bond:TXMJ9:ars", panel);
    expect(read.rows).toEqual([]);
    expect(read.unopened).toEqual([{ key: "bond:TXMJ9:ars", symbol: "TXMJ9", reason: "variable" }]);
  });

  it("sigue al dólar oficial en los dollar-linked", () => {
    const official = dates.map((_, i) => 1400 + i * 2);
    const panel = panelOf("bonds:TZV27", dates.map((d, i) => priceAt("TZV27", d, 5) * official[i]), { official });
    const [row] = attribute("bond:TZV27:ars", panel).rows;
    expectCloses(row);
    expect(row.indexation).toBeGreaterThan(row.carry);
    expect(Math.abs(row.yieldMove)).toBeLessThan(1e-3);
    expect(Math.abs(row.residual / row.pnl)).toBeLessThan(0.01);
  });
});
