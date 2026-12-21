"use client";

import { useMemo, useState } from "react";
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import emComparablesData from "@/data/em_comparables.json";
import {
  RATING_AGENCIES,
  computeCompositeRating,
  computeEmBucketSummaries,
  computeEmPeerRows,
} from "@/engine/ecosystemEngine";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import type {
  CurveFitResult,
  EmComparablesFile,
  RatingAgency,
  RatingBucket,
  SovereignRatingInfo,
} from "@/types/turbonos";

const EM_DATA = emComparablesData as EmComparablesFile;

const AGENCY_LABEL: Record<RatingAgency, string> = { sp: "S&P", moodys: "Moody's", fitch: "Fitch" };

const BUCKET_LABEL: Record<RatingBucket, string> = {
  IG: "IG",
  BB: "BB",
  B: "B",
  CCC_OR_BELOW: "CCC",
  NR: "NR",
};

const formatBps = (bps: number | null) =>
  bps === null ? "—" : `${bps > 0 ? "+" : ""}${formatNumberAR(bps, 0)} pb`;

function BucketBadge({ bucket }: { bucket: RatingBucket }) {
  return (
    <span className="rounded border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ink-primary)]">
      {BUCKET_LABEL[bucket]}
    </span>
  );
}

function agencyRatings(info: SovereignRatingInfo): string {
  return RATING_AGENCIES.map((a) => info.ratings[a] ?? "NR").join(" / ");
}

function outlookDetail(info: SovereignRatingInfo): string {
  return RATING_AGENCIES.map((a) => {
    const code = info.ratings[a];
    if (!code) return `${AGENCY_LABEL[a]}: NR`;
    const outlook = info.outlooks?.[a];
    return `${AGENCY_LABEL[a]}: ${code}${outlook ? ` (${outlook.toLowerCase()})` : ""}`;
  }).join(" · ");
}

function SegmentedButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`cursor-pointer rounded-md px-2.5 py-1 font-mono text-[11px] font-semibold ${
        active ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]" : "text-[var(--ink-secondary)]"
      }`}
    >
      {children}
    </button>
  );
}

const segmentedClass =
  "inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5";

