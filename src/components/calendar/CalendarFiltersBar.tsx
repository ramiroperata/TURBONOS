"use client";

import { Search } from "lucide-react";
import { CATEGORY_STYLE, CONFIRMATION_LABEL, IMPACT_LABEL } from "@/components/calendar/calendarParts";
import { countFilters, NO_FILTERS, type CalendarFilters } from "@/engine/calendar/filters";
import { CATEGORY_LABEL } from "@/engine/calendar/profiles";
import type { CalendarCategory, CalendarEvent, ImpactLevel } from "@/types/calendar";

const CATEGORIES = Object.keys(CATEGORY_LABEL) as CalendarCategory[];
const SELECT = "min-h-9 min-w-0 cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 text-[0.8125rem] text-[var(--ink-primary)]";
const byName = (a: string, b: string) => a.localeCompare(b, "es");

function Select<T extends string>({ label, all, options, value, onChange }: { label: string; all: string; options: ReadonlyArray<{ value: T; label: string }>; value: T | ""; onChange: (value: T | "") => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T | "")} className={SELECT}>
      <option value="">{all}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

const plain = <T extends string>(values: Iterable<T>) => [...new Set(values)].sort(byName).map((value) => ({ value, label: value }));
const one = <T extends string>(value: T | "") => (value ? [value] : []);

/** Las opciones salen de los eventos cargados: no se ofrece un filtro que no encuentra nada. */
export function CalendarFiltersBar({ events, filters, onChange }: { events: readonly CalendarEvent[]; filters: CalendarFilters; onChange: (next: CalendarFilters) => void }) {
  const set = (patch: Partial<CalendarFilters>) => onChange({ ...filters, ...patch });
  const active = countFilters(filters);
  return (
    <div className="grid gap-2.5">
      <div role="group" aria-label="Categorías" className="flex flex-wrap gap-1.5">
        {CATEGORIES.map((category) => {
          const { icon: Icon, color } = CATEGORY_STYLE[category];
          const on = filters.categories.includes(category);
          return (
            <button
              key={category}
              type="button"
              aria-pressed={on}
              onClick={() => set({ categories: on ? filters.categories.filter((c) => c !== category) : [...filters.categories, category] })}
              className={`inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[0.8125rem] transition-colors ${
                on
                  ? "border-[var(--brand-accent)] bg-[var(--brand-soft)] text-[var(--ink-primary)]"
                  : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <Icon aria-hidden className="h-3.5 w-3.5" style={{ color }} />
              {CATEGORY_LABEL[category]}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap sm:items-center">
        <label className="relative col-span-2 sm:w-52">
          <span className="sr-only">Buscar un evento o un ticker</span>
          <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
          <input
            type="search"
            value={filters.query}
            onChange={(e) => set({ query: e.target.value })}
            placeholder="Evento o ticker"
            className={`${SELECT} w-full cursor-text pl-8 placeholder:text-[var(--ink-muted)]`}
          />
        </label>
        <Select label="Organismo" all="Todos los organismos" options={plain(events.map((e) => e.org))} value={filters.orgs[0] ?? ""} onChange={(v) => set({ orgs: one(v) })} />
        <Select label="Mercado" all="Todos los mercados" options={plain(events.flatMap((e) => e.markets))} value={filters.markets[0] ?? ""} onChange={(v) => set({ markets: one(v) })} />
        <Select label="Instrumento" all="Todos los instrumentos" options={plain(events.flatMap((e) => e.instruments))} value={filters.instruments[0] ?? ""} onChange={(v) => set({ instruments: one(v) })} />
        <Select
          label="Importancia"
          all="Cualquier importancia"
          options={(["MEDIO", "ALTO", "CRITICO"] as const).map((value) => ({ value, label: value === "CRITICO" ? "Solo crítica" : `${IMPACT_LABEL[value]} o más` }))}
          value={filters.minImpact === "BAJO" ? "" : (filters.minImpact as Exclude<ImpactLevel, "BAJO">)}
          onChange={(v) => set({ minImpact: v || "BAJO" })}
        />
        <Select
          label="Confirmación"
          all="Cualquier confirmación"
          options={(Object.keys(CONFIRMATION_LABEL) as Array<keyof typeof CONFIRMATION_LABEL>).map((value) => ({ value, label: CONFIRMATION_LABEL[value] }))}
          value={filters.confirmations[0] ?? ""}
          onChange={(v) => set({ confirmations: one(v) })}
        />
        {active > 0 && (
          <button type="button" onClick={() => onChange(NO_FILTERS)} className="min-h-9 cursor-pointer px-2 text-left text-[0.8125rem] text-[var(--ink-secondary)] underline underline-offset-4 hover:text-[var(--ink-primary)]">
            Limpiar filtros
          </button>
        )}
      </div>
    </div>
  );
}
