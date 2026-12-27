"use client";

import { cedearSpeciesFx, type SpeciesFx } from "@/engine/equity/cedearSpecies";
import { newYorkLink } from "@/engine/equity/equityRows";
import { MAX_FX_GAP_PCT } from "@/engine/equity/impliedFx";
import { cedearOf, newYorkSymbol } from "@/lib/equity/cedears";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import type { AdrLink, DataSource } from "@/types/equityData";
import type { EquityPanelResponse, EquityQuote, EquityRow } from "@/types/equity";
import { CardNote, Figures, MacroCard, type Figure } from "../macro/parts";
import { HowItWorks } from "../macro/TrendBlock";
import { priceText } from "./EquityChart";
import type { EquitySession } from "./equityParts";
import { ratioText, RatioNotices } from "./RatioNotices";

const NO_DATA = "sin dato";
const arsText = (value: number | null | undefined) => (value == null ? NO_DATA : formatMoney(value, "ARS"));

/** Dólar del papel, el de los bonos y la diferencia. `why`: por qué falta. */
const impliedFigures = (row: EquityRow | null, ccl: number | null, why?: string): Figure[] => [
  { label: "Dólar implícito", value: arsText(row?.implied?.implied), hint: row?.implied ? undefined : why },
  { label: "CCL de los bonos", value: arsText(ccl) },
  {
    label: "Diferencia",
    value: row?.implied?.gapPct == null ? NO_DATA : formatPct(row.implied.gapPct, 2, true),
    hint: row?.implied?.isOff ? `más de ${MAX_FX_GAP_PCT}%: revisá si el precio es de hoy` : undefined,
  },
];

/** La cuenta a la vista: precio de acá por el ratio, dividido por el de Nueva York. */
function Equation({ parts }: { parts: ReadonlyArray<{ value: string; label: string; sign: string | null }> }) {
  return (
    <dl className="flex flex-wrap items-start gap-x-2 gap-y-2 rounded-lg bg-[var(--surface-subtle)] px-3 py-2.5">
      {parts.map(({ value, label, sign }) => (
        <div key={label} className="flex items-start gap-x-2">
          {sign && (
            <span aria-hidden className="text-[0.9375rem] text-[var(--ink-secondary)]">
              {sign}
            </span>
          )}
          <div className="flex flex-col-reverse">
            <dt className="text-xs text-[var(--ink-secondary)]">{label}</dt>
            <dd className="font-mono text-[0.9375rem] font-medium tabular-nums text-[var(--ink-primary)]">{value}</dd>
          </div>
        </div>
      ))}
    </dl>
  );
}

const equationParts = (row: EquityRow | null, local: string, ratio: { value: string; label: string }, abroad: string, usd: number | null) => [
  { value: row?.last == null ? NO_DATA : priceText(row.last, "ARS"), label: `${local} en Buenos Aires`, sign: null },
  { ...ratio, sign: "×" },
  { value: usd === null ? NO_DATA : formatMoney(usd, "USD"), label: `${abroad} en Nueva York`, sign: "÷" },
  { value: arsText(row?.implied?.implied), label: "por dólar", sign: "=" },
];

const NOT_SIMULTANEOUS =
  "Los dos precios no son del mismo instante: Buenos Aires y Nueva York pueden cerrar a distinta hora o no abrir el mismo día, así que alguna diferencia hay siempre.";

export function AdrCard({ symbol, adr, row, usd, ccl }: { symbol: string; adr: AdrLink; row: EquityRow | null; usd: number | null; ccl: number | null }) {
  const ratio = { value: formatNumberAR(adr.ratio, Number.isInteger(adr.ratio) ? 0 : 4), label: `${adr.ratio === 1 ? "acción" : "acciones"} por ADR` };
  return (
    <MacroCard id="ficha-adr" title="Dólar implícito del ADR" note={`Los pesos por dólar que salen de comparar ${symbol} con su ADR en Nueva York, ${adr.symbol}.`}>
      <Figures items={impliedFigures(row, ccl)} />
      <Equation parts={equationParts(row, symbol, ratio, adr.symbol, usd)} />
      <HowItWorks>{NOT_SIMULTANEOUS}</HowItWorks>
    </MacroCard>
  );
}

// ---------------------------------------------------------------------------
// CEDEAR
// ---------------------------------------------------------------------------

/** Por qué un CEDEAR no tiene dólar implícito. */
export function missingCedearFx(symbol: string): { text: string; why: string } {
  const program = cedearOf(symbol);
  if (!program) return { text: "sin ratio", why: "No está en la lista de CEDEARs con ratio que publica BYMA." };
  if (newYorkSymbol(symbol) === null) return { text: "no es EE.UU.", why: `Cotiza en ${program.market}, en otra moneda.` };
  return program.kind === "etf"
    ? { text: "sin dato", why: "La fuente no trae los precios de los ETF en Nueva York." }
    : { text: "sin dato", why: `Falta el precio de acá o el de ${program.underlying} en Nueva York.` };
}

