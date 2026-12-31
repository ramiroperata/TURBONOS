"use client";

import { useState } from "react";
import { typedDecimal } from "@/lib/format";

interface NumericInputProps {
  id?: string;
  value: number | undefined;
  placeholder?: string;
  onChange: (nextValue: number | undefined) => void;
  allowEmpty?: boolean;
  decimals?: number;
  /** Muestra la coma decimal, para que no desentone al lado de números ya formateados. */
  comma?: boolean;
  /** Lee "31.000" como treinta y un mil. Para plata y cantidades: siempre con `comma`. */
  thousands?: boolean;
  suffix?: string;
  min?: number;
  max?: number;
  highlighted?: boolean;
  highlightTone?: "global" | "custom";
  className?: string;
  ariaLabel?: string;
  title?: string;
  /** Marca el input para que DialogFrame lo enfoque al abrirse. */
  dataAutofocus?: boolean;
}

function formatNumericValue(
  v: number | undefined,
  decimals?: number,
  comma = false
): string {
  if (v === undefined || !Number.isFinite(v)) return "";
  const text = decimals === undefined ? String(v) : Number(v.toFixed(decimals)).toString();
  return comma ? text.replace(".", ",") : text;
}

/**
 * Input numérico financiero ergonómico (React 19, sin efectos de sincronización):
 * - Acepta punto o coma decimal durante la edición
 * - Recalcula en tiempo real al escribir números válidos
 * - Nunca bloquea estados intermedios como "2." o ""
 */
export function NumericInput({
  id,
  value,
  placeholder,
  onChange,
  allowEmpty = false,
  decimals,
  comma = false,
  thousands = false,
  suffix,
  min,
  max,
  highlighted = false,
  highlightTone = "global",
  className = "",
  ariaLabel,
  title,
  dataAutofocus = false,
}: NumericInputProps) {
  const [focused, setFocused] = useState(false);
  const [draftText, setDraftText] = useState<string>("");

  const displayValue = focused
    ? draftText
    : formatNumericValue(value, decimals, comma);

  const handleFocus = () => {
    setDraftText(formatNumericValue(value, decimals, comma));
    setFocused(true);
  };

  const handleChange = (raw: string) => {
    const sanitized = typedDecimal(raw, thousands);
    const isNumber = /^-?\d*\.?\d*$/.test(sanitized);
    // "1.850.0" todavía no es un número, pero hay que poder terminar de escribirlo.
    if (!isNumber && !(thousands && /^[\d.]*,?\d*$/.test(raw))) return;

    setDraftText(raw);
    if (!isNumber) return;

    if (sanitized === "" || sanitized === "-" || sanitized === ".") {
      if (allowEmpty && sanitized === "") {
        onChange(undefined);
      }
      return;
    }

    const parsed = Number(sanitized);
    if (!Number.isFinite(parsed)) return;
    if (min !== undefined && parsed < min) return;
    if (max !== undefined && parsed > max) return;

    onChange(parsed);
  };

  const handleBlur = () => {
    const sanitized = typedDecimal(draftText, thousands).trim();
    setFocused(false);

    if (sanitized === "") {
      if (allowEmpty) {
        onChange(undefined);
      }
      return;
    }

    const parsed = Number(sanitized);
    if (!Number.isFinite(parsed)) return;

    let clamped = parsed;
    if (min !== undefined && clamped < min) clamped = min;
    if (max !== undefined && clamped > max) clamped = max;

    onChange(clamped);
  };

  const toneClass = highlighted
    ? highlightTone === "custom"
      ? "border-[var(--border-strong)] bg-[var(--signal-warn-soft)] text-[var(--signal-warn)] focus:border-[var(--signal-warn)] focus:ring-[var(--signal-warn)]/20"
      : "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--brand-accent)] focus:border-[var(--brand-accent)] focus:ring-[var(--brand-accent)]/20"
    : "border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-primary)] hover:border-[var(--border-strong)] focus:border-[var(--brand-accent)] focus:ring-[var(--brand-accent)]/20";

  // Tailwind no resuelve por orden dos clases del mismo tipo: el ancho y el aire propios
  // solo van cuando quien lo usa no trae los suyos.
  const widthClass = /(?:^|\s)w-/.test(className) ? "" : "w-full";
  const paddingClass = /(?:^|\s)px?-/.test(className) ? "" : `py-1 pl-1.5 text-xs ${suffix ? "pr-6" : "pr-1.5"}`;

  return (
    <div className="relative flex items-center">
      <input
        id={id}
        type="text"
        inputMode="decimal"
        value={displayValue}
        placeholder={placeholder}
        aria-label={ariaLabel}
        title={title}
        data-autofocus={dataAutofocus ? "" : undefined}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onChange={(e) => handleChange(e.target.value)}
        className={`${widthClass} rounded-md border font-mono tabular-nums transition-colors focus:outline-none focus:ring-2 placeholder:text-[var(--ink-muted)] ${toneClass} ${paddingClass} ${className}`}
      />
      {suffix && (
        <span className="pointer-events-none absolute right-2 font-mono text-[0.6875rem] text-[var(--ink-muted)]">
          {suffix}
        </span>
      )}
    </div>
  );
}
