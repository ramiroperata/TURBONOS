"use client";

import { useRef, type KeyboardEvent } from "react";
import { ChevronDown } from "lucide-react";
import type { ProfileTab } from "./profileTabs";

export const PANEL_ID = "ficha-solapa";
const tabId = (id: ProfileTab) => `solapa-${id}`;

/** Las solapas de la ficha. En el celular son un desplegable: seis no entran en una fila. */
export function ProfileTabs({ tabs, tab, onChange }: { tabs: ReadonlyArray<{ id: ProfileTab; label: string }>; tab: ProfileTab; onChange: (tab: ProfileTab) => void }) {
  const listRef = useRef<HTMLDivElement>(null);
  const move = (e: KeyboardEvent) => {
    const at = tabs.findIndex((t) => t.id === tab);
    const next = e.key === "ArrowRight" ? at + 1 : e.key === "ArrowLeft" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length].id;
    onChange(target);
    listRef.current?.querySelector<HTMLElement>(`#${tabId(target)}`)?.focus();
  };
  return (
    <>
      <div className="relative md:hidden">
        <select
          aria-label="Parte de la ficha"
          value={tab}
          onChange={(e) => onChange(e.target.value as ProfileTab)}
          className="min-h-11 w-full cursor-pointer appearance-none rounded-lg border border-[var(--border-strong)] bg-[var(--surface-panel)] pl-3.5 pr-10 text-base font-semibold text-[var(--ink-primary)]"
        >
          {tabs.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <ChevronDown aria-hidden className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-secondary)]" />
      </div>
      <div ref={listRef} role="tablist" aria-label="Partes de la ficha" onKeyDown={move} className="hidden border-b border-[var(--border-strong)] md:flex">
        {tabs.map(({ id, label }) => {
          const isOpen = id === tab;
          return (
            <button
              key={id}
              id={tabId(id)}
              type="button"
              role="tab"
              aria-selected={isOpen}
              aria-controls={PANEL_ID}
              tabIndex={isOpen ? 0 : -1}
              onClick={() => onChange(id)}
              className={`-mb-px min-h-10 cursor-pointer whitespace-nowrap border-b-2 px-3.5 text-[0.875rem] font-medium transition-colors ${
                isOpen ? "border-[var(--brand-accent)] text-[var(--ink-primary)]" : "border-transparent text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>
    </>
  );
}

export const panelProps = (tab: ProfileTab) => ({ id: PANEL_ID, role: "tabpanel", "aria-labelledby": tabId(tab) }) as const;
