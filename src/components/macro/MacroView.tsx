"use client";

import { useEffect, useMemo } from "react";
import { BandCard, FuturesVsBandCard, type FuturesOrigin } from "@/components/macro/BandCard";
import { BankDollarsCard } from "@/components/macro/BankDollarsCard";
import { CountryRiskCard } from "@/components/macro/CountryRiskCard";
import { DayReadingCard } from "@/components/macro/DayReadingCard";
import { MacroSkeleton } from "@/components/macro/MacroSkeleton";
import { SourceIssue } from "@/components/macro/parts";
import { PesosCard } from "@/components/macro/PesosCard";
import { PurchasesCard } from "@/components/macro/PurchasesCard";
import { ReservesBridgeCard } from "@/components/macro/ReservesBridgeCard";
import { seriesRowId } from "@/components/macro/sections";
import { SeriesCard } from "@/components/macro/SeriesCard";
import { buildInflationPath, compareFuturesWithBand, createBandProjector, type BandInflation } from "@/engine/macro/bandProjection";
import { boardPoints, describeSourceIssue, listSeriesStatus } from "@/engine/macro/boardStatus";
import { buildDayReading, READING_SERIES } from "@/engine/macro/dayReading";
import { currentSession } from "@/engine/macro/freshness";
import { formatNumberAR } from "@/lib/format";
import { formatMonthName } from "@/lib/macro/formatMacro";
import { useMacroBoard } from "@/lib/macro/useMacroBoard";
import type { MacroBoardResponse } from "@/types/macro";
import type { CaucionRates, RofexFutureQuote } from "@/types/turbonos";

type InflationPath = ReadonlyArray<{ month: string; inflationMonthlyPct: number }>;

/** Adónde llevar la vista al abrirla desde el buscador. */
export interface MacroFocus {
  target: string;
  /** Cambia con cada búsqueda: elegir dos veces lo mismo vuelve a llevar ahí. */
  nonce: number;
}

export interface MacroViewProps {
  todayISO: string;
  futures: readonly RofexFutureQuote[];
  futuresDate: string;
  futuresOrigin: FuturesOrigin;
  /** Inflación por mes que descuentan los bonos. null si todavía no hay precios en vivo. */
  marketInflation: InflationPath | null;
  remInflation: InflationPath;
  /** Caución a 1 día de mercado, TNA %. null si no hay. */
  overnightTna: number | null;
  overnightSource: CaucionRates["source"] | null;
  /** Riesgo país estimado con los Globales en vivo. */
  liveCountryRiskBps: number | null;
  focus: MacroFocus | null;
}

function scrollToSection(id: string) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById(id)?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
}

export function MacroView(props: MacroViewProps) {
  const { board, error, isLoading, refresh } = useMacroBoard();
  if (!board) {
    return error ? (
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-6">
        <h2 className="text-lg font-medium text-[var(--ink-primary)]">No hay datos macro para mostrar</h2>
        <SourceIssue text={error} />
        <button
          type="button"
          onClick={refresh}
          disabled={isLoading}
          className="accent-solid mt-4 min-h-9 cursor-pointer rounded-lg px-4 text-sm font-semibold disabled:opacity-60"
        >
          {isLoading ? "Probando…" : "Probar de nuevo"}
        </button>
      </div>
    ) : (
      <MacroSkeleton />
    );
  }
  return <MacroBoard {...props} board={board} error={error} isLoading={isLoading} onRefresh={refresh} />;
}

/** "la inflación que descuentan los bonos: 1,6% en diciembre y 2,1% en enero" */
function describeAssumptions(assumptions: readonly BandInflation[]): string | null {
  const expected = assumptions.filter((a) => a.source !== "IPC");
  if (expected.length === 0) return null;
  const fromMarket = expected.every((a) => a.source === "mercado");
  const average = expected.reduce((sum, a) => sum + a.pct, 0) / expected.length;
  const who = fromMarket ? "la inflación que descuentan los bonos" : expected.some((a) => a.source === "mercado") ? "la inflación de los bonos y, donde falta, la del REM" : "la inflación que espera el REM";
  const range =
    expected.length === 1
      ? `en ${formatMonthName(expected[0].month)}`
      : `por mes en promedio, de ${formatMonthName(expected[0].month)} a ${formatMonthName(expected[expected.length - 1].month)}`;
  return `${who}: ${formatNumberAR(average, 1)}% ${range}`;
}

