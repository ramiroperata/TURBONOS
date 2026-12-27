"use client";

import { useMemo, useState } from "react";
import { nextBalance } from "@/engine/calendar/balanceDeadline";
import { addDays } from "@/engine/calendar/dates";
import { companyTimeline, type TimelineItem } from "@/engine/equity/companyTimeline";
import type { CompanyCredit } from "@/lib/equity/companyData";
import type { FundamentalPoint } from "@/engine/equity/fundamentals";
import type { Loaded } from "@/lib/equity/useCompany";
import { formatDateAR } from "@/lib/format";
import { formatDateTimeAR } from "@/lib/macro/formatMacro";
import type { CompanyEventsResponse } from "@/types/equity";
import { EmptyChart, MacroCard, Segmented } from "../../macro/parts";
import { HowItWorks } from "../../macro/TrendBlock";
import { RetryNotice } from "../equityParts";
import { SourceLink, TEXT_BUTTON } from "./companyParts";

const KIND_LABEL: Record<TimelineItem["kind"], string> = { fact: "Hecho relevante", dividend: "Dividendos", meeting: "Asamblea", balance: "Balance" };
const FILTERS = [
  { value: "all", label: "Todo", kinds: null },
  { value: "fact", label: "Hechos", kinds: ["fact"] },
  { value: "balance", label: "Balances", kinds: ["balance"] },
  // Dividendos y asambleas, en una palabra que entre en el celular.
  { value: "payout", label: "Accionistas", kinds: ["dividend", "meeting"] },
] as const;
type Filter = (typeof FILTERS)[number]["value"];

const FIRST = 8;
const YEAR_DAYS = 365;

const titleOf = ({ kind, title, closeISO }: TimelineItem) => (kind === "balance" ? `Balance al ${formatDateAR(closeISO!)}` : (title ?? "Hecho relevante sin título"));

/** Lo que la empresa informó en la CNV, con el título que cargó y sin interpretarlo. */
export function NewsCard({
  symbol,
  events,
  points,
  credit,
  sessionISO,
  className,
}: {
  symbol: string;
  events: Loaded<CompanyEventsResponse>;
  points: readonly FundamentalPoint[];
  credit: CompanyCredit | null;
  sessionISO: string;
  className?: string;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [isOpen, setIsOpen] = useState(false);
  const { data, status, refresh } = events;
  const since = data?.sinceISO ?? addDays(sessionISO, -YEAR_DAYS);
  const items = useMemo(() => companyTimeline(data?.events ?? [], points.map((p) => p.filing), since), [data, points, since]);
  const kinds: readonly string[] | null = FILTERS.find((f) => f.value === filter)!.kinds;
  const matching = kinds ? items.filter((i) => kinds.includes(i.kind)) : items;
  const shown = isOpen ? matching : matching.slice(0, FIRST);
  const options = FILTERS.filter(({ kinds: own }) => !own || items.some((i) => (own as readonly string[]).includes(i.kind)));
  const next = credit?.latest ? nextBalance(credit.latest.closeISO, credit.issuer.fiscalYearEndMonth) : null;
  return (
    <MacroCard
      id="ficha-novedades"
      title="Novedades"
      note={
        <>
          Lo que presentó en la CNV desde el {formatDateAR(since)}, con el título original.{" "}
          {data && <SourceLink href={data.url}>Ver en la CNV</SourceLink>}
        </>
      }
      controls={options.length > 2 ? <Segmented label="Qué novedades se ven" options={options} value={filter} onChange={setFilter} /> : undefined}
      issue={data?.isStored ? `La CNV no responde: es lo que se leyó el ${formatDateTimeAR(data.readAt)}.` : null}
      className={className}
    >
      {!data && status === "error" && (
        <div className="mb-3">
          <RetryNotice text={items.length > 0 ? "La CNV no responde: faltan los hechos relevantes, y quedan los balances ya cargados." : "La CNV no responde."} onRetry={refresh} />
        </div>
      )}
      {!data && status === "loading" && (
        <p role="status" className="mb-2 text-[0.8125rem] text-[var(--ink-secondary)]">
          Leyendo la CNV…
        </p>
      )}
      {shown.length > 0 ? (
        <ul className="divide-y divide-[var(--border-hairline)]">
          {shown.map((item) => (
            <li key={item.id} className="grid grid-cols-[5.25rem_1fr] gap-x-3 py-2 text-[0.8125rem]">
              <span className="font-mono tabular-nums text-[var(--ink-secondary)]">
                {formatDateAR(item.date)}
                {item.time && <span className="block text-[0.6875rem]">{item.time}</span>}
              </span>
              <span className="min-w-0">
                <span className="break-words text-[var(--ink-primary)]">
                  <SourceLink href={item.url}>{titleOf(item)}</SourceLink>
                </span>
                <span className="block text-xs text-[var(--ink-secondary)]">
                  {KIND_LABEL[item.kind]}
                  {item.category && ` · ${item.category}`}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        data && <EmptyChart text={`${symbol} no presentó novedades en este período.`} />
      )}
      {matching.length > FIRST && (
        <button type="button" aria-expanded={isOpen} onClick={() => setIsOpen((v) => !v)} className={`${TEXT_BUTTON} mt-1 self-start`}>
          {isOpen ? "Ver menos" : `Ver las ${matching.length}`}
        </button>
      )}
      {next && (
        <HowItWorks>
          {sessionISO > next.dueISO
            ? `El plazo para presentar el balance al ${formatDateAR(next.closeISO)} venció el ${formatDateAR(next.dueISO)} y todavía no está cargado acá.`
            : `Próximo balance: el del ${formatDateAR(next.closeISO)}. El plazo de la CNV vence el ${formatDateAR(next.dueISO)}; la empresa puede presentarlo antes.`}
        </HowItWorks>
      )}
    </MacroCard>
  );
}
