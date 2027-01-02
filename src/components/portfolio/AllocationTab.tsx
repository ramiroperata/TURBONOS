"use client";

import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import emComparables from "@/data/em_comparables.json";
import {
  allocationBars,
  concentration,
  crossTable,
  tagHoldings,
  TREASURY_USD_CREDIT,
  type AllocationBar,
  type AllocationCut,
  type Concentration,
  type CrossTable,
  type TaggedHolding,
} from "@/engine/portfolio/allocation";
import { DOLLAR_LINK, dollarLink } from "@/engine/portfolio/dollarLink";
import { isTotalKnown } from "@/engine/portfolio/book";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { allocationReference } from "@/lib/portfolio/allocationReference";
import { ASSET_INFO_AS_OF, ASSET_INFO_NOTE, assetInfo, companyOf } from "@/lib/portfolio/assetInfo";
import { groupMember, linksBetween, OWNERSHIP_AS_OF } from "@/lib/portfolio/ownership";
import type { BookHolding } from "@/types/portfolio";
import type { PortfolioTabProps } from "./context";
import { SplitNotice } from "./OverviewTab";
import { PortfolioTreemapCard } from "./PortfolioTreemapCard";
import { TargetsCard } from "./TargetsCard";
import { Card, EmptyChart, Figures, MAIN_COLOR, Segmented } from "./ui";
import { CardNote } from "../macro/parts";
import { HowItWorks } from "../macro/TrendBlock";

const CUTS: ReadonlyArray<{ value: AllocationCut; label: string; note: string }> = [
  { value: "clase", label: "Clase", note: "Por tipo de instrumento." },
  { value: "sector", label: "Sector", note: `${ASSET_INFO_NOTE} Un ETF va como ETF. Al ${formatDateAR(ASSET_INFO_AS_OF)}.` },
  {
    value: "vencimiento",
    label: "Vencimiento",
    note: "Bonos y ONs a su vencimiento final, o al put si tienen uno. Los que amortizan devuelven parte antes.",
  },
  { value: "credito", label: "Crédito", note: "Quién tiene que pagar y bajo qué ley." },
  {
    value: "moneda",
    label: "Moneda",
    note: "De qué depende lo que vale, no en qué moneda cotiza. Los CEDEARs siguen al papel del exterior y al dólar CCL.",
  },
  {
    value: "dolar",
    label: "Dólar",
    note: "A qué dólar está atado cada papel por contrato. Los CEDEARs van aparte: los ata su precio, no un contrato.",
  },
  { value: "emisor", label: "Emisor", note: "Bonos, ONs, acciones y CEDEARs de un mismo emisor, juntos." },
  {
    value: "grupo",
    label: "Grupo",
    note: `Las empresas que controla el mismo dueño, juntas. El resto va por emisor. Al ${formatDateAR(OWNERSHIP_AS_OF)}.`,
  },
];

const BARS_SHOWN = 12;
const { ratings: AR_RATINGS, ratingsAsOf: AR_RATINGS_DATE } = emComparables.argentina;
const RATING_TEXT = `S&P ${AR_RATINGS.sp}, Moody's ${AR_RATINGS.moodys}, Fitch ${AR_RATINGS.fitch}`;

const ars = (value: number) => formatMoney(value, "ARS", false, 0);
const usd = (value: number) => formatMoney(value, "USD", false, 0);

function memberName(h: BookHolding): string {
  if (h.holdingClass === "cash") return h.currency === "USD" ? "Dólares en efectivo" : "Pesos en efectivo";
  if (h.holdingClass === "stock" || h.holdingClass === "cedear") return assetInfo(h.holdingClass, h.symbol)?.name ?? h.name;
  return h.name;
}

const memberLabel = (h: BookHolding) => {
  if (h.holdingClass === "cash") return h.currency === "USD" ? "USD" : "ARS";
  return h.species === "mep" ? `${h.symbol} (D)` : h.species === "ccl" ? `${h.symbol} (C)` : h.symbol;
};

const SOURCE_LINK = "underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]";

