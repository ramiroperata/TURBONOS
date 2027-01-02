"use client";

import { useMemo, useState } from "react";
import type {
  BondCatalogItem,
  BondValuation,
  CorporateBondRow,
  MarketQuote,
  UsdPriceBasis,
} from "@/types/turbonos";
import { formatNumberAR, formatPct, formatCompactVolume } from "@/lib/format";
import { computeCanjeArbitrage } from "@/engine/marketSignalsEngine";
import {
  DEFAULT_TAX_PROFILE,
  TAX_CATEGORY_LABEL,
  rankByNetYield,
  taxTransparency,
  type NetYieldRowInput,
  type TaxProfile,
} from "@/engine/taxEngine";
import { tnaToTea } from "@/engine/decisionEngine";
import { atPutHorizon } from "@/engine/putHorizon";
import { DOLLAR_NAME } from "@/engine/yieldDisplay";
import { NumericInput } from "./NumericInput";
import { ModelTransparencyStrip } from "./ModelTransparencyStrip";
import { HeldMark } from "./HeldMark";
import { InfoTip } from "./InfoTip";

const cardClass =
  "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]";
const th = "px-2 py-2 text-right";

function tone(v: number | null): string {
  if (v === null) return "text-[var(--ink-muted)]";
  if (v > 0.02) return "text-[var(--signal-pos)]";
  if (v < -0.02) return "text-[var(--signal-neg)]";
  return "text-[var(--ink-secondary)]";
}

// ---------------------------------------------------------------------------
// Canje C ↔ D
// ---------------------------------------------------------------------------

