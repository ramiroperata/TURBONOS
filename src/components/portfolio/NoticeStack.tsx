import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { listNames } from "./ui";

export interface PortfolioNotice {
  isOn: boolean;
  /** Para el renglón que los junta: en minúscula y sin punto. */
  title: string;
  body: ReactNode;
  /** Ya está reflejado en los 8 controles de HealthPanel: no duplicarlo en Resumen. */
  coveredByHealth?: boolean;
  /** Requiere acción inmediata o alerta crítica: visible incluso con HealthPanel colapsado. */
  urgent?: boolean;
}

const BOX = "rounded-lg border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] text-[0.8125rem] text-[var(--ink-primary)]";

/** Lo que falta o no cierra en la cartera. Uno solo va entero; varios se juntan en un renglón que dice cuáles son y se abre. */
export function NoticeStack({ notices }: { notices: readonly PortfolioNotice[] }) {
  if (notices.length === 0) return null;
  if (notices.length === 1) {
    return (
      <div role="status" className={`${BOX} px-3 py-2`}>
        {notices[0].body}
      </div>
    );
  }
  return (
    <details id="pf-avisos" className={`group ${BOX}`}>
      <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 [&::-webkit-details-marker]:hidden">
        <span role="status">
          <strong className="font-semibold">{notices.length} avisos:</strong> {listNames(notices.map((n) => n.title))}.
        </span>
        <ChevronDown aria-hidden className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      <ul className="space-y-2 border-t border-[var(--signal-warn)] px-3 py-2">
        {notices.map((n) => (
          <li key={n.title}>{n.body}</li>
        ))}
      </ul>
    </details>
  );
}