function MacroBoard({
  board,
  error,
  isLoading,
  onRefresh,
  todayISO,
  futures,
  futuresDate,
  futuresOrigin,
  marketInflation,
  remInflation,
  overnightTna,
  overnightSource,
  liveCountryRiskBps,
  focus,
}: MacroViewProps & { board: MacroBoardResponse; error: string | null; isLoading: boolean; onRefresh: () => void }) {
  const series = useMemo(() => boardPoints(board), [board]);
  const statuses = useMemo(() => listSeriesStatus(board, todayISO), [board, todayISO]);
  // La estimación en vivo vale hasta que se publica el riesgo país de esa misma rueda.
  const session = currentSession(todayISO);
  const liveRiskBps = session > (series["riesgo-pais"].at(-1)?.[0] ?? "") ? liveCountryRiskBps : null;
  const reading = useMemo(
    () => buildDayReading({ series, todayISO, overnightTna, liveCountryRiskBps: liveRiskBps }),
    [series, todayISO, overnightTna, liveRiskBps]
  );

  const { band, futureRows, assumptionText, alternative } = useMemo(() => {
    const bandInput = { floor: series["banda-piso"], ceiling: series["banda-techo"] };
    const published = series["inflacion-mensual"];
    const band = createBandProjector({
      ...bandInput,
      inflationFor: buildInflationPath({ published, market: marketInflation, rem: remInflation }),
    });
    const lastClose = series["dolar-oficial"].at(-1)?.[0] ?? todayISO;
    const upcoming = futures.filter((f) => f.maturityDate > lastClose);
    if (!band) return { band, futureRows: [], assumptionText: null, alternative: null };

    const futureRows = compareFuturesWithBand(upcoming, band);
    const last = futureRows.at(-1);
    const assumptions = last ? band.assumptions(last.maturityDate) : [];
    // La misma cuenta con el REM, para ver cuánto pesa el supuesto.
    const remBand = createBandProjector({ ...bandInput, inflationFor: buildInflationPath({ published, market: null, rem: remInflation }) });
    const withRem = last && assumptions.some((a) => a.source === "mercado") ? remBand?.at(last.maturityDate) : null;
    return {
      band,
      futureRows,
      assumptionText: describeAssumptions(assumptions),
      alternative: last && withRem ? { ceiling: withRem.ceiling, roomPct: (withRem.ceiling / last.price - 1) * 100 } : null,
    };
  }, [series, futures, marketInflation, remInflation, todayISO]);

  const focusTarget = focus?.target ?? null;
  const focusNonce = focus?.nonce ?? 0;
  useEffect(() => {
    if (focusTarget) scrollToSection(focusTarget);
  }, [focusTarget, focusNonce]);

  const openSeriesId = statuses.find((s) => seriesRowId(s.def.id) === focusTarget)?.def.id ?? null;
  const half = "@4xl:col-span-6";
  const wide = "@4xl:col-span-7";
  const narrow = "@4xl:col-span-5";

  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-3.5 @4xl:grid-cols-12">
        <div className="min-w-0 @4xl:col-span-12">
          <DayReadingCard
            reading={reading}
            statuses={statuses}
            updatedAt={board.updatedAt}
            isLoading={isLoading}
            error={error}
            issue={describeSourceIssue(board, READING_SERIES)}
            onRefresh={onRefresh}
            onGoTo={scrollToSection}
          />
        </div>
        <ReservesBridgeCard
          series={series}
          issue={describeSourceIssue(board, [
            "reservas",
            "compras-bcra",
            "reservas-organismos",
            "reservas-sector-publico",
            "reservas-encajes",
            "reservas-otras",
          ])}
          className={wide}
        />
        <PurchasesCard points={series["compras-bcra"]} issue={describeSourceIssue(board, ["compras-bcra"])} className={narrow} />
        <BandCard
          series={series}
          band={band}
          futures={futures}
          todayISO={todayISO}
          issue={describeSourceIssue(board, ["dolar-oficial", "banda-techo", "banda-piso", "inflacion-mensual"])}
          className={wide}
        />
        <FuturesVsBandCard
          rows={futureRows}
          lastPublished={band?.lastPublished ?? null}
          futuresDate={futuresDate}
          futuresOrigin={futuresOrigin}
          assumptionText={assumptionText}
          alternative={alternative}
          issue={describeSourceIssue(board, ["banda-techo", "banda-piso", "inflacion-mensual"])}
          className={narrow}
        />
        <PesosCard
          series={series}
          overnightTna={overnightTna}
          overnightSource={overnightSource}
          issue={describeSourceIssue(board, ["repo-saldo", "baibar", "tamar", "repo-terceros", "base-monetaria", "tesoro-pesos"])}
          className={half}
        />
        <div className={`grid min-w-0 content-start gap-3.5 ${half}`}>
          <CountryRiskCard
            points={series["riesgo-pais"]}
            liveBps={liveRiskBps}
            liveDate={session}
            issue={describeSourceIssue(board, ["riesgo-pais"])}
          />
          <BankDollarsCard
            series={series}
            issue={describeSourceIssue(board, ["depositos-dolares", "prestamos-dolares", "encajes-dolares", "tesoro-dolares", "dolar-oficial"])}
          />
        </div>
        <div className="min-w-0 @4xl:col-span-12">
          {/* La clave cambia con cada búsqueda: la serie elegida se abre aunque la hayan cerrado a mano. */}
          <SeriesCard key={focusNonce} board={board} statuses={statuses} initialOpenId={openSeriesId} />
        </div>
      </div>
    </div>
  );
}
