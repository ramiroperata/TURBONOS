"use client";

import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { RESEARCH_ASSETS, RESEARCH_CATEGORIES } from "@/data/research/presets";
import { YAHOO_SYMBOL_RE, type ResearchAssetId } from "@/types/research";
import type { BondValuation } from "@/types/turbonos";
import { FIELD } from "./shared";

const SHOWN = 8;
const CATEGORY_LABEL = new Map<string, string>(RESEARCH_CATEGORIES.map((c) => [c.id, c.label]));

interface Option {
  id: ResearchAssetId;
  symbol: string;
  name: string;
  group: string;
}

const PRESETS: readonly Option[] = RESEARCH_ASSETS.map((a) => ({ id: a.id, symbol: a.symbol, name: a.name, group: CATEGORY_LABEL.get(a.category)! }));

/** Sin tildes ni mayúsculas. */
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Agrega un activo de la lista, un bono del catálogo o cualquier símbolo que cotice en dólares. */
export function AssetSearch({
  valuations,
  taken,
  onAdd,
}: {
  valuations: readonly BondValuation[];
  taken: ReadonlySet<string>;
  onAdd: (id: ResearchAssetId) => void;
}) {
  const [query, setQuery] = useState("");
  const [isOpen, setIsOpen] = useState(false);

  const options = useMemo(() => {
    const known = new Set<string>(PRESETS.map((p) => p.id));
    const local = valuations.flatMap(({ bond }): Option[] => {
      const symbol = bond.tickerMEP ?? bond.ticker;
      const id: ResearchAssetId = `turbonos:bonds:${symbol}`;
      return known.has(id) ? [] : [{ id, symbol, name: bond.name, group: "Bonos y ONs argentinos" }];
    });
    return [...PRESETS, ...local];
  }, [valuations]);

  const typed = query.trim();
  const words = plain(typed).split(/\s+/).filter(Boolean);
  const found = options
    .filter((o) => !taken.has(o.id) && words.every((w) => plain(`${o.symbol} ${o.name} ${o.group}`).includes(w)))
    .sort((a, b) => Number(plain(b.symbol).startsWith(plain(typed))) - Number(plain(a.symbol).startsWith(plain(typed))))
    .slice(0, SHOWN);
  const symbol = typed.toUpperCase();
  const freeId: ResearchAssetId = `yahoo:${symbol}`;
  const isFree = YAHOO_SYMBOL_RE.test(symbol) && !taken.has(freeId) && !options.some((o) => o.symbol === symbol);
  const list: Option[] = isFree ? [...found, { id: freeId, symbol, name: "Buscar este símbolo en dólares", group: "Yahoo Finance" }] : found;
  const exact = list.find((o) => o.symbol === symbol) ?? list[0];

  const add = (id: ResearchAssetId) => {
    onAdd(id);
    setQuery("");
    setIsOpen(false);
  };

  return (
    <div
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setIsOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") setIsOpen(false);
      }}
    >
      <input
        type="text"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setIsOpen(true);
        }}
        onFocus={() => setIsOpen(true)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !typed || !exact) return;
          e.preventDefault();
          add(exact.id);
        }}
        placeholder="Agregar un activo: SPY, oro, AL30D…"
        aria-label="Agregar un activo"
        autoComplete="off"
        spellCheck={false}
        className={FIELD}
      />
      {isOpen && (
        <ul className="macro-scroll absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-1 shadow-[var(--shadow-popover)]">
          {list.map((o) => (
            <li key={o.id}>
              <button
                type="button"
                onClick={() => add(o.id)}
                className="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-left hover:bg-[var(--surface-hover)] focus-visible:bg-[var(--surface-hover)]"
              >
                <Plus aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" />
                <span className="min-w-0 flex-1">
                  <span className="text-[0.8125rem] font-medium text-[var(--ink-primary)]">{o.symbol}</span>{" "}
                  <span className="text-[0.8125rem] text-[var(--ink-secondary)]">{o.name}</span>
                  <span className="block text-xs text-[var(--ink-secondary)]">{o.group}</span>
                </span>
              </button>
            </li>
          ))}
          {list.length === 0 && <li className="px-2 py-2 text-[0.8125rem] text-[var(--ink-secondary)]">Sin resultados.</li>}
        </ul>
      )}
    </div>
  );
}