/** Por qué van juntas las empresas de un grupo, con la fuente de cada vínculo. */
function GroupNotes({ bar }: { bar: AllocationBar }) {
  const companies = [...new Set(bar.members.flatMap((h) => companyOf(h) ?? []))].flatMap((name) => {
    const member = groupMember(name);
    return member ? [member] : [];
  });
  if (companies.length === 0) return null;
  return (
    <ul className="space-y-1 px-2 pb-1 text-xs leading-snug text-[var(--ink-secondary)]">
      {companies.map((c) => (
        <li key={c.company}>
          <span className="text-[var(--ink-primary)]">{c.company}:</span> {c.relation} (al {formatDateAR(c.asOf)}).{c.pending && ` ${c.pending}`}{" "}
          <a href={c.url} target="_blank" rel="noreferrer" className={SOURCE_LINK}>
            {c.source}
          </a>
        </li>
      ))}
    </ul>
  );
}

const DOLLAR_SOURCES: ReadonlyArray<{ text: string; label: string; url: string }> = [
  { text: "Bonares AO27, AO28, AO29 y AN29: pagan por el BCRA", label: "Resolución Conjunta 16/2026", url: "https://www.argentina.gob.ar/normativa/nacional/norma-424419/texto" },
  { text: "BOPREAL: liquida la CRyL del BCRA", label: "Comunicación B 12730", url: "https://www.bcra.gob.ar/archivos/Pdfs/comytexord/B12730.pdf" },
  { text: "Globales: pagan por un banco de Nueva York", label: "contrato en la SEC", url: "https://www.sec.gov/Archives/edgar/data/914021/000119312520244916/d84152dex997.htm" },
  {
    text: "AL y GD del canje 2020: los AL se acreditaron en MEP y los GD en cable. Lo informa un agente de bolsa, no el contrato",
    label: "Portfolio Personal",
    url: "https://www.portfoliopersonal.com/research/prensa/Bonares_Globales_Renta_Estrategias",
  },
];

/** Qué ONs y bonos quedaron sin dólar por falta de dato, y de dónde sale el de los demás. */
function DollarNotes({ rows }: { rows: readonly TaggedHolding[] }) {
  const missing = [...new Set(rows.filter((r) => r.tags.dolar === DOLLAR_LINK.unknown && r.holding.holdingClass !== "fci").map((r) => r.holding.symbol))];
  return (
    <>
      {missing.length > 0 && (
        <CardNote>
          Sin dato de dónde {missing.length === 1 ? "paga" : "pagan"}: {missing.join(", ")}. {missing.length === 1 ? "Es" : "Son"} en dólares, pero falta saber si {missing.length === 1 ? "se cobra" : "se cobran"} en el país (MEP) o en el exterior (CCL).
        </CardNote>
      )}
      <HowItWorks>
        <p>
          Cuenta el dólar en que paga el papel, no la especie que compraste: un AL30C sigue pagando en el país. Los dólar linked pagan en pesos al oficial.
        </p>
        <p>Un dólar que se cobra en el país se vende al MEP; uno que se cobra en el exterior, al CCL.</p>
        <p>
          Cada ON va según dónde paga, no según su ley: hay ONs de ley argentina que pagan en Nueva York. El documento de la CNV que lo dice está en la ficha de cada una. Algunas de las que pagan
          en el exterior dejan pedir el cobro en una cuenta local.
        </p>
        <p>Los BOPREAL 1A, 1B, 1C y 4A dejan además pedir el rescate anticipado, que se paga en pesos al oficial.</p>
        <ul className="space-y-1">
          {DOLLAR_SOURCES.map((s) => (
            <li key={s.url}>
              {s.text}.{" "}
              <a href={s.url} target="_blank" rel="noreferrer" className={SOURCE_LINK}>
                {s.label}
              </a>
            </li>
          ))}
        </ul>
      </HowItWorks>
    </>
  );
}

