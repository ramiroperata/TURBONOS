"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  LayoutPanelLeft,
  PanelTop,
  Palette,
  Plug,
  Settings2,
  X,
} from "lucide-react";
import type {
  BondCatalogItem,
  ExecutionCostConfig,
  PortfolioPosition,
  PrimaryConnectorConfig,
  UsdPriceBasis,
  UsdYieldConvention,
} from "@/types/turbonos";
import type { ExecutionPricingMode, UiLayout, UiPrefs, UiTheme } from "@/lib/storage";
import { generatePyRofexBridgeSnippet } from "@/lib/primaryConnector";
import { CostProfileSelector } from "./CostProfileSelector";

interface SettingsModalProps {
  isOpen: boolean;
  uiPrefs: UiPrefs;
  executionCosts: ExecutionCostConfig;
  executionPricingMode?: ExecutionPricingMode;
  usdPriceBasis: UsdPriceBasis;
  usdYieldConvention: UsdYieldConvention;
  primaryConfig: PrimaryConnectorConfig;
  positions: PortfolioPosition[];
  catalog: BondCatalogItem[];
  onChangeUiPrefs: (next: UiPrefs) => void;
  onChangeExecutionCosts: (next: ExecutionCostConfig) => void;
  onChangeExecutionPricingMode?: (mode: ExecutionPricingMode) => void;
  onChangeUsdPriceBasis: (basis: UsdPriceBasis) => void;
  onChangeUsdYieldConvention: (conv: UsdYieldConvention) => void;
  onChangePrimaryConfig: (next: PrimaryConnectorConfig) => void;
  onClose: () => void;
}

const THEME_CARDS: Array<{
  id: UiTheme;
  name: string;
  fonts: string;
  description: string;
  canvas: string;
  panel: string;
  accent: string;
  ink: string;
}> = [
  {
    id: "editorial",
    name: "Papel Editorial",
    fonts: "Newsreader + IBM Plex",
    description: "Calidez de banca privada suiza. Alta legibilidad y cero fatiga visual.",
    canvas: "#F6F4EE",
    panel: "#FFFFFF",
    accent: "#0E4A43",
    ink: "#15181C",
  },
  {
    id: "terminal",
    name: "Terminal Clara",
    fonts: "Plus Jakarta + JetBrains Mono",
    description: "Contraste institucional con rail lateral grafito y acento Klein Navy.",
    canvas: "#F3F5F8",
    panel: "#111720",
    accent: "#0F4C81",
    ink: "#0F172A",
  },
  {
    id: "obsidian",
    name: "Obsidiana Mesa",
    fonts: "DM Sans + IBM Plex Mono",
    description: "Modo nocturno de bajo contraste en carbón profundo y oro bruñido.",
    canvas: "#0D1114",
    panel: "#141A20",
    accent: "#D5A13E",
    ink: "#E7EBF0",
  },
];