function SourceLink({ source: { name, url, asOf } }: { source: DataSource }) {
  const text = asOf ? `${name}, ${formatDateAR(asOf)}` : name;
  return url ? (
    <a href={url} target="_blank" rel="noopener noreferrer" className="underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]">
      {text}
    </a>
  ) : (
    text
  );
}

/** Pesos contra la especie en dólares del mismo papel. Las puntas van solo con la rueda abierta. */
function speciesFigure(label: string, fx: SpeciesFx): Figure {
  if (fx.implied === null) return { label, value: NO_DATA, hint: "casi no opera en dólares" };
  const gap = fx.vsReferencePct === null ? null : `${formatPct(fx.vsReferencePct, 2, true)} contra el de los bonos`;
  const book = fx.buyUsd !== null && fx.sellUsd !== null ? `comprar dólares a ${arsText(fx.buyUsd)}, vender a ${arsText(fx.sellUsd)}` : null;
  return { label, value: arsText(fx.implied), hint: [gap, book].filter(Boolean).join("; ") || undefined };
}

export function CedearCard({
  symbol,
  row,
  quote,
  panel,
  fx,
  session,
}: {
  symbol: string;
  row: EquityRow | null;
  quote: EquityQuote | null;
  panel: EquityPanelResponse | null;
  fx: { mep: number | null; ccl: number | null };
  session: EquitySession;
}) {
  const program = cedearOf(symbol);
  const terms = program?.ratios.findLast(({ from }) => from === null || from <= session.iso);
  if (!program || !terms) {
    return (
      <MacroCard id="ficha-cedear" title="Ratio y dólar implícito" note="Cuántos CEDEARs hacen una acción de afuera.">
        <CardNote>{symbol} no está en la lista de CEDEARs con ratio que publica BYMA. Sin ese dato no hay dólar implícito: no lo deducimos del precio.</CardNote>
      </MacroCard>
    );
  }

  const unit = program.kind === "etf" ? "cuotaparte" : "acción";
  const units = program.kind === "etf" ? "cuotapartes" : "acciones";
  const link = newYorkLink("cedears", symbol, session.iso);
  const usd = link ? (panel?.newYork[link.symbol]?.last ?? null) : null;
  const equals =
    terms.shares === 1
      ? `${formatNumberAR(terms.cedears, 0)} ${terms.cedears === 1 ? "CEDEAR hace" : "CEDEARs hacen"} una ${unit}`
      : `cada CEDEAR tiene ${formatNumberAR(terms.shares / terms.cedears, 0)} ${units}`;
  const perUnit = terms.shares === 1 ? formatNumberAR(terms.cedears, 0) : `${terms.cedears}/${terms.shares}`;
  const dollars = panel?.dollarSpecies[symbol];
  const species = quote && cedearSpeciesFx({ ars: quote, mep: dollars?.mep ?? null, ccl: dollars?.ccl ?? null }, fx, session.isOpen ? "OPEN" : "CLOSED");

  return (
    <MacroCard id="ficha-cedear" title="Ratio y dólar implícito" note={`${program.name} cotiza en ${program.market} como ${program.underlying}.`}>
      <RatioNotices sessionISO={session.iso} symbol={symbol} />
      <Figures items={[{ label: "Ratio", value: ratioText(terms), hint: equals }, ...impliedFigures(row, fx.ccl, missingCedearFx(symbol).why)]} />
      {link && row?.implied && <Equation parts={equationParts(row, symbol, { value: perUnit, label: `${terms.cedears > terms.shares ? "CEDEARs" : "CEDEAR"} por ${unit}` }, link.symbol, usd)} />}
      {species && (species.mep.implied !== null || species.ccl.implied !== null) && (
        <div className="mt-3">
          <Figures items={[speciesFigure("MEP del papel, pesos contra D", species.mep), speciesFigure("CCL del papel, pesos contra C", species.ccl)]} />
        </div>
      )}
      <HowItWorks>
        {program.ratios.slice(1).map((term, i) => (
          <span key={term.from}>
            El ratio pasó de {ratioText(program.ratios[i])} a {ratioText(term)} el {formatDateAR(term.from!)}, según{" "}
            <SourceLink source={term.source} />.{term.note ? ` ${term.note}` : ""}{" "}
          </span>
        ))}
        {program.ratios.length === 1 && <>Ratio según <SourceLink source={terms.source} />. </>}
        {link && NOT_SIMULTANEOUS}
      </HowItWorks>
    </MacroCard>
  );
}
