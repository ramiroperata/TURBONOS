"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { NBSP } from "@/lib/macro/formatMacro";
import type { EquitySection } from "../equityLocation";
import type { CorporateBondRow, UsdPriceBasis, UsdYieldConvention } from "@/types/turbonos";

/** Las ONs de la empresa, con los precios y la convención que esté usando la pantalla. */
export interface CompanyBonds {
  rows: readonly CorporateBondRow[];
  status: "loading" | "ready" | "error";
  basis: UsdPriceBasis;
  convention: UsdYieldConvention;
  /** Solo dentro de la app: afuera no hay detalle que abrir. */
  onOpenBond?: (ticker: string) => void;
  onOpenIssuer?: (issuer: string) => void;
}

export const LINK = "underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]";

/** Enlace al documento original. */
export function SourceLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={LINK}>
      {children}
      {NBSP}
      <ExternalLink aria-hidden className="mb-0.5 inline h-3 w-3" />
    </a>
  );
}

export const TEXT_BUTTON = `inline-flex min-h-8 cursor-pointer items-center text-[0.8125rem] text-[var(--ink-secondary)] ${LINK}`;

/** Lleva a otra sección de Acciones: dentro de la app cambia sin recargar; en la página propia de un papel, es un enlace. */
export function SectionLink({ section, onOpen, children }: { section: EquitySection; onOpen?: () => void; children: ReactNode }) {
  const className = `${TEXT_BUTTON} mt-1 self-start`;
  return onOpen ? (
    <button type="button" onClick={onOpen} className={className}>
      {children}
    </button>
  ) : (
    <Link href={`/?view=equity&sec=${section}`} className={className}>
      {children}
    </Link>
  );
}

/** Dos números que se miran juntos, cada uno con lo que es. */
export function PairedFigures({ items }: { items: ReadonlyArray<{ label: string; value: string; hint: string }> }) {
  return (
    <dl className="grid gap-px overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--border-hairline)] @lg:grid-cols-2">
      {items.map(({ label, value, hint }) => (
        <div key={label} className="bg-[var(--surface-subtle)] px-3.5 py-2.5">
          <dt className="text-[0.8125rem] text-[var(--ink-secondary)]">{label}</dt>
          <dd>
            <span className="text-lg font-semibold tabular-nums text-[var(--ink-primary)]">{value}</span>
            <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{hint}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