function BarRow({
  bar,
  scale,
  cut,
  isOpen,
  whyOf,
  onToggle,
  onSelectBond,
  onSelectEquity,
}: {
  bar: AllocationBar;
  /** Peso de la barra más larga. */
  scale: number;
  cut: AllocationCut;
  isOpen: boolean;
  /** Por qué el activo está en este grupo, si hace falta decirlo. */
  whyOf?: (h: BookHolding) => string | null;
  onToggle: () => void;
  onSelectBond: (ticker: string) => void;
  onSelectEquity?: (paper: { list: "stocks" | "cedears"; symbol: string }) => void;
}) {
  return (
    <li className="py-1">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={onToggle}
        className="block w-full cursor-pointer rounded-lg px-2 py-1.5 text-left hover:bg-[var(--surface-subtle)]"
      >
        <span className="flex items-baseline gap-3 text-[0.8125rem] text-[var(--ink-primary)]">
          <span className="min-w-0 flex-1">
            {bar.label}
            <span className="ml-2 text-xs text-[var(--ink-secondary)] max-sm:hidden">{bar.members.length > 1 && `${bar.members.length} activos`}</span>
          </span>
          <span className="shrink-0 font-mono tabular-nums max-sm:hidden">{bar.valueUsd === null ? "—" : usd(bar.valueUsd)}</span>
          <span className="min-w-28 shrink-0 text-right font-mono tabular-nums">{ars(bar.valueArs)}</span>
          <span className="w-14 shrink-0 text-right font-mono font-semibold tabular-nums">{formatPct(bar.weightPct, 1)}</span>
          <ChevronDown aria-hidden className={`h-3.5 w-3.5 shrink-0 self-center text-[var(--ink-secondary)] transition-transform ${isOpen ? "rotate-180" : ""}`} />
        </span>
        <span
          aria-hidden
          className="mt-1.5 block h-2 rounded-r-[4px]"
          style={{ width: `${Math.max(0.4, (bar.weightPct / scale) * 100)}%`, backgroundColor: MAIN_COLOR }}
        />
      </button>
      {cut === "credito" && TREASURY_USD_CREDIT.has(bar.label) && (
        <p className="px-2 text-xs text-[var(--ink-secondary)]">
          Argentina, moneda extranjera: {RATING_TEXT} (al {formatDateAR(AR_RATINGS_DATE)})
        </p>
      )}
      {isOpen && cut === "grupo" && <GroupNotes bar={bar} />}
      {isOpen && (
        <table className="mb-2 mt-1 w-full border-collapse text-[0.8125rem]">
          <caption className="sr-only">Activos en {bar.label}</caption>
          <tbody className="divide-y divide-[var(--border-hairline)]">
            {bar.members.map((h) => (
              <tr key={h.key}>
                <th scope="row" className="py-1.5 pl-5 pr-3 text-left font-normal">
                  {h.species !== null ? (
                    <button
                      type="button"
                      onClick={() => onSelectBond(h.symbol)}
                      className="cursor-pointer text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-4"
                    >
                      {memberLabel(h)}
                    </button>
                  ) : (h.holdingClass === "stock" || h.holdingClass === "cedear") && onSelectEquity ? (
                    <button
                      type="button"
                      onClick={() => onSelectEquity({ list: h.holdingClass === "cedear" ? "cedears" : "stocks", symbol: h.symbol })}
                      className="cursor-pointer text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-4"
                    >
                      {memberLabel(h)}
                    </button>
                  ) : (
                    <span className="text-[var(--ink-primary)]">{memberLabel(h)}</span>
                  )}
                  {memberName(h) !== h.symbol && <span className="ml-2 text-xs text-[var(--ink-secondary)]">{memberName(h)}</span>}
                  {whyOf?.(h) && <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{whyOf(h)}</span>}
                </th>
                <td className="py-1.5 pl-3 text-right font-mono tabular-nums text-[var(--ink-primary)]">{ars(h.valueArs)}</td>
                <td className="w-24 py-1.5 pl-3 pr-8 text-right font-mono tabular-nums text-[var(--ink-secondary)]">{formatPct(h.weightPct, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </li>
  );
}

function ConcentrationCard({ data }: { data: Concentration }) {
  const { top, topWeightPct, topIssuer, topGroup, effectivePositions, positions } = data;
  return (
    <Card id="pf-concentracion" title="Concentración" note="Sobre el total de la cartera. El efectivo no cuenta como posición.">
      {effectivePositions === null ? (
        <EmptyChart text="No hay inversiones, solo efectivo." />
      ) : (
        <>
          <Figures
            items={[
              {
                label: "Mayor emisor",
                value: topIssuer ? formatPct(topIssuer.weightPct, 1) : "—",
                hint: topIssuer ? topIssuer.label : "Solo hay fondos o ETF",
              },
              // Solo cuando el grupo junta más que su empresa más grande: si no, es el mismo número.
              ...(topGroup && topGroup.label !== topIssuer?.label
                ? [{ label: "Mayor grupo", value: formatPct(topGroup.weightPct, 1), hint: topGroup.label }]
                : []),
              {
                label: "Posiciones equivalentes",
                value: formatNumberAR(effectivePositions, 1),
                hint: `Tenés ${positions}. Tan repartida como si fueran ${formatNumberAR(effectivePositions, 1)} del mismo tamaño`,
              },
            ]}
          />
          <h4 className="flex items-baseline justify-between gap-3 border-b border-[var(--border-strong)] pb-1.5 text-[0.8125rem] font-medium text-[var(--ink-secondary)]">
            {top.length === 1 ? "La única posición" : `Las ${top.length} más grandes`}
            <span className="font-mono font-semibold tabular-nums text-[var(--ink-primary)]">{formatPct(topWeightPct, 1)}</span>
          </h4>
          <ol className="divide-y divide-[var(--border-hairline)] text-[0.8125rem] text-[var(--ink-primary)]">
            {top.map((t) => (
              <li key={t.label} className="flex items-baseline justify-between gap-3 py-1.5">
                <span className="min-w-0 truncate">{t.label}</span>
                <span className="shrink-0 font-mono tabular-nums">{formatPct(t.weightPct, 1)}</span>
              </li>
            ))}
          </ol>
          <HowItWorks>
            El mayor emisor no incluye fondos ni ETF, que ya reparten. Las especies de un mismo bono cuentan como una posición.
          </HowItWorks>
        </>
      )}
    </Card>
  );
}

function CrossCard({ table }: { table: CrossTable }) {
  const cell = "py-1.5 pl-4 text-right font-mono tabular-nums";
  return (
    <Card id="pf-cruce" title="Sector y moneda" note="Peso de cada cruce sobre la cartera, en %.">
      <div className="relative overflow-x-auto">
        <table className="w-full border-collapse text-[0.8125rem]">
          <caption className="sr-only">Peso de cada sector en cada moneda</caption>
          <thead>
            <tr className="border-b border-[var(--border-strong)] align-bottom text-[var(--ink-secondary)]">
              <th scope="col" className="py-2 text-left font-medium">
                Sector
              </th>
              {table.columns.map((c) => (
                <th key={c} scope="col" className="min-w-28 md:min-w-24 py-2 pl-4 text-right font-medium">
                  {c}
                </th>
              ))}
              <th scope="col" className="py-2 pl-4 text-right font-medium">
                Total
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hairline)] text-[var(--ink-primary)]">
            {table.rows.map((r) => (
              <tr key={r.label}>
                <th scope="row" className="whitespace-nowrap py-1.5 text-left font-normal">
                  {r.label}
                </th>
                {r.cells.map((value, i) => (
                  <td key={table.columns[i]} className={cell}>
                    {value === null ? <span className="text-[var(--ink-muted)]">—</span> : formatNumberAR(value, 1)}
                  </td>
                ))}
                <td className={`${cell} font-semibold`}>{formatNumberAR(r.totalPct, 1)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-[var(--border-strong)] font-semibold text-[var(--ink-primary)]">
              <th scope="row" className="py-1.5 text-left">
                Total
              </th>
              {table.columnTotals.map((value, i) => (
                <td key={table.columns[i]} className={cell}>
                  {formatNumberAR(value, 1)}
                </td>
              ))}
              <td className={cell}>{formatNumberAR(table.columnTotals.reduce((s, v) => s + v, 0), 1)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}

export function AllocationTab({
  book,
  history,
  catalog,
  onSelectBond,
  onSelectEquity,
  displayCurrency,
  onDisplayCurrency,
  moneyMarketFunds,
  selectedCut,
  onSelectCut,
}: PortfolioTabProps & {
  /** Fondos que rescatan en el día: van con el efectivo en el corte por moneda. */
  moneyMarketFunds?: ReadonlySet<string>;
  selectedCut?: AllocationCut;
  onSelectCut?: (cut: AllocationCut) => void;
}) {
  const [localCut, setLocalCut] = useState<AllocationCut>("clase");
  const cut = selectedCut ?? localCut;
  const setCut = onSelectCut ?? setLocalCut;
  const [openLabel, setOpenLabel] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const { holdings, dateISO } = book;
  const reference = useMemo(() => allocationReference(catalog, dateISO, moneyMarketFunds), [catalog, dateISO, moneyMarketFunds]);
  const rows = useMemo(() => tagHoldings(holdings, reference), [holdings, reference]);
  const bars = useMemo(() => allocationBars(rows, cut), [rows, cut]);
  const cross = useMemo(() => crossTable(rows, "sector", "moneda"), [rows]);
  const concentrated = useMemo(() => concentration(rows), [rows]);

  const isKnown = isTotalKnown(book);
  if (rows.length === 0 || !isKnown) {
    return (
      <Card id="pf-composicion" title="Composición" note="Cómo se reparte la cartera.">
        <EmptyChart text={holdings.length === 0 ? "Todavía no hay tenencias cargadas." : rows.length === 0 ? "Ninguna tenencia tiene precio." : "Falta el dólar para valuar toda la cartera: los porcentajes serían sobre una parte."} />
      </Card>
    );
  }

  const links = linksBetween(new Set(rows.flatMap((r) => companyOf(r.holding) ?? [])));
  const active = CUTS.find((c) => c.value === cut)!;
  const shown = showAll ? bars : bars.slice(0, BARS_SHOWN);
  const scale = Math.max(...bars.map((b) => b.weightPct));
  const unpriced = holdings.filter((h) => h.price === null && !h.missingLiveFx).map((h) => h.symbol);

  return (
    <div className="space-y-3">
      <SplitNotice book={book} history={history} />
      <div className="grid gap-3 lg:grid-cols-[2fr_1fr]">
        <Card id="pf-composicion" title="Composición" note={active.note}>
          <div className="no-scrollbar mb-2 max-w-full overflow-x-auto">
            <Segmented
              label="Cómo agrupar la cartera"
              options={CUTS}
              value={cut}
              onChange={(value) => {
                setCut(value);
                setOpenLabel(null);
                setShowAll(false);
              }}
            />
          </div>
          <ul className="-mx-2">
            {shown.map((bar) => (
              <BarRow
                key={`${cut}-${bar.label}`}
                bar={bar}
                scale={scale}
                cut={cut}
                isOpen={openLabel === bar.label}
                whyOf={cut === "dolar" ? (h) => dollarLink(h, reference)?.why ?? null : undefined}
                onToggle={() => setOpenLabel((label) => (label === bar.label ? null : bar.label))}
                onSelectBond={onSelectBond}
                onSelectEquity={onSelectEquity}
              />
            ))}
          </ul>
          {bars.length > BARS_SHOWN && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="mt-1 inline-flex min-h-8 cursor-pointer items-center self-start text-[0.8125rem] text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
            >
              {showAll ? "Ver menos" : `Ver los ${bars.length}`}
            </button>
          )}
          {cut === "credito" && (
            <HowItWorks>
              La calificación es la soberana de largo plazo en moneda extranjera. La de los títulos en pesos, BOPREAL, provincias y ONs: sin dato.
            </HowItWorks>
          )}
          {cut === "dolar" && <DollarNotes rows={rows} />}
          {cut === "grupo" && links.length > 0 && (
            <div className="mt-2 text-xs leading-snug text-[var(--ink-secondary)]">
              <p>También tenés empresas vinculadas que no se suman, porque esa participación sola no da el control:</p>
              <ul className="mt-1 space-y-1">
                {links.map((l) => (
                  <li key={`${l.owner}-${l.company}`}>
                    <span className="text-[var(--ink-primary)]">
                      {l.owner} y {l.company}:
                    </span>{" "}
                    {l.owner} {l.relation} (al {formatDateAR(l.asOf)}).{" "}
                    <a href={l.url} target="_blank" rel="noreferrer" className={SOURCE_LINK}>
                      {l.source}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {unpriced.length > 0 && <p className="mt-2 text-xs text-[var(--signal-warn)]">Sin precio y fuera de la composición: {unpriced.join(", ")}.</p>}
        </Card>
        <ConcentrationCard data={concentrated} />
      </div>
      <PortfolioTreemapCard
        rows={rows}
        cut={cut}
        cutLabel={active.label}
        history={history}
        book={book}
        onSelectBond={onSelectBond}
        onSelectEquity={onSelectEquity}
        displayCurrency={displayCurrency ? (displayCurrency === "USD" ? "MEP" : "ARS") : undefined}
        onDisplayCurrency={onDisplayCurrency ? (c) => onDisplayCurrency(c === "MEP" ? "USD" : "ARS") : undefined}
      />
      <TargetsCard
        key={cut}
        bars={bars}
        cut={cut}
        cutLabel={active.label}
        mep={book.fx.mep}
        hasUnpriced={unpriced.length > 0 || book.withoutFx.length > 0}
        hasNegativeCash={holdings.some((h) => h.valueArs < 0)}
      />
      {cross.rows.length > 1 && cross.columns.length > 1 && <CrossCard table={cross} />}
    </div>
  );
}