export function SettingsModal({
  isOpen,
  uiPrefs,
  executionCosts,
  executionPricingMode = "executable",
  usdPriceBasis,
  usdYieldConvention,
  primaryConfig,
  positions,
  catalog,
  onChangeUiPrefs,
  onChangeExecutionCosts,
  onChangeExecutionPricingMode,
  onChangeUsdPriceBasis,
  onChangeUsdYieldConvention,
  onChangePrimaryConfig,
  onClose,
}: SettingsModalProps) {
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [showPrimary, setShowPrimary] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  const bridgeSnippet = useMemo(
    () =>
      generatePyRofexBridgeSnippet(
        positions.slice(0, 6).map((p) => {
          const b = catalog.find((c) => c.ticker === p.ticker);
          if (p.species === "mep" && b?.tickerMEP) return b.tickerMEP;
          if (p.species === "ccl" && b?.tickerCCL) return b.tickerCCL;
          return p.ticker;
        }),
        primaryConfig.settlement
      ),
    [positions, catalog, primaryConfig.settlement]
  );

  if (!isOpen) return null;

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(bridgeSnippet);
      setCopiedSnippet(true);
      window.setTimeout(() => setCopiedSnippet(false), 1800);
    } catch {
      // Ignorar si clipboard está restringido
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Estudio Visual y Configuración"
    >
      <div
        className="fixed inset-0 bg-slate-950/45 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        id="settings-modal"
        className="relative z-10 flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-panel)] shadow-[var(--shadow-popover)]"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <Palette className="h-4 w-4 text-[var(--brand-accent)]" />
              <h2 className="font-display text-xl font-medium tracking-tight text-[var(--ink-primary)]">
                Estudio Visual &amp; Configuración
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
              Probá distintas tipografías, paletas y arquitecturas en vivo sobre datos reales.
            </p>
          </div>
          <button
            id="btn-close-settings"
            type="button"
            onClick={onClose}
            aria-label="Cerrar configuración"
            className="rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="macro-scroll flex-1 space-y-6 overflow-y-auto px-5 py-5">
          {/* 1. Temas & Tipografía */}
          <section className="space-y-3">
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ink-muted)]">
              1. Identidad Visual y Tipografía
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {THEME_CARDS.map((card) => {
                const active = uiPrefs.theme === card.id;
                return (
                  <button
                    key={card.id}
                    id={`settings-theme-${card.id}`}
                    type="button"
                    onClick={() => onChangeUiPrefs({ ...uiPrefs, theme: card.id })}
                    className={`group flex flex-col justify-between rounded-xl border p-3 text-left transition-all cursor-pointer ${
                      active
                        ? "border-[var(--brand-accent)] ring-2 ring-[var(--brand-accent)]/20 bg-[var(--brand-soft)]/50"
                        : "border-[var(--border-hairline)] bg-[var(--surface-elevated)] hover:border-[var(--border-strong)]"
                    }`}
                  >
                    <div>
                      {/* Mini preview swatch */}
                      <div
                        className="mb-2.5 flex h-12 items-end justify-between rounded-lg border border-black/10 p-2"
                        style={{ backgroundColor: card.canvas }}
                      >
                        <div className="flex items-center gap-1">
                          <span
                            className="h-5 w-2 rounded-xs"
                            style={{ backgroundColor: card.panel, border: "1px solid rgba(128,128,128,0.2)" }}
                          />
                          <span
                            className="h-3.5 w-8 rounded-xs"
                            style={{ backgroundColor: card.accent }}
                          />
                        </div>
                        <span
                          className="font-mono text-[10px] font-bold"
                          style={{ color: card.ink }}
                        >
                          9,42%
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-bold text-[var(--ink-primary)]">
                          {card.name}
                        </span>
                        {active && (
                          <Check className="h-3.5 w-3.5 text-[var(--brand-accent)]" />
                        )}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-[var(--brand-accent)]">
                        {card.fonts}
                      </div>
                    </div>
                    <p className="mt-1.5 text-[11px] leading-snug text-[var(--ink-muted)]">
                      {card.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2. Arquitectura de Layout */}
          <section className="space-y-3 border-t border-[var(--border-hairline)] pt-5">
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ink-muted)]">
              2. Arquitectura de Navegación
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  {
                    key: "rail" as UiLayout,
                    label: "Rail Lateral (Workstation)",
                    desc: "Sidebar fija con secciones, acceso rápido a familias y mayor espacio vertical para tablas.",
                    icon: <LayoutPanelLeft className="h-4 w-4" />,
                  },
                  {
                    key: "topbar" as UiLayout,
                    label: "Barra Superior (Editorial)",
                    desc: "Navegación horizontal de ancho completo ideal para pantallas compactas o presentaciones.",
                    icon: <PanelTop className="h-4 w-4" />,
                  },
                ] as const
              ).map((opt) => {
                const active = uiPrefs.layout === opt.key;
                return (
                  <button
                    key={opt.key}
                    id={`settings-layout-${opt.key}`}
                    type="button"
                    onClick={() => onChangeUiPrefs({ ...uiPrefs, layout: opt.key })}
                    className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors cursor-pointer ${
                      active
                        ? "border-[var(--brand-accent)] bg-[var(--brand-soft)]/50"
                        : "border-[var(--border-hairline)] bg-[var(--surface-elevated)] hover:border-[var(--border-strong)]"
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                        active
                          ? "border-[var(--brand-accent)]/30 bg-[var(--surface-panel)] text-[var(--brand-accent)]"
                          : "border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-muted)]"
                      }`}
                    >
                      {opt.icon}
                    </span>
                    <div>
                      <div className="text-xs font-bold text-[var(--ink-primary)]">
                        {opt.label}
                      </div>
                      <p className="mt-0.5 text-[11px] leading-snug text-[var(--ink-muted)]">
                        {opt.desc}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 3. Perfil Operativo Unificado */}
          <section className="space-y-3 border-t border-[var(--border-hairline)] pt-5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ink-muted)]">
              <Settings2 className="h-3.5 w-3.5" />
              3. Perfil Operativo Global
            </div>
            <p className="text-[11px] text-[var(--ink-muted)]">
              Aplica de forma consistente a Valuación DCF, Señales de Mesa, Sintéticos, Canje C↔D y Simulador de Switch.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)]/50 p-3 sm:col-span-3">
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Perfil de comisiones (+ derechos BYMA)
                </div>
                <CostProfileSelector
                  costs={executionCosts}
                  onChange={onChangeExecutionCosts}
                  variant="wide"
                  idPrefix="settings-cost"
                />
              </div>

              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)]/50 p-3">
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Base USD Soberanos
                </div>
                <div className="inline-flex w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-0.5 text-xs">
                  {(["ccl", "mep"] as const).map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => onChangeUsdPriceBasis(b)}
                      className={`flex-1 rounded-md py-1 font-mono text-[11px] font-semibold cursor-pointer ${
                        usdPriceBasis === b
                          ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]"
                          : "text-[var(--ink-muted)]"
                      }`}
                    >
                      {b === "ccl" ? "Cable" : "MEP"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)]/50 p-3 sm:col-span-2">
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Convención TIR USD
                </div>
                <div className="inline-flex w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-0.5 text-xs">
                  {(
                    [
                      { key: "tea" as const, label: "TEA ACT/365 (IAMC)" },
                      { key: "sa" as const, label: "Semestral (Bloomberg / NY)" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => onChangeUsdYieldConvention(opt.key)}
                      className={`flex-1 rounded-md py-1 font-mono text-[11px] font-semibold cursor-pointer ${
                        usdYieldConvention === opt.key
                          ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]"
                          : "text-[var(--ink-muted)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)]/50 p-3 sm:col-span-3">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                    Convención de precios (Estrategias multi-pata)
                  </span>
                  <span className="font-mono text-[10px] text-[var(--brand-accent)]">
                    Curvas siempre en Mid
                  </span>
                </div>
                <div className="inline-flex w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-0.5 text-xs sm:w-auto">
                  {(
                    [
                      { key: "executable" as const, label: "Ejecutable (puntas cruzadas)" },
                      { key: "mid" as const, label: "Mid (teórico)" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.key}
                      id={`settings-exec-${opt.key}`}
                      type="button"
                      onClick={() => onChangeExecutionPricingMode?.(opt.key)}
                      className={`flex-1 whitespace-nowrap rounded-md px-3 py-1 font-mono text-[11px] font-semibold transition-colors cursor-pointer sm:flex-none ${
                        executionPricingMode === opt.key
                          ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]"
                          : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-[11px] text-[var(--ink-muted)]">
                  Curvas y TIRs calibran siempre en Mid. Estrategias multi-pata cruzan puntas reales en Ejecutable (Ask compra / Bid venta).
                </p>
              </div>
            </div>
          </section>

          {/* 4. Conector Primary / pyRofex (avanzado, colapsado por defecto) */}
          <section className="border-t border-[var(--border-hairline)] pt-4">
            <button
              type="button"
              onClick={() => setShowPrimary((prev) => !prev)}
              className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] cursor-pointer"
            >
              <span className="inline-flex items-center gap-2">
                <Plug className="h-3.5 w-3.5 text-[var(--brand-accent)]" />
                Conector Primary / pyRofex (Avanzado)
              </span>
              <span className="font-mono text-[10px] text-[var(--ink-muted)]">
                {showPrimary ? "Ocultar" : "Mostrar"}
              </span>
            </button>

            {showPrimary && (
              <div className="mt-3 space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)]/40 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <p className="text-[11px] text-[var(--ink-muted)]">
                    Definí <code className="font-mono">PRIMARY_API_URL</code>,{" "}
                    <code className="font-mono">PRIMARY_USERNAME</code> y{" "}
                    <code className="font-mono">PRIMARY_PASSWORD</code> o ejecutá el bridge local.
                  </p>
                  <div className="flex items-center gap-2">
                    <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-0.5">
                      {(["remarkets", "production"] as const).map((env) => (
                        <button
                          key={env}
                          type="button"
                          onClick={() =>
                            onChangePrimaryConfig({ ...primaryConfig, environment: env })
                          }
                          className={`rounded-md px-2 py-0.5 text-[11px] font-semibold cursor-pointer ${
                            primaryConfig.environment === env
                              ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]"
                              : "text-[var(--ink-muted)]"
                          }`}
                        >
                          {env === "remarkets" ? "ReMarkets" : "Producción"}
                        </button>
                      ))}
                    </div>
                    <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-0.5">
                      {(["24hs", "CI"] as const).map((stl) => (
                        <button
                          key={stl}
                          type="button"
                          onClick={() =>
                            onChangePrimaryConfig({ ...primaryConfig, settlement: stl })
                          }
                          className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold cursor-pointer ${
                            primaryConfig.settlement === stl
                              ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]"
                              : "text-[var(--ink-muted)]"
                          }`}
                        >
                          {stl}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="relative overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-100">
                  <button
                    type="button"
                    onClick={() => void handleCopySnippet()}
                    className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-1 font-sans text-[10px] font-semibold text-slate-200 hover:bg-slate-700 cursor-pointer"
                  >
                    {copiedSnippet ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedSnippet ? "Copiado" : "Copiar"}
                  </button>
                  <pre className="pr-16 leading-relaxed">{bridgeSnippet}</pre>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
