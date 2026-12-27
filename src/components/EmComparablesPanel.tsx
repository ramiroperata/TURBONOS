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
  resolveEmbi,
  resolveUst5y,
} from "@/engine/ecosystemEngine";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import { usePolledJson } from "@/lib/usePolledJson";
import type {
  CurveFitResult,
  EmBucketSummary,
  EmComparablesFile,
  EmLiveData,
  EmPeerRow,
  RatingAgency,
  RatingBucket,
  SourcedValue,
  SovereignRatingInfo,
  UstCurve,
} from "@/types/turbonos";
import { InfoTip } from "./InfoTip";

const EM_DATA = emComparablesData as EmComparablesFile;

const AGENCY_LABEL: Record<RatingAgency, string> = { sp: "S&P", moodys: "Moody's", fitch: "Fitch" };

const BUCKET_LABEL: Record<RatingBucket, string> = {
  IG: "IG",
  BB: "BB",
  B: "B",
  CCC_OR_BELOW: "CCC",
  NR: "NR",
};

/** Son datos de cierre: alcanza con volver a consultar cada media hora. */
const LIVE_POLL_MS = 30 * 60 * 1000;

const formatBps = (bps: number | null) =>
  bps === null ? "—" : `${bps > 0 ? "+" : ""}${formatNumberAR(bps, 0)} pb`;