export function CanjeArbitragePanel({
  quotes,
  catalog,
  canjePct,
  defaultCostPerLegPct,
}: {
  quotes: Record<string, MarketQuote>;
  catalog: BondCatalogItem[];
  canjePct: number | null;
  defaultCostPerLegPct: number;
}) {
  const [costOverride, setCostOverride] = useState<number | undefined>(undefined);
  const [transferCostPct, setTransferCostPct] = useState<number>(0);
  const costPerLegPct = costOverride ?? defaultCostPerLegPct;

  const res = useMemo(
    () => computeCanjeArbitrage({ quotes, catalog, costPerLegPct, transferCostPct }),
    [quotes, catalog, costPerLegPct, transferCostPct]
  );

  const headline =
    res.bestCToD && res.bestCToD.cToDNetPct > 0
      ? `Con dólares en el exterior conviene comprar ${res.bestCToD.tickerC} y vender ${res.bestCToD.tickerD}: +${formatNumberAR(res.bestCToD.cToDNetPct, 2)}% neto en dólares locales.`
      : res.bestDToC && res.bestDToC.dToCNetPct > -0.5
        ? `Girar al exterior sale barato: comprando ${res.bestDToC.tickerD} y vendiendo ${res.bestDToC.tickerC} perdés solo ${formatNumberAR(Math.abs(res.bestDToC.dToCNetPct), 2)}%.`
        : "Sin arbitraje de canje después de costos.";

  return (
    <section className={cardClass}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-0.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              Arbitraje de canje (Cable ↔ MEP)
            </h3>
            <InfoTip label="Arbitraje de canje">Se usan solo especies con precio propio en el feed.</InfoTip>
          </div>
          <p className="mt-0.5 text-[0.6875rem] text-[var(--ink-muted)]">
            Canje actual {canjePct !== null ? <strong className="font-mono">{formatPct(canjePct, 2)}</strong> : "—"}.{" "}
            {headline}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[0.6875rem] text-[var(--ink-muted)]">
          <label className="flex items-center gap-1">
            Costo/punta
            <NumericInput
              value={costPerLegPct}
              onChange={setCostOverride}
              decimals={3}
              suffix="%"
              className="w-[4.75rem]"
              ariaLabel="Costo por punta"
            />
          </label>
          <label className="flex items-center gap-1">
            Transferencia
            <NumericInput
              value={transferCostPct}
              onChange={(v) => setTransferCostPct(v ?? 0)}
              decimals={3}
              suffix="%"
              className="w-[4.75rem]"
              ariaLabel="Costo de transferencia"
            />
          </label>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[47.5rem] border-collapse text-xs">
          <thead>
            <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              <th className="py-2 pl-3 pr-2 text-left">Bono</th>
              <th className={th}>C bid / ask</th>
              <th className={th}>D bid / ask</th>
              <th className={th}>Canje implícito</th>
              <th className={th} title="Comprar C al ask y vender D al bid, neto">C → D neto</th>
              <th className={th} title="Comprar D al ask y vender C al bid, neto">D → C neto</th>
              <th className="py-2 pl-2 pr-3 text-right">Vol. C</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
            {res.rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-4 text-center font-sans text-[var(--ink-muted)]">
                  No hay especies con puntas C y D en el feed.
                </td>
              </tr>
            ) : (
              res.rows.map((r) => (
                <tr key={r.ticker}>
                  <td className="whitespace-nowrap py-2 pl-3 pr-2 font-bold text-[var(--ink-primary)]">
                    {r.ticker} <HeldMark ticker={r.ticker} />
                  </td>
                  <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                    {formatNumberAR(r.bidC, 2)} / {formatNumberAR(r.askC, 2)}
                  </td>
                  <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                    {formatNumberAR(r.bidD, 2)} / {formatNumberAR(r.askD, 2)}
                  </td>
                  <td className="px-2 py-2 text-right text-[var(--ink-primary)]">{formatPct(r.impliedCanjePct, 2)}</td>
                  <td className={`px-2 py-2 text-right font-semibold ${tone(r.cToDNetPct)}`}>
                    {formatPct(r.cToDNetPct, 2, true)}
                  </td>
                  <td className={`px-2 py-2 text-right font-semibold ${tone(r.dToCNetPct)}`}>
                    {formatPct(r.dToCNetPct, 2, true)}
                  </td>
                  <td className="py-2 pl-2 pr-3 text-right text-[var(--ink-muted)]">
                    {r.volumeC !== null ? formatCompactVolume(r.volumeC) : "—"}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[0.6875rem] text-[var(--ink-muted)]">
        Las personas jurídicas tienen restricción cruzada de 90 días con el MLC y parking: validá antes de
        operar. Las especies C fuera de AL30C/GD30C suelen tener muy poca profundidad.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// TIR neta de impuestos
// ---------------------------------------------------------------------------

export function NetYieldPanel({
  valuations,
  corporateRows,
  usdPriceBasis,
  caucion30dTna,
}: {
  valuations: BondValuation[];
  corporateRows: CorporateBondRow[];
  usdPriceBasis: UsdPriceBasis;
  caucion30dTna: number | null;
}) {
  const [profile, setProfile] = useState<TaxProfile>(DEFAULT_TAX_PROFILE);
  const [currency, setCurrency] = useState<"USD" | "ARS">("USD");

  const inputs = useMemo<NetYieldRowInput[]>(() => {
    const out: NetYieldRowInput[] = [];
    for (const base of valuations) {
      if (base.isAnomalousQuote) continue;
      const v = atPutHorizon(base);
      const isUsd = v.bond.type === "HARD_DOLLAR" || v.bond.type === "BOPREAL";
      if (currency === "USD" && isUsd && v.impliedTEA !== null) {
        out.push({
          ticker: v.quoteTicker,
          label: v.bond.type === "BOPREAL" ? "BOPREAL" : `Soberano Ley ${v.bond.law ?? "—"}`,
          currency: "USD",
          category: "titulo_publico",
          grossYieldPct: v.impliedTEA,
          modifiedDuration: v.modifiedDuration,
        });
      }
      if (currency === "ARS" && v.bond.type === "FIXED" && v.impliedTEA !== null && v.daysToMaturity >= 15) {
        out.push({
          ticker: v.quoteTicker,
          label: v.putHorizon ? "BONTE al put" : (v.bond.subType ?? "LECAP"),
          currency: "ARS",
          category: "titulo_publico",
          grossYieldPct: v.impliedTEA,
          modifiedDuration: v.modifiedDuration,
        });
      }
    }
    if (currency === "USD") {
      for (const r of corporateRows) {
        if (r.impliedTirTeaPct === null) continue;
        out.push({
          ticker: r.displayTicker,
          label: `ON ${r.item.issuer}`,
          currency: "USD",
          category: "on_usd",
          grossYieldPct: r.impliedTirTeaPct,
          modifiedDuration: r.modifiedDuration,
        });
      }
    }
    if (currency === "ARS" && caucion30dTna !== null) {
      out.push({
        ticker: "Caución 30d",
        label: "Caución colocadora",
        currency: "ARS",
        category: "caucion",
        grossYieldPct: tnaToTea(caucion30dTna, 30),
        modifiedDuration: null,
      });
    }
    return out;
  }, [valuations, corporateRows, caucion30dTna, currency]);

  const rows = useMemo(() => rankByNetYield(inputs, profile), [inputs, profile]);
  const taxInfo = useMemo(() => taxTransparency(profile, rows), [profile, rows]);

  const setKind = (kind: TaxProfile["kind"]) =>
    setProfile((p) => ({ ...p, kind, gananciasPct: kind === "PJ" ? 35 : p.gananciasPct }));

  return (
    <section className={cardClass}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-0.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              TIR neta de impuestos
            </h3>
            <InfoTip label="TIR neta de impuestos">
              <p>
                Ranking después de Ganancias y Bienes Personales según tu perfil.
                {currency === "USD" && ` Precios en ${DOLLAR_NAME[usdPriceBasis]}: lo que no cotiza ahí no aparece.`}
              </p>
              <p className="mt-1.5">
                Bienes Personales se resta como costo anual sobre el valor de la tenencia. Mantener caución o
                saldo líquido al 31/12 también tributa BP: conviene rotar a instrumentos exentos antes del cierre.
              </p>
            </InfoTip>
          </div>
          <p className="mt-0.5 text-[0.6875rem] text-[var(--ink-muted)]">
            Aproximación del período fiscal 2026: validalo con tu contador.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[0.6875rem] text-[var(--ink-muted)]">
          <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5">
            {(["USD", "ARS"] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCurrency(c)}
                className={`rounded-md px-2 py-0.5 font-mono font-semibold cursor-pointer ${currency === c ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs" : "text-[var(--ink-muted)]"}`}
              >
                {c}
              </button>
            ))}
          </div>
          <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5">
            {(
              [
                ["PH", "Persona humana"],
                ["PJ", "Empresa"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                className={`rounded-md px-2 py-0.5 font-semibold cursor-pointer ${profile.kind === k ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs" : "text-[var(--ink-muted)]"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {profile.kind === "PH" && (
            <label className="flex items-center gap-1">
              Bienes Personales
              <select
                value={profile.bienesPersonalesPct}
                onChange={(e) => setProfile((p) => ({ ...p, bienesPersonalesPct: Number(e.target.value) }))}
                className="rounded border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-1 py-0.5 font-mono"
                aria-label="Alícuota de Bienes Personales"
              >
                <option value={0}>bajo el MNI</option>
                <option value={0.5}>0,50%</option>
                <option value={0.75}>0,75%</option>
              </select>
            </label>
          )}
          {profile.kind === "PH" && (
            <label
              className="flex items-center gap-1"
              title="El cedular de 5%/15% está derogado desde 2020 (Ley 27.541). Si la caución tributa por escala o queda exenta como un plazo fijo es discutido: confirmalo con tu contador."
            >
              Caución
              <select
                value={profile.caucionTreatment ?? "escala"}
                onChange={(e) =>
                  setProfile((p) => ({
                    ...p,
                    caucionTreatment: e.target.value === "exenta" ? "exenta" : "escala",
                  }))
                }
                className="rounded border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-1 py-0.5"
                aria-label="Tratamiento de la caución en Ganancias"
              >
                <option value="escala">por escala</option>
                <option value="exenta">exenta</option>
              </select>
            </label>
          )}
          <label className="flex items-center gap-1">
            Ganancias
            <NumericInput
              value={profile.gananciasPct}
              onChange={(v) => v !== undefined && setProfile((p) => ({ ...p, gananciasPct: v }))}
              decimals={1}
              suffix="%"
              className="w-14"
              ariaLabel="Alícuota de Ganancias"
            />
          </label>
        </div>
      </div>
      <ModelTransparencyStrip transparency={taxInfo} className="mb-3" />
      <div className="max-h-[30rem] overflow-auto">
        <table className="w-full min-w-[40rem] border-collapse text-xs">
          <thead className="sticky top-0 bg-[var(--surface-panel)]">
            <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              <th className="py-2 pl-3 pr-2 text-left">Instrumento</th>
              <th className="px-2 py-2 text-left">Tipo</th>
              <th className={th}>MD</th>
              <th className={th}>TIR bruta</th>
              <th className="px-2 py-2 text-left">Tratamiento</th>
              <th className={th} title="(TIR bruta − TIR neta) × 10.000">Arrastre</th>
              <th className="py-2 pl-2 pr-3 text-right">TIR neta</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hairline)]">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-4 text-center text-[var(--ink-muted)]">
                  Sin instrumentos con TIR.
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr key={`${r.ticker}-${r.category}`}>
                  <td className="whitespace-nowrap py-2 pl-3 pr-2 font-mono font-bold text-[var(--ink-primary)]">
                    {r.ticker} <HeldMark ticker={r.ticker} />
                  </td>
                  <td className="px-2 py-2 text-[var(--ink-secondary)]">
                    {r.label}
                    <span className="ml-1 text-[0.625rem] text-[var(--ink-muted)]">({TAX_CATEGORY_LABEL[r.category]})</span>
                  </td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums text-[var(--ink-muted)]">
                    {r.modifiedDuration != null ? formatNumberAR(r.modifiedDuration, 2) : "—"}
                  </td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                    {formatPct(r.grossYieldPct, 2)}
                  </td>
                  <td className={`px-2 py-2 text-[0.6875rem] ${r.taxDragPct > 0 ? "text-[var(--signal-warn)]" : "text-[var(--signal-pos)]"}`}>
                    {r.treatment}
                  </td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums text-[var(--ink-muted)]">
                    {r.taxDragBps > 0.5 ? `${formatNumberAR(r.taxDragBps, 0)} pb` : "—"}
                  </td>
                  <td className="py-2 pl-2 pr-3 text-right font-mono font-bold tabular-nums text-[var(--ink-primary)]">
                    {formatPct(r.netYieldPct, 2)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
