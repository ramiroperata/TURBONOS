"use client";

import { createContext, useContext } from "react";
import { heldAmong, heldInText, heldText, NO_HELD_BONDS, type HeldBond, type HeldBonds } from "@/lib/portfolio/heldBonds";

/** Lo que hay en la cartera, para las marcas de una pantalla. Sin proveedor no se marca nada. */
export const HeldBondsContext = createContext<HeldBonds>(NO_HELD_BONDS);

function Mark({ held, isNamed }: { held: HeldBond[]; isNamed: boolean }) {
  if (held.length === 0) return null;
  return (
    <span
      data-held={held.map((h) => h.ticker).join(" ")}
      title={held.map(heldText).join(" · ")}
      className="inline-block rounded border border-[var(--border-strong)] bg-[var(--surface-panel)] px-1 font-sans text-[0.625rem] font-semibold normal-case leading-4 tracking-normal text-[var(--ink-primary)]"
    >
      En cartera{isNamed && `: ${held.map((h) => h.ticker).join(", ")}`}
    </span>
  );
}

/** Marca que un papel ya está en la cartera, en cualquiera de sus especies. */
export function HeldMark({ ticker }: { ticker: string }) {
  return <Mark held={heldAmong(useContext(HeldBondsContext), [ticker])} isNamed={false} />;
}

/** Lo mismo para un par o una estructura: dice cuáles se tienen. */
export function HeldPairMark({ tickers }: { tickers: readonly string[] }) {
  return <Mark held={heldAmong(useContext(HeldBondsContext), tickers)} isNamed />;
}

/** Los papeles en cartera que nombra el texto de una señal. */
export function HeldTextMark({ text }: { text: string }) {
  return <Mark held={heldInText(useContext(HeldBondsContext), text)} isNamed />;
}

/** Para una lista desplegable, donde solo entra texto. El elegido no lo lleva: su marca va al lado de la lista. */
export function useHeldSuffix(): (ticker: string, selected: string | undefined) => string {
  const held = useContext(HeldBondsContext);
  return (ticker, selected) => (ticker !== selected && held.has(ticker) ? " · en cartera" : "");
}