/** Comparables soberanos EM: ratings por agencia, bucket de consenso y spread argentino en pb. */
export function EmComparablesPanel({
  argCurve,
  argMedianNyTir,
  argMedianArgTir,
}: {
  argCurve?: CurveFitResult;
  argMedianNyTir: number | null;
  argMedianArgTir: number | null;
}) {
  const [bucketFilter, setBucketFilter] = useState<RatingBucket | "ALL">("ALL");

  const rows = useMemo(
    () => computeEmPeerRows(EM_DATA.peers, argCurve),
    [argCurve]
  );
  const summaries = useMemo(() => computeEmBucketSummaries(rows, argCurve), [rows, argCurve]);
  const visibleRows = rows.filter((r) => bucketFilter === "ALL" || r.composite.bucket === bucketFilter);
  const visibleSummaries = summaries.filter((s) => bucketFilter === "ALL" || s.bucket === bucketFilter);

  const argentina = EM_DATA.argentina;
  const argComposite = computeCompositeRating(argentina.ratings);
  const ratingsAsOf = [argentina, ...EM_DATA.peers].map((p) => p.ratingsAsOf).sort()[0];

  const scatterData = visibleRows.map((r) => ({
    country: r.peer.country,
    bucket: BUCKET_LABEL[r.composite.bucket],
    detail: outlookDetail(r.peer),
    x: Number(r.modifiedDuration.toFixed(2)),
    peerYield: r.peer.yield5yPct,
    spread: r.argSpreadBps,
  }));
  const argLine = (argCurve?.points ?? []).map((p) => ({ x: p.x, argYield: p.y }));

  return (
    <section
      id="em-comparables-section"
      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)]"
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
            Comparables soberanos emergentes por rating
          </h3>
          <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
            Ratings verificados al {formatDateAR(ratingsAsOf)} · TIR y EMBI de referencia, cargados el {formatDateAR(EM_DATA.yieldsAsOf)}
          </p>
          <p className="text-[11px] text-[var(--ink-rail-muted)]">{EM_DATA.asOfLabel}.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
          <span
            title={outlookDetail(argentina)}
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1 text-[var(--ink-primary)]"
          >
            Argentina <BucketBadge bucket={argComposite.bucket} /> {agencyRatings(argentina)}
          </span>
          <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1 text-[var(--ink-primary)]">
            ARG NY med.: <strong>{formatPct(argMedianNyTir, 2)}</strong>
          </span>
          <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1 text-[var(--ink-primary)]">
            ARG Local med.: <strong>{formatPct(argMedianArgTir, 2)}</strong>
          </span>
        </div>
      </div>

      <div className="mb-3">
        <div className={segmentedClass} role="group" aria-label="Filtrar comparables por rating">
          <SegmentedButton active={bucketFilter === "ALL"} onClick={() => setBucketFilter("ALL")}>
            Todos
          </SegmentedButton>
          {summaries.map((s) => (
            <SegmentedButton key={s.bucket} active={bucketFilter === s.bucket} onClick={() => setBucketFilter(s.bucket)}>
              {BUCKET_LABEL[s.bucket]}
            </SegmentedButton>
          ))}
        </div>
      </div>

      <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {visibleSummaries.map((s) => (
          <div
            key={s.bucket}
            data-testid={`em-bucket-${s.bucket}`}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3 py-2"
          >
            <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--ink-secondary)]">
              <span>
                Argentina vs mediana <BucketBadge bucket={s.bucket} />
              </span>
              <strong className="font-mono text-sm tabular-nums text-[var(--brand-accent)]">
                {formatBps(s.argVsMedianBps)}
              </strong>
            </div>
            <div className="mt-1 font-mono text-[11px] tabular-nums text-[var(--ink-primary)]">
              TIR 5A {formatPct(s.medianYieldPct, 2)} · MD {formatNumberAR(s.medianModifiedDuration, 2)} · EMBI{" "}
              {s.medianSpreadBps === null ? "—" : `${formatNumberAR(s.medianSpreadBps, 0)} pb`}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--ink-rail-muted)]">{s.countries.join(", ")}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="xl:col-span-4">
          <div className="mb-1 flex flex-wrap gap-3 text-[11px] text-[var(--ink-secondary)]">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--data-series-2)]" />
              Comparables EM
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-0.5 w-3 bg-[var(--brand-accent)]" />
              Curva Argentina Ley NY
            </span>
          </div>
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart margin={{ top: 8, right: 12, bottom: 4, left: -8 }}>
                <CartesianGrid stroke="var(--border-hairline)" strokeDasharray="3 3" />
                <XAxis
                  type="number"
                  dataKey="x"
                  domain={["auto", "auto"]}
                  allowDuplicatedCategory={false}
                  tick={{ fill: "var(--ink-rail-muted)", fontSize: 11 }}
                  stroke="var(--border-strong)"
                  tickFormatter={(v: number) => `${formatNumberAR(v, 1)}a`}
                />
                <YAxis
                  domain={["auto", "auto"]}
                  tick={{ fill: "var(--ink-rail-muted)", fontSize: 11 }}
                  stroke="var(--border-strong)"
                  tickFormatter={(v: number) => `${formatNumberAR(v, 0)}%`}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    const point = payload?.find((p) => p.dataKey === "peerYield")?.payload as
                      | (typeof scatterData)[number]
                      | undefined;
                    if (!active || !point) return null;
                    return (
                      <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3 py-2 text-xs text-[var(--ink-primary)] shadow-md">
                        <div className="font-semibold">
                          {point.country} · {point.bucket}
                        </div>
                        <div className="text-[var(--ink-secondary)]">{point.detail}</div>
                        <div className="font-mono tabular-nums">
                          TIR {formatPct(point.peerYield, 1)} · MD {formatNumberAR(point.x, 2)} · ARG {formatBps(point.spread)}
                        </div>
                      </div>
                    );
                  }}
                />
                <Line
                  data={argLine}
                  dataKey="argYield"
                  name="Argentina Ley NY"
                  stroke="var(--brand-accent)"
                  strokeWidth={2}
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
                <Scatter
                  data={scatterData}
                  dataKey="peerYield"
                  name="Comparables EM"
                  fill="var(--data-series-2)"
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="overflow-x-auto xl:col-span-8">
          <table className="w-full min-w-[720px] border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                <th className="py-2 pl-3 pr-2 text-left">País</th>
                <th className="px-2 py-2 text-left">S&amp;P / Moody&apos;s / Fitch</th>
                <th className="px-2 py-2 text-left">Perspectiva</th>
                <th className="px-2 py-2 text-right">EMBI ref.</th>
                <th className="px-2 py-2 text-right">TIR 5A</th>
                <th className="px-2 py-2 text-right">TIR 10A</th>
                <th className="px-2 py-2 text-right">MD</th>
                <th className="px-2 py-2 text-right" title="Curva argentina Ley NY interpolada en la misma duration">
                  ARG NY vs país
                </th>
                <th className="py-2 pl-3 pr-2 text-left">Nota</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] tabular-nums">
              {visibleRows.map((r) => (
                <tr key={r.peer.country} className="hover:bg-[var(--surface-subtle)]">
                  <td className="py-2 pl-3 pr-2 font-semibold text-[var(--ink-primary)]">
                    <span className="inline-flex items-center gap-1.5">
                      {r.peer.country} <BucketBadge bucket={r.composite.bucket} />
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 font-mono text-[var(--ink-primary)]">{agencyRatings(r.peer)}</td>
                  <td className="px-2 py-2 text-[var(--ink-secondary)]" title={outlookDetail(r.peer)}>
                    {r.peer.outlook ?? "—"}
                  </td>
                  <td className="px-2 py-2 whitespace-nowrap text-right font-mono text-[var(--ink-secondary)]">{formatNumberAR(r.peer.embiBps, 0)} pb</td>
                  <td className="px-2 py-2 text-right font-mono text-[var(--ink-primary)]">{formatPct(r.peer.yield5yPct, 1)}</td>
                  <td className="px-2 py-2 text-right font-mono text-[var(--ink-secondary)]">{formatPct(r.peer.yield10yPct, 1)}</td>
                  <td className="px-2 py-2 text-right font-mono text-[var(--ink-secondary)]">{formatNumberAR(r.modifiedDuration, 2)}</td>
                  <td className="px-2 py-2 whitespace-nowrap text-right font-mono font-semibold text-[var(--brand-accent)]">{formatBps(r.argSpreadBps)}</td>
                  <td className="py-2 pl-3 pr-2 text-[11px] text-[var(--ink-secondary)]">{r.peer.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
