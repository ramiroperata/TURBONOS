"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CandlestickChart,
  Compass,
  Landmark,
  LayoutPanelLeft,
  Palette,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { EQUITY_SECTIONS, type EquityPlace, type EquitySection } from "@/components/equity/equityLocation";
import { MACRO_SECTIONS, seriesRowId } from "@/components/macro/sections";
import type { SovereignSubTab } from "@/components/FamilyMonitorView";
import { MACRO_CATALOG } from "@/data/macro/catalog";
import { atPutHorizon } from "@/engine/putHorizon";
import { displayYieldForBond } from "@/engine/yieldDisplay";
import { equitySearchItems } from "@/lib/equity/search";
import type { ArsYieldMetric, BondValuation, FamilyKey, UsdYieldConvention } from "@/types/turbonos";
import type { UiLayout } from "@/lib/storage";
import { formatMoney, formatPct } from "@/lib/format";
import { searchPalette } from "@/lib/paletteSearch";

export interface CommandPaletteAction {
  id: string;
  group: "Bonos" | "Renta fija" | "Acciones" | "CEDEARs" | "Macro" | "Estrategias" | "Vistas" | "Estudio Visual";
  label: string;
  subtitle?: string;
  meta?: string;
  keywords?: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  isOpen: boolean;
  valuations: BondValuation[];
  usdYieldConvention: UsdYieldConvention;
  arsYieldMetric: ArsYieldMetric;
  onClose: () => void;
  onSelectBond: (ticker: string) => void;
  onNavigateMonitor: (family: "ALL" | FamilyKey, sovSection?: SovereignSubTab) => void;
  onNavigateStrategy: (subTab: string) => void;
  onNavigateWorkspace: (view: "CALENDAR" | "VOLUME" | "PORTFOLIO" | "RESEARCH") => void;
  /** Abre Acciones en una sección o en la ficha de un papel. */
  onNavigateEquity: (place: EquityPlace) => void;
  /** Abre Macro en una tarjeta o una serie. */
  onNavigateMacro: (targetId: string) => void;
  onChangeLayout: (layout: UiLayout) => void;
}

const MONITOR_ITEMS: Array<{ key: "ALL" | FamilyKey; label: string; desc: string }> = [
  { key: "ALL", label: "Todos los bonos (DCF)", desc: "Tabla maestra valuada" },
  { key: "SOBERANOS", label: "Soberanos Hard Dollar", desc: "Curva AL/AE/GD, Señales y Distressed" },
  { key: "BOPREAL", label: "BOPREAL (BCRA)", desc: "Series 1–4 vs Ley ARG" },
  { key: "FIXED", label: "Tasa Fija (LECAP / BONCAP)", desc: "Curva TNA / TEM / TEA y Matriz Forward" },
  { key: "CER", label: "CER (LECER / BONCER)", desc: "TIR real y empate vs fija" },
  { key: "TAMAR", label: "TAMAR", desc: "Tasa flotante vs curva fija" },
  { key: "DUAL", label: "Duales", desc: "CER/TAMAR y TAMAR/DL" },
  { key: "DL", label: "Dólar Linked", desc: "Curva A3500 vs fija" },
  { key: "PROVINCIALES", label: "Provinciales", desc: "Bonos sub-soberanos" },
  { key: "CORPORATES", label: "Obligaciones Negociables", desc: "ONs corporativas USD" },
];

const STRATEGY_ITEMS: Array<{ key: string; label: string; desc: string }> = [
  { key: "signals", label: "Semáforo de Estrategias", desc: "Panorama de señales activas" },
  { key: "synthetics", label: "Sintéticos (DL + ROFEX)", desc: "Long DL + Short DLR y viceversa" },
  { key: "bei", label: "Inflación Breakeven (BEI)", desc: "CER vs Tasa Fija" },
  { key: "deval", label: "Devaluación Implícita", desc: "DL vs Tasa Fija" },
  { key: "carry", label: "Carry Trade (USD)", desc: "Dólar de equilibrio" },
  { key: "canje", label: "Canje Cable ↔ MEP", desc: "Arbitraje C↔D en vivo" },
  { key: "switch", label: "Simulador de Switch", desc: "Rotación con costos y checklist" },
  { key: "plazos", label: "CI vs 24 hs", desc: "Comparador de plazos y caución" },
  { key: "caucion", label: "Caución Tomadora", desc: "Simulador de apalancamiento" },
  { key: "neta", label: "TIR Neta de Impuestos", desc: "Ranking post-impuestos" },
  { key: "curva", label: "Roll-Down y Estructuras", desc: "Bullet, Barbell y Ladder" },
];

