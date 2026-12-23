"use client";

import { useEffect, useMemo } from "react";
import { ActivityCard } from "@/components/macro/ActivityCard";
import { AgendaCard } from "@/components/macro/AgendaCard";
import { BandCard, FuturesVsBandCard, type FuturesOrigin } from "@/components/macro/BandCard";
import { BankDollarsCard } from "@/components/macro/BankDollarsCard";
import { CountryRiskCard } from "@/components/macro/CountryRiskCard";
import { DivisionsCard, InflationCard } from "@/components/macro/InflationCard";
import { MacroSkeleton } from "@/components/macro/MacroSkeleton";
import { OverviewPanel } from "@/components/macro/OverviewPanel";
import { MacroSection, SourceIssue } from "@/components/macro/parts";
import { PesosCard, PesosFactsCard } from "@/components/macro/PesosCard";
import { PurchasesCard } from "@/components/macro/PurchasesCard";
import { ReservesBridgeCard } from "@/components/macro/ReservesBridgeCard";
import { seriesRowId } from "@/components/macro/sections";
import { SeriesCard } from "@/components/macro/SeriesCard";
import { SurprisesCard } from "@/components/macro/SurprisesCard";
import { TradeCard, TradeMonthCard } from "@/components/macro/TradeCard";
import { buildAgenda } from "@/engine/macro/agenda";
import { buildInflationPath, compareFuturesWithBand, createBandProjector, type BandInflation } from "@/engine/macro/bandProjection";
import { boardPoints, describeSourceIssue, listSeriesStatus } from "@/engine/macro/boardStatus";
import { currentSession } from "@/engine/macro/freshness";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import { buildOverview, OVERVIEW_SERIES, type CaucionQuote } from "@/engine/macro/overview";
import { formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMonthName } from "@/lib/macro/formatMacro";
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
  /** Tasas de caución. null mientras cargan. */
  caucion: CaucionRates | null;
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

/** La caución más corta con cotización, con su fecha y su fuente. */
function readCaucion(rates: CaucionRates | null): CaucionQuote | null {
  if (!rates?.shortest) return null;
  const { days, tna, date } = rates.shortest;
  const source = rates.source === "iol" ? "IOL" : "ArgentinaDatos";
  return { days, tna, when: date ? `${formatDayMonth(date)}, ${source}` : source };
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
  caucion,
  liveCountryRiskBps,
  focus,
}: MacroViewProps & { board: MacroBoardResponse; error: string | null; isLoading: boolean; onRefresh: () => void }) {
  const series = useMemo(() => boardPoints(board), [board]);
  const statuses = useMemo(() => listSeriesStatus(board, todayISO), [board, todayISO]);
  // La estimación en vivo vale hasta que se publica el riesgo país de esa misma rueda.
  const session = currentSession(todayISO);
  const liveRiskBps = session > (series["riesgo-pais"].at(-1)?.[0] ?? "") ? liveCountryRiskBps : null;
  const shortTerm = useMemo(() => readCaucion(caucion), [caucion]);
  const tiles = useMemo(
    () =>
      buildOverview({
        series,
        todayISO,
        calendar: board.calendar.events,
        caucion: shortTerm,
        liveCountryRiskBps: liveRiskBps,
      }),
    [series, todayISO, board.calendar, shortTerm, liveRiskBps]
  );
  // Este mes y el que viene: más adelante casi no hay pronósticos y la lista se hace larga.
  const agendaUntil = endOfMonthISO(shiftMonth(todayISO.slice(0, 7), 1));
  const agenda = useMemo(
    () => buildAgenda({ events: board.calendar.events, series, marketInflation, fromISO: todayISO, untilISO: agendaUntil }),
    [board.calendar, series, marketInflation, todayISO, agendaUntil]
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
  const full = "@4xl:col-span-12";

  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-x-3.5 gap-y-8 @4xl:grid-cols-12">
        <OverviewPanel
          tiles={tiles}
          statuses={statuses}
          updatedAt={board.updatedAt}
          isLoading={isLoading}
          error={error}
          issue={describeSourceIssue(board, OVERVIEW_SERIES)}
          onRefresh={onRefresh}
          onGoTo={scrollToSection}
        />

        <MacroSection id="macro-proximos" title="Próximos datos y sorpresas">
          <AgendaCard items={agenda} calendar={board.calendar} todayISO={todayISO} untilISO={agendaUntil} className={wide} />
          <SurprisesCard
            series={series}
            issue={describeSourceIssue(board, ["inflacion-mensual", "ipc-nucleo", "exportaciones", "importaciones", "rem-inflacion"])}
            className={narrow}
          />
        </MacroSection>

        <MacroSection id="macro-tema-dolar" title="Dólar y bandas">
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
        </MacroSection>

        <MacroSection id="macro-tema-reservas" title="Reservas">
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
        </MacroSection>

        <MacroSection id="macro-tema-liquidez" title="Liquidez">
          <PesosCard
            series={series}
            caucion={shortTerm}
            issue={describeSourceIssue(board, ["repo-saldo", "baibar", "tamar", "base-monetaria"])}
            className={wide}
          />
          <div className={`flex min-w-0 flex-col gap-3.5 ${narrow}`}>
            <PesosFactsCard series={series} issue={describeSourceIssue(board, ["base-monetaria", "tesoro-pesos", "repo-terceros"])} />
            <BankDollarsCard
              series={series}
              issue={describeSourceIssue(board, ["depositos-dolares", "prestamos-dolares", "encajes-dolares", "tesoro-dolares", "dolar-oficial"])}
              className="flex-1"
            />
          </div>
        </MacroSection>

        <MacroSection id="macro-tema-inflacion" title="Inflación">
          <InflationCard
            series={series}
            issue={describeSourceIssue(board, ["inflacion-mensual", "ipc-nucleo", "ipc-regulados", "ipc-estacionales", "rem-inflacion"])}
            className={wide}
          />
          <DivisionsCard series={series} issue={describeSourceIssue(board, ["ipc-alimentos", "ipc-bienes", "ipc-servicios"])} className={narrow} />
        </MacroSection>

        <MacroSection id="macro-tema-comercio" title="Balanza comercial">
          <TradeCard series={series} issue={describeSourceIssue(board, ["exportaciones", "importaciones", "saldo-comercial"])} className={wide} />
          <TradeMonthCard
            series={series}
            issue={describeSourceIssue(board, ["exportaciones", "importaciones", "saldo-comercial", "rem-exportaciones"])}
            className={narrow}
          />
        </MacroSection>

        <MacroSection id="macro-tema-actividad" title="Actividad" className={half}>
          <ActivityCard series={series} issue={describeSourceIssue(board, ["emae-indice", "emae-mensual", "emae-interanual"])} className={full} />
        </MacroSection>
        <MacroSection id="macro-tema-riesgo" title="Riesgo país" className={half}>
          <CountryRiskCard
            points={series["riesgo-pais"]}
            liveBps={liveRiskBps}
            liveDate={session}
            issue={describeSourceIssue(board, ["riesgo-pais"])}
            className={full}
          />
        </MacroSection>

        <MacroSection id="macro-tema-series" title="Series y fuentes">
          <div className={`min-w-0 ${full}`}>
            {/* La clave cambia con cada búsqueda: la serie elegida se abre aunque la hayan cerrado a mano. */}
            <SeriesCard key={focusNonce} board={board} statuses={statuses} initialOpenId={openSeriesId} />
          </div>
        </MacroSection>
      </div>
    </div>
  );
}
