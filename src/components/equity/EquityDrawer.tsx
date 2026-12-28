"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { ArrowRight } from "lucide-react";
import { Overlay, OverlayClose } from "../Overlay";
import { SectionLink } from "./company/companyParts";
import { EquityIdentity } from "./PriceBlock";
import { PaperPrice, SummaryTab } from "./SummaryTab";
import { usePaper, type PaperProps } from "./usePaper";

/** El resumen de un papel, al costado de la tabla. Lo demás está en su página, en solapas. */
export function EquityDrawer({
  onClose,
  onChangeCurrency,
  onOpenComparables,
  ...props
}: PaperProps & {
  onClose: () => void;
  /** Pasa a Fundamentales con la fila de este papel a la vista. */
  onOpenComparables: () => void;
}) {
  const { symbol, list, row, session } = props;
  const paper = usePaper(props);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    contentRef.current?.scrollTo(0, 0);
  }, [symbol]);

  return (
    <Overlay
      kind="drawer"
      id="equity-drawer"
      label={`Ficha de ${symbol}`}
      onClose={onClose}
      widthClass="max-w-3xl"
      className="bg-[var(--surface-canvas)]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-3.5 sm:px-5">
        <EquityIdentity symbol={symbol} list={list} sessionISO={session.iso} isThin={row?.isThin} />
        <div className="flex shrink-0 items-center gap-1.5">
          <Link
            href={`/accion/${symbol}`}
            className="accent-solid inline-flex min-h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[0.8125rem] font-semibold"
          >
            <span className="hidden sm:inline">Abrir ficha completa</span>
            <span className="sm:hidden">Ficha completa</span>
            <ArrowRight aria-hidden className="h-3.5 w-3.5" />
          </Link>
          <OverlayClose label={`Cerrar la ficha de ${symbol}`} />
        </div>
      </div>
      <div ref={contentRef} className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5 [&_section]:scroll-mt-4">
        <div className="@container">
          <div className="grid grid-cols-1 gap-4">
            <PaperPrice paper={paper} onChangeCurrency={onChangeCurrency} />
            <SummaryTab paper={paper} />
            {list === "stocks" && paper.view.isCovered && (
              <SectionLink section="fundamentales" onOpen={onOpenComparables}>
                Comparar con las demás
              </SectionLink>
            )}
          </div>
        </div>
      </div>
    </Overlay>
  );
}