const EQUITY_KEYWORDS: Record<EquitySection, string> = {
  panel: "acciones merval lider general adr ccl etf",
  cedears: "acciones merval lider general adr ccl etf",
  fundamentales:
    "acciones multiplos comparables comparar valuacion balances per p/e ev/ebitda p/b valor libros roe roa margen ebitda ventas deuda neta valor de mercado market cap bancos mora inmobiliarias",
  dolar: "acciones merval lider general adr ccl etf",
  insiders: "acciones form 4 sec adr directores ejecutivos accionistas",
};

const MAX_RESULTS = 20;

export function CommandPalette({
  isOpen,
  valuations,
  usdYieldConvention,
  arsYieldMetric,
  onClose,
  onSelectBond,
  onNavigateMonitor,
  onNavigateStrategy,
  onNavigateWorkspace,
  onNavigateEquity,
  onNavigateMacro,
  onChangeLayout,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const t = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(t);
  }, [isOpen]);

  const allActions = useMemo<CommandPaletteAction[]>(() => {
    const actions: CommandPaletteAction[] = [];
    if (!isOpen) return actions;

    for (const v of valuations) {
      const rated = atPutHorizon(v);
      const shown = displayYieldForBond(rated, usdYieldConvention, arsYieldMetric);
      const y = `${shown.label}${rated.putHorizon ? " al put" : ""} ${formatPct(shown.value, 2)}`;
      actions.push({
        id: `bond-${v.bond.ticker}`,
        group: "Bonos",
        label: v.quoteTicker,
        subtitle: v.bond.name,
        meta: v.marketPrice === null ? "sin precio" : `${formatMoney(v.marketPrice, v.displayCurrency)} · ${y}`,
        keywords: `${v.bond.ticker} ${v.bond.tickerMEP ?? ""} ${v.bond.tickerCCL ?? ""} ${v.bond.name} ${v.bond.type} ${v.bond.law ?? ""}`,
        onSelect: () => onSelectBond(v.bond.ticker),
      });
    }

    for (const m of MONITOR_ITEMS) {
      actions.push({
        id: `mon-${m.key}`,
        group: "Renta fija",
        label: m.label,
        subtitle: m.desc,
        keywords: `renta fija monitoreo ${m.key} ${m.label} ${m.desc}`,
        onSelect: () => onNavigateMonitor(m.key),
      });
    }
    actions.push({
      id: "mon-heatmap",
      group: "Renta fija",
      label: "Mapa de calor de Soberanos",
      subtitle: "Cuánto cambia el precio de cada Bonar y Global según la TIR",
      keywords: "renta fija monitoreo heatmap tir objetivo escenarios sensibilidad bonares globales",
      onSelect: () => onNavigateMonitor("SOBERANOS", "heatmap"),
    });

    for (const s of EQUITY_SECTIONS) {
      actions.push({
        id: `equity-${s.id}`,
        group: "Acciones",
        label: s.id === "panel" ? "Panel de acciones" : s.label,
        subtitle: s.desc,
        keywords: EQUITY_KEYWORDS[s.id],
        onSelect: () => onNavigateEquity({ section: s.id, symbol: null }),
      });
    }
    for (const p of equitySearchItems()) {
      actions.push({
        id: `papel-${p.symbol}`,
        group: p.section === "panel" ? "Acciones" : "CEDEARs",
        label: p.symbol,
        subtitle: p.name,
        keywords: p.keywords,
        onSelect: () => onNavigateEquity({ section: p.section, symbol: p.symbol }),
      });
    }

    for (const m of MACRO_SECTIONS) {
      actions.push({
        id: m.id,
        group: "Macro",
        label: m.label,
        subtitle: m.desc,
        keywords: `macro ${m.keywords}`,
        onSelect: () => onNavigateMacro(m.id),
      });
    }
    for (const def of MACRO_CATALOG) {
      const target = seriesRowId(def.id);
      actions.push({
        id: target,
        group: "Macro",
        label: def.label,
        subtitle: def.definition,
        keywords: `macro serie ${def.group}`,
        onSelect: () => onNavigateMacro(target),
      });
    }

    for (const s of STRATEGY_ITEMS) {
      actions.push({
        id: `strat-${s.key}`,
        group: "Estrategias",
        label: s.label,
        subtitle: s.desc,
        keywords: `estrategias ${s.key} ${s.label} ${s.desc}`,
        onSelect: () => onNavigateStrategy(s.key),
      });
    }

    actions.push(
      {
        id: "ws-calendar",
        group: "Vistas",
        label: "Calendario financiero",
        subtitle: "Ruedas, liquidación, datos, licitaciones y pagos",
        keywords: "calendario feriados rueda liquidacion agenda eventos fomc ipc vencimientos",
        onSelect: () => onNavigateWorkspace("CALENDAR"),
      },
      {
        id: "ws-volume",
        group: "Vistas",
        label: "Volumen Operado",
        subtitle: "Liquidez por familia y especies líderes",
        keywords: "operado volumen liquidez",
        onSelect: () => onNavigateWorkspace("VOLUME"),
      },
      {
        id: "ws-portfolio",
        group: "Vistas",
        label: "Mi Cartera",
        subtitle: "Tenencias, duration ponderada y cobros",
        keywords: "cartera portfolio tenencias",
        onSelect: () => onNavigateWorkspace("PORTFOLIO"),
      },
      {
        id: "ws-research",
        group: "Vistas",
        label: "Investigación",
        subtitle: "Backtest, optimización y riesgo de carteras en dólares",
        keywords: "investigacion backtest optimizacion sharpe frontera riesgo correlacion laboratorio",
        onSelect: () => onNavigateWorkspace("RESEARCH"),
      }
    );

    actions.push(
      {
        id: "layout-rail",
        group: "Estudio Visual",
        label: "Layout: Rail Lateral",
        subtitle: "Navegación lateral fija tipo workstation",
        keywords: "layout sidebar rail lateral",
        onSelect: () => onChangeLayout("rail"),
      },
      {
        id: "layout-topbar",
        group: "Estudio Visual",
        label: "Layout: Barra Superior",
        subtitle: "Navegación horizontal de ancho completo",
        keywords: "layout topbar barra superior",
        onSelect: () => onChangeLayout("topbar"),
      }
    );

    return actions;
  }, [
    isOpen,
    usdYieldConvention,
    arsYieldMetric,
    valuations,
    onSelectBond,
    onNavigateMonitor,
    onNavigateStrategy,
    onNavigateWorkspace,
    onNavigateEquity,
    onNavigateMacro,
    onChangeLayout,
  ]);
  const bondCount = allActions.filter((a) => a.group === "Bonos").length;
  const paperCount = allActions.filter((a) => a.id.startsWith("papel-")).length;

  const filtered = useMemo(() => {
    if (!query.trim()) {
      return [
        ...allActions.filter((a) => a.group === "Renta fija").slice(0, 4),
        ...allActions.filter((a) => a.group === "Acciones").slice(0, 3),
        ...allActions.filter((a) => a.group === "Macro").slice(0, 3),
        ...allActions.filter((a) => a.group === "Estrategias").slice(0, 4),
        ...allActions.filter((a) => a.group === "Bonos").slice(0, 6),
        ...allActions.filter((a) => a.group === "Estudio Visual"),
      ];
    }
    return searchPalette(allActions, query, MAX_RESULTS);
  }, [allActions, query]);

  const safeIndex = Math.min(activeIndex, Math.max(0, filtered.length - 1));
  const activeId = filtered[safeIndex]?.id;
  // Con las flechas, el elegido se puede ir de la parte visible de la lista.
  useEffect(() => {
    if (isOpen && activeId) document.getElementById(`cmdk-item-${activeId}`)?.scrollIntoView({ block: "nearest" });
  }, [isOpen, activeId]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % Math.max(1, filtered.length));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) =>
          (prev - 1 + Math.max(1, filtered.length)) % Math.max(1, filtered.length)
        );
      } else if (e.key === "Enter" && filtered[safeIndex]) {
        e.preventDefault();
        filtered[safeIndex].onSelect();
        setQuery("");
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, filtered, safeIndex, onClose]);

  if (!isOpen) return null;

  const groupIcon = (group: CommandPaletteAction["group"]) => {
    if (group === "Estudio Visual") return <Palette className="h-3.5 w-3.5" />;
    if (group === "Vistas") return <LayoutPanelLeft className="h-3.5 w-3.5" />;
    if (group === "Acciones" || group === "CEDEARs") return <CandlestickChart className="h-3.5 w-3.5" />;
    if (group === "Macro") return <Landmark className="h-3.5 w-3.5" />;
    if (group === "Estrategias") return <Sparkles className="h-3.5 w-3.5" />;
    if (group === "Renta fija") return <Compass className="h-3.5 w-3.5" />;
    return <ArrowRight className="h-3.5 w-3.5" />;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Buscador rápido y comandos"
    >
      <div
        className="fixed inset-0 bg-[var(--overlay-scrim)] backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        id="command-palette"
        className="relative z-10 w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-panel)] shadow-[var(--shadow-popover)]"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
          <input
            ref={inputRef}
            id="cmdk-input"
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Buscar bono, acción o CEDEAR (AL30, GGAL, AAPL…), vista o tema…"
            className="flex-1 bg-transparent text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar buscador"
            className="rounded-md p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="macro-scroll max-h-[55vh] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--ink-muted)]">
              No se encontraron resultados para “{query}”.
            </div>
          ) : (
            <div className="space-y-0.5">
              {filtered.map((item, idx) => {
                const isActive = idx === safeIndex;
                return (
                  <button
                    key={item.id}
                    id={`cmdk-item-${item.id}`}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      item.onSelect();
                      setQuery("");
                      onClose();
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors cursor-pointer ${
                      isActive
                        ? "bg-[var(--brand-soft)] text-[var(--ink-primary)]"
                        : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
                          isActive
                            ? "border-[var(--brand-accent)]/40 bg-[var(--surface-panel)] text-[var(--brand-accent)]"
                            : "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]"
                        }`}
                      >
                        {groupIcon(item.group)}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-mono text-xs font-semibold text-[var(--ink-primary)]">
                            {item.label}
                          </span>
                          <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[0.625rem] font-medium text-[var(--ink-muted)]">
                            {item.group}
                          </span>
                        </div>
                        {item.subtitle && (
                          <div className="truncate text-[0.6875rem] text-[var(--ink-muted)]">
                            {item.subtitle}
                          </div>
                        )}
                      </div>
                    </div>
                    {item.meta && (
                      <span className="shrink-0 font-mono text-[0.6875rem] font-medium tabular-nums text-[var(--ink-secondary)]">
                        {item.meta}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-hairline)] bg-[var(--surface-subtle)]/60 px-4 py-2 text-[0.625rem] text-[var(--ink-muted)]">
          <div className="flex items-center gap-3 font-mono">
            <span>↑↓ navegar</span>
            <span>↵ abrir</span>
            <span>esc cerrar</span>
          </div>
          <span>
            {bondCount} bonos · {paperCount} acciones y CEDEARs · {allActions.length - bondCount - paperCount} vistas, series y comandos
          </span>
        </div>
      </div>
    </div>
  );
}