function BucketBadge({ bucket }: { bucket: RatingBucket }) {
  return (
    <span className="rounded border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold text-[var(--ink-primary)]">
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

/** Fuente y fecha de corte de un dato. */
function sourceLine(v: SourcedValue): string {
  return `${v.source} · ${formatDateAR(v.asOf)}`;
}

function tirDetail(r: EmPeerRow): string {
  if (r.derivedFrom) {
    const { ust, embi } = r.derivedFrom;
    return `Aproximada, no es la cotización de un eurobono: Treasury a 5 años ${formatPct(ust.value, 2)} (${sourceLine(ust)}) + EMBIG ${formatNumberAR(embi.value, 0)} pb (${sourceLine(embi)})`;
  }
  if (r.peer.yieldMethod === "EUROBOND") {
    return `Eurobono ${r.peer.instrument.name}: ${formatPct(r.peer.yieldUsdPct, 2)} semestral según ${r.peer.yieldsSource}, al ${formatDateAR(r.peer.yieldsAsOf)}`;
  }
  return "Sin dato verificable";
}

function cutLabel(s: EmBucketSummary): string {
  return s.oldestAsOf === s.newestAsOf
    ? formatDateAR(s.oldestAsOf)
    : `${formatDateAR(s.oldestAsOf)} a ${formatDateAR(s.newestAsOf)}`;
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
      className={`cursor-pointer rounded-md px-2.5 py-1 font-mono text-[0.6875rem] font-semibold ${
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
  ust,
  argCurve,
  argMedianNyTir,
  argMedianArgTir,
}: {
  ust: UstCurve;
  argCurve?: CurveFitResult;
  argMedianNyTir: number | null;
  argMedianArgTir: number | null;
}) {
  const [bucketFilter, setBucketFilter] = useState<RatingBucket | "ALL">("ALL");

  const [live, setLive] = useState<EmLiveData | null>(null);
  usePolledJson<EmLiveData>("/api/em-comparables", {
    intervalMs: LIVE_POLL_MS,
    onData: (data) => {
      if (data?.embig) setLive(data);
    },
  });

  const ust5y = useMemo(() => resolveUst5y(ust), [ust]);
  const argEmbi = useMemo(() => resolveEmbi(EM_DATA.argentina, live), [live]);
  const rows = useMemo(
    () => computeEmPeerRows(EM_DATA.peers, ust5y, live, argCurve),
    [argCurve, live, ust5y]
  );
  const summaries = useMemo(() => computeEmBucketSummaries(rows, argCurve), [rows, argCurve]);
  const visibleRows = rows.filter((r) => bucketFilter === "ALL" || r.composite.bucket === bucketFilter);
  const visibleSummaries = summaries.filter((s) => bucketFilter === "ALL" || s.bucket === bucketFilter);

  const argentina = EM_DATA.argentina;
  const argComposite = computeCompositeRating(argentina.ratings);
  const ratingsAsOf = [argentina, ...EM_DATA.peers].map((p) => p.ratingsAsOf).sort()[0];

  const scatterData = visibleRows.flatMap((r) =>
    r.tir && r.modifiedDuration !== null
      ? [
          {
            country: r.peer.country,
            bucket: BUCKET_LABEL[r.composite.bucket],
            detail: outlookDetail(r.peer),
            source: tirDetail(r),
            x: Number(r.modifiedDuration.toFixed(2)),
            peerYield: r.tir.value,
            spread: r.argSpreadBps,
          },
        ]
      : []
  );
  const embigRows = rows.filter((r) => r.peer.embigSeries);
  const embigLive = embigRows.length > 0 && embigRows.every((r) => r.embi?.live);
  const argLine = (argCurve?.points ?? []).map((p) => ({ x: p.x, argYield: p.y }));

  return (
    <section
      id="em-comparables-section"
      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)]"
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-0.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              Comparables soberanos emergentes por rating
            </h3>
            <InfoTip label="Comparables soberanos emergentes">
              {embigLive && "EMBIG diario del BCRP. "}≈ marca una TIR aproximada como Treasury a 5 años ({formatPct(ust5y.value, 2)} al {formatDateAR(ust5y.asOf)}) + EMBIG, no la cotización de un eurobono.
            </InfoTip>
          </div>
          <p className="mt-0.5 text-[0.6875rem] text-[var(--ink-secondary)]">
            Ratings verificados al {formatDateAR(ratingsAsOf)} · TIR en TEA, cada una con su fuente y fecha de corte
          </p>
          {!embigLive && (
            <p className="text-[0.6875rem] text-[var(--ink-rail-muted)]">La API del BCRP no respondió: se muestra el último EMBIG guardado, con su fecha.</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 font-mono text-[0.6875rem] tabular-nums">
          <span
            title={outlookDetail(argentina)}
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1 text-[var(--ink-primary)]"
          >
            Argentina <BucketBadge bucket={argComposite.bucket} /> {agencyRatings(argentina)}
          </span>
          {argEmbi && (
            <span
              title={sourceLine(argEmbi)}
              className="rounded border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1 text-[var(--ink-primary)]"
            >
              EMBI ARG: <strong>{formatNumberAR(argEmbi.value, 0)} pb</strong> al {formatDateAR(argEmbi.asOf)}
            </span>
          )}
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

      <div className="mb-3 grid grid-cols-1 gap-2 md:grid-cols-2">
        {visibleSummaries.map((s) => (
          <div
            key={s.bucket}
            data-testid={`em-bucket-${s.bucket}`}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3 py-2"
          >
            <div className="flex items-center justify-between gap-2 text-[0.6875rem] text-[var(--ink-secondary)]">
              <span>
                Argentina vs mediana <BucketBadge bucket={s.bucket} />
              </span>
              <strong className="font-mono text-sm tabular-nums text-[var(--brand-accent)]">
                {formatBps(s.argVsMedianBps)}
              </strong>
            </div>
            <div className="mt-1 font-mono text-[0.6875rem] tabular-nums text-[var(--ink-primary)]">
              TIR {formatPct(s.medianYieldPct, 2)} · MD {formatNumberAR(s.medianModifiedDuration, 2)} · EMBI{" "}
              {s.medianSpreadBps === null
                ? "—"
                : `${formatNumberAR(s.medianSpreadBps, 0)} pb (${s.embiCountries.join(", ")})`}
            </div>
            <div className="mt-0.5 text-[0.6875rem] text-[var(--ink-secondary)]">
              {s.countries.map((c) => (s.derivedCountries.includes(c) ? `${c} ≈` : c)).join(", ")}
            </div>
            <div className="mt-0.5 text-[0.6875rem] text-[var(--ink-rail-muted)]">
              TIR al {cutLabel(s)} · Fuentes: {s.sources.join("; ")}
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="xl:col-span-4">
          <div className="mb-1 flex flex-wrap gap-3 text-[0.6875rem] text-[var(--ink-secondary)]">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--data-series-2)]" />
              Comparables EM
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-0.5 w-3 bg-[var(--brand-accent)]" />
              Curva Argentina Ley NY
            </span>
          </div>
          <div className="h-[15rem] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart margin={{ top: 8, right: 12, bottom: 4, left: -3 }}>
                <CartesianGrid stroke="var(--border-hairline)" strokeDasharray="3 3" />
                <XAxis
                  type="number"
                  dataKey="x"
                  domain={["auto", "auto"]}
                  allowDuplicatedCategory={false}
                  tick={{ fill: "var(--ink-rail-muted)", fontSize: "0.6875rem" }}
                  stroke="var(--border-strong)"
                  tickFormatter={(v: number) => `${formatNumberAR(v, 1)}a`}
                />
                <YAxis
                  domain={["auto", "auto"]}
                  tick={{ fill: "var(--ink-rail-muted)", fontSize: "0.6875rem" }}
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
                        <div className="max-w-[20rem] text-[var(--ink-secondary)]">{point.source}</div>
                        <div className="font-mono tabular-nums">
                          TIR {formatPct(point.peerYield, 2)} · MD {formatNumberAR(point.x, 2)} · ARG {formatBps(point.spread)}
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
          <table className="w-full min-w-[45rem] border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                <th className="py-2 pl-3 pr-2 text-left">País</th>
                <th className="px-2 py-2 text-left">S&amp;P / Moody&apos;s / Fitch</th>
                <th className="px-2 py-2 text-left">Perspectiva</th>
                <th className="px-2 py-2 text-right">EMBI</th>
                <th className="px-2 py-2 text-right">TIR (TEA)</th>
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
                  <td className="px-2 py-2 text-right" title={r.embi ? sourceLine(r.embi) : undefined}>
                    <div className="whitespace-nowrap font-mono text-[var(--ink-primary)]">
                      {r.embi ? `${formatNumberAR(r.embi.value, 0)} pb` : "—"}
                    </div>
                    <div className="text-[0.625rem] text-[var(--ink-rail-muted)]">
                      {r.embi ? `${r.embi.source.split(" (")[0]} ${formatDateAR(r.embi.asOf)}` : "Sin fuente verificada"}
                    </div>
                  </td>
                  <td className="px-2 py-2 text-right" title={tirDetail(r)}>
                    <div className="whitespace-nowrap font-mono text-[var(--ink-primary)]">
                      {r.tir ? `${r.derivedFrom ? "≈ " : ""}${formatPct(r.tir.value, 2)}` : "—"}
                    </div>
                    <div className="text-[0.625rem] text-[var(--ink-rail-muted)]">
                      {r.tir
                        ? `${r.peer.yieldMethod === "EUROBOND" ? `${r.peer.instrument.name} · ${r.peer.yieldsSource}` : "UST 5A + EMBIG"} ${formatDateAR(r.tir.asOf)}`
                        : "Sin fuente verificada"}
                    </div>
                  </td>
                  <td className="px-2 py-2 text-right font-mono text-[var(--ink-secondary)]">
                    {r.modifiedDuration === null ? "—" : formatNumberAR(r.modifiedDuration, 2)}
                  </td>
                  <td className="px-2 py-2 whitespace-nowrap text-right font-mono font-semibold text-[var(--brand-accent)]">{formatBps(r.argSpreadBps)}</td>
                  <td className="py-2 pl-3 pr-2 text-[0.6875rem] text-[var(--ink-secondary)]">{r.peer.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
