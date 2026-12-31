"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { buildResearchAssetOptions, filterResearchAssetOptions } from "@/lib/research/assetSearch";
import type { ResearchAssetId } from "@/types/research";
import type { BondValuation } from "@/types/turbonos";
import { FIELD } from "./shared";

/** Agrega un activo de la lista, un bono/ON, una acción o un CEDEAR local, o cualquier símbolo en dólares. */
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
  const [highlighted, setHighlighted] = useState(0);
  const listboxId = useId();
  const listRef = useRef<HTMLUListElement>(null);

  const options = useMemo(() => buildResearchAssetOptions(valuations), [valuations]);
  const list = useMemo(() => filterResearchAssetOptions(options, query, taken, 10), [options, query, taken]);
  const activeIndex = list.length === 0 ? -1 : Math.min(highlighted, list.length - 1);

  useEffect(() => {
    if (!isOpen || activeIndex < 0) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-opt-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [isOpen, activeIndex]);

  const add = (id: ResearchAssetId) => {
    onAdd(id);
    setQuery("");
    setHighlighted(0);
    setIsOpen(false);
  };

  return (
    <div
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setIsOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setIsOpen(false);
          return;
        }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (!isOpen) {
            setIsOpen(true);
            setHighlighted(0);
          } else if (list.length > 0) {
            setHighlighted((prev) => (prev + 1) % list.length);
          }
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          if (!isOpen) {
            setIsOpen(true);
            setHighlighted(Math.max(0, list.length - 1));
          } else if (list.length > 0) {
            setHighlighted((prev) => (prev - 1 + list.length) % list.length);
          }
          return;
        }
        if (e.key === "Home" && isOpen && list.length > 0) {
          e.preventDefault();
          setHighlighted(0);
          return;
        }
        if (e.key === "End" && isOpen && list.length > 0) {
          e.preventDefault();
          setHighlighted(list.length - 1);
          return;
        }
        if (e.key === "Enter" && isOpen && activeIndex >= 0 && list[activeIndex]) {
          e.preventDefault();
          add(list[activeIndex].id);
        }
      }}
    >
      <input
        type="text"
        role="combobox"
        aria-expanded={isOpen}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-activedescendant={isOpen && activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined}
        aria-label="Agregar un activo"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setHighlighted(0);
          setIsOpen(true);
        }}
        onFocus={() => setIsOpen(true)}
        placeholder="Buscar ETF, acción, CEDEAR, bono u ON: SPY, GGAL, TXAR, AL30D…"
        autoComplete="off"
        spellCheck={false}
        className={FIELD}
      />
      {isOpen && (
        <ul
          ref={listRef}
          id={listboxId}
          role="listbox"
          className="macro-scroll absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-1 shadow-[var(--shadow-popover)]"
        >
          {list.map((o, idx) => {
            const isActive = idx === activeIndex;
            return (
              <li
                key={o.id}
                id={`${listboxId}-opt-${idx}`}
                data-opt-index={idx}
                role="option"
                aria-selected={isActive}
                onMouseEnter={() => setHighlighted(idx)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => add(o.id)}
                className={`flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-left ${
                  isActive ? "bg-[var(--surface-hover)]" : "hover:bg-[var(--surface-hover)]"
                }`}
              >
                <Plus aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" />
                <span className="min-w-0 flex-1">
                  <span className="text-[0.8125rem] font-medium text-[var(--ink-primary)]">{o.symbol}</span>{" "}
                  <span className="text-[0.8125rem] text-[var(--ink-secondary)]">{o.name}</span>
                  <span className="block text-xs text-[var(--ink-secondary)]">{o.group}</span>
                </span>
              </li>
            );
          })}
          {list.length === 0 && (
            <li role="presentation" className="px-2 py-2 text-[0.8125rem] text-[var(--ink-secondary)]">
              Sin resultados.
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
