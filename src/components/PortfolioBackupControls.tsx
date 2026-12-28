"use client";

import { useRef, useState } from "react";
import { FileDown, FileUp, X } from "lucide-react";
import {
  backupFileName,
  countAssets,
  createBackupPayload,
  mergeBenchmarks,
  mergeInstrumentAliases,
  mergeKnownSplits,
  mergePortfolioAssets,
  mergePortfolioPositions,
  mergePortfolioTrades,
  mergeScenarios,
  mergeTargets,
  selectSettingsToRestore,
  parseAndValidateBackup,
  sanitizeGlobalScenario,
  serializeBackup,
  isBackupTooBig,
  type TurbonosBackupV3,
} from "@/lib/portfolioBackup";
import {
  parseAlertRules,
  parseCaucionTakerMargin,
  readRawAlertRules,
  readRawCaucionTakerMargin,
  saveCaucionTakerMargin,
  saveAlertRules,
  parseExecutionCosts,
  parseOverridesByTicker,
  readRawExecutionCosts,
  readRawGlobalScenario,
  readRawOverridesByTicker,
  saveExecutionCosts,
  saveGlobalOverridesDelta,
  saveSignalThresholdOverrides,
  parseSignalThresholdOverrides,
  readRawSignalThresholds,
  saveOverridesByTicker,
} from "@/lib/storage";
import { usePortfolio } from "@/components/portfolio/PortfolioProvider";
import { downloadJson } from "@/lib/downloadJson";
import { parseBenchmarks, readRawBenchmarks, saveBenchmarks } from "@/lib/portfolio/benchmarksStorage";
import {
  parseInstrumentAliases,
  readRawInstrumentAliases,
  saveInstrumentAliases,
} from "@/lib/portfolio/instrumentAliases";
import { parseScenarios, readRawScenarios, saveScenarios } from "@/lib/portfolio/scenariosStorage";
import { parseSplits, readRawSplits, saveSplits } from "@/lib/portfolio/splitsStorage";
import { parseTargets, readRawTargets, saveTargets } from "@/lib/portfolio/targetsStorage";
import { EMPTY_ASSETS } from "@/types/portfolio";
import { formatDateAR, formatNumberAR, formatTimeAR } from "@/lib/format";

type ImportMode = "merge" | "replace";

interface PendingImport {
  fileName: string;
  data: TurbonosBackupV3;
  warnings: string[];
}

const BTN =
  "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]";

function ops(n: number): string {
  return `${formatNumberAR(n, 0)} ${n === 1 ? "operación" : "operaciones"}`;
}

/** Todo lo que se guarda de la cartera, en palabras: "3 operaciones, 2 tenencias sin fecha y 5 registros de otros activos". */
function contents(trades: number, positions: number, assets: number): string {
  const parts = [ops(trades)];
  if (positions > 0) parts.push(`${formatNumberAR(positions, 0)} ${positions === 1 ? "tenencia" : "tenencias"} de bonos sin fecha`);
  if (assets > 0) parts.push(`${formatNumberAR(assets, 0)} ${assets === 1 ? "registro" : "registros"} de acciones, CEDEARs, fondos y efectivo`);
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]}`;
}

function readStoredGlobalDelta() {
  const raw = readRawGlobalScenario();
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return sanitizeGlobalScenario(parsed, []);
  } catch {
    return undefined;
  }
}

/**
 * Exportar / importar respaldo JSON de la cartera entera, el escenario global, los
 * overrides por ticker y el perfil de costos. Nada se guarda
 * hasta que el usuario confirma.
 */
export function PortfolioBackupControls() {
  const { store, state, whole } = usePortfolio();
  const { trades, positions, assets } = whole;
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [failure, setFailure] = useState<{ title: string; items: string[] } | null>(null);
  const [mode, setMode] = useState<ImportMode>("merge");
  const [restoreSettings, setRestoreSettings] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const handleExport = async () => {
    setFailure(null);
    const rawCosts = readRawExecutionCosts();
    const payload = createBackupPayload({
      portfolioTrades: trades,
      portfolioPositions: positions,
      portfolioAssets: assets,
      portfolioBenchmarks: parseBenchmarks(readRawBenchmarks()),
      portfolioScenarios: parseScenarios(readRawScenarios()),
      portfolioAliases: parseInstrumentAliases(readRawInstrumentAliases()),
      portfolioSplits: parseSplits(readRawSplits()),
      portfolioTargets: parseTargets(readRawTargets()),
      portfolioV2: await store.exportSnapshot(),
      globalScenario: readStoredGlobalDelta(),
      tickerOverrides: parseOverridesByTicker(readRawOverridesByTicker()),
      costProfile: rawCosts ? parseExecutionCosts(rawCosts) : null,
      signalThresholds: parseSignalThresholdOverrides(readRawSignalThresholds()),
      alerts: parseAlertRules(readRawAlertRules()),
      caucionTakerMarginPct: parseCaucionTakerMargin(readRawCaucionTakerMargin()),
    });
    const text = serializeBackup(payload);
    if (isBackupTooBig(text)) {
      setNotice(null);
      setFailure({ title: "No se bajó el respaldo.", items: ["El libro es demasiado grande y después no se podría restaurar."] });
      return;
    }
    downloadJson(backupFileName(payload), text);
    await store.markBackup();
    setNotice(`Respaldo bajado con ${contents(trades.length, positions.length, countAssets(assets))}${state.portfolios.length > 1 ? `, y las otras ${state.portfolios.length - 1} carteras` : ", con toda su historia"}.`);
  };

  const handleFile = async (file: File) => {
    setNotice(null);
    setFailure(null);
    setPending(null);
    const text = await file.text();
    const res = parseAndValidateBackup(text);
    if (!res.ok) {
      setFailure({ title: "No se importó nada: el respaldo tiene errores.", items: res.errors });
      return;
    }
    setMode("merge");
    setRestoreSettings(false);
    setPending({ fileName: file.name, data: res.data, warnings: res.warnings });
  };

  const hasSettings = (d: TurbonosBackupV3) =>
    d.globalScenario !== undefined ||
    d.tickerOverrides !== undefined ||
    d.costProfile !== undefined ||
    d.signalThresholds !== undefined ||
    d.alerts !== undefined ||
    d.caucionTakerMarginPct !== undefined;

  const handleConfirm = async () => {
    if (!pending) return;
    const { data } = pending;
    let summary: string;
    let allSaved = true;
    const incomingPositions = data.portfolioPositions ?? [];
    const incomingAssets = data.portfolioAssets ?? EMPTY_ASSETS;
    if (data.portfolioV2) {
      const before = state.events.length;
      if (!(await store.restoreSnapshot(data.portfolioV2))) {
        setPending(null);
        setNotice(null);
        setFailure({
          title: "No se restauró nada.",
          items: ["El navegador no pudo guardar el respaldo (espacio insuficiente o almacenamiento bloqueado). Tu cartera quedó como estaba: podés volver a intentarlo."],
        });
        return;
      }
      const added = store.getState().events.length - before;
      if (data.portfolioBenchmarks) saveBenchmarks(mergeBenchmarks(parseBenchmarks(readRawBenchmarks()), data.portfolioBenchmarks));
      if (data.portfolioScenarios) saveScenarios(mergeScenarios(parseScenarios(readRawScenarios()), data.portfolioScenarios));
      if (data.portfolioAliases) saveInstrumentAliases(mergeInstrumentAliases(parseInstrumentAliases(readRawInstrumentAliases()), data.portfolioAliases));
      if (data.portfolioSplits) saveSplits(mergeKnownSplits(parseSplits(readRawSplits()), data.portfolioSplits));
      if (data.portfolioTargets) allSaved = saveTargets(mergeTargets(parseTargets(readRawTargets()), data.portfolioTargets)) && allSaved;
      summary = added > 0 ? `Se sumaron ${formatNumberAR(added, 0)} registros a esta cartera. Los que ya estaban no se tocaron.` : "Respaldo leído: en esta cartera ya estaba todo.";
    } else if (mode === "replace") {
      // Un respaldo de antes puede no traer estas listas: lo que haya cargado se deja como está.
      allSaved = await store.updateLegacy((current) => ({
        trades: data.portfolioTrades,
        positions: data.portfolioPositions ?? current.positions,
        assets: data.portfolioAssets ?? current.assets,
      }));
      if (data.portfolioBenchmarks) allSaved = saveBenchmarks(data.portfolioBenchmarks) && allSaved;
      if (data.portfolioScenarios) allSaved = saveScenarios(data.portfolioScenarios) && allSaved;
      if (data.portfolioAliases) allSaved = saveInstrumentAliases(data.portfolioAliases) && allSaved;
      if (data.portfolioSplits) allSaved = saveSplits(data.portfolioSplits) && allSaved;
      summary = `Cartera reemplazada: ${contents(data.portfolioTrades.length, incomingPositions.length, countAssets(incomingAssets))}.`;
    } else {
      const res = mergePortfolioTrades(trades, data.portfolioTrades);
      const nextPositions = mergePortfolioPositions(positions, incomingPositions);
      const nextAssets = mergePortfolioAssets(assets, incomingAssets);
      allSaved = await store.updateLegacy(() => ({ trades: res.merged, positions: nextPositions, assets: nextAssets }));
      if (data.portfolioBenchmarks) {
        allSaved = saveBenchmarks(mergeBenchmarks(parseBenchmarks(readRawBenchmarks()), data.portfolioBenchmarks)) && allSaved;
      }
      if (data.portfolioScenarios) {
        allSaved = saveScenarios(mergeScenarios(parseScenarios(readRawScenarios()), data.portfolioScenarios)) && allSaved;
      }
      if (data.portfolioAliases) {
        allSaved =
          saveInstrumentAliases(
            mergeInstrumentAliases(parseInstrumentAliases(readRawInstrumentAliases()), data.portfolioAliases)
          ) && allSaved;
      }
      if (data.portfolioSplits) {
        allSaved = saveSplits(mergeKnownSplits(parseSplits(readRawSplits()), data.portfolioSplits)) && allSaved;
      }
      const added = contents(
        res.addedCount,
        nextPositions.length - positions.length,
        countAssets(nextAssets) - countAssets(assets)
      );
      summary = `Se sumaron ${added}${
        res.skippedDuplicates > 0
          ? ` (${formatNumberAR(res.skippedDuplicates, 0)} ${res.skippedDuplicates === 1 ? "operación repetida salteada" : "operaciones repetidas salteadas"})`
          : ""
      }.`;
    }
    const toRestore = selectSettingsToRestore(data, restoreSettings);
    if (toRestore.globalScenario !== undefined) saveGlobalOverridesDelta(toRestore.globalScenario);
    if (toRestore.tickerOverrides !== undefined) saveOverridesByTicker(toRestore.tickerOverrides);
    if (toRestore.costProfile !== undefined) saveExecutionCosts(toRestore.costProfile);
    if (toRestore.signalThresholds !== undefined) saveSignalThresholdOverrides(toRestore.signalThresholds);
    if (toRestore.alerts !== undefined) saveAlertRules(toRestore.alerts);
    if (toRestore.caucionTakerMarginPct !== undefined) saveCaucionTakerMargin(toRestore.caucionTakerMarginPct);
    if (Object.keys(toRestore).length > 0) {
      summary += toRestore.signalThresholds !== undefined
        ? " Escenario, ajustes y umbrales del semáforo restaurados."
        : " Escenario y ajustes restaurados.";
      if (toRestore.alerts !== undefined) {
        summary += ` Alertas restauradas (${formatNumberAR(toRestore.alerts.length, 0)}).`;
      }
    } else if (hasSettings(data)) {
      summary += " Escenario, ajustes y umbrales actuales sin cambios.";
    }
    setPending(null);
    if (!allSaved) {
      setFailure({
        title: "El respaldo no se restauró completo.",
        items: ["No se pudieron guardar todos los datos en el navegador (espacio insuficiente o almacenamiento bloqueado). Volvé a intentarlo: lo que ya entró no se duplica."],
      });
      setNotice(null);
      return;
    }
    setNotice(summary);
  };

  const d = pending?.data;
  const overridesCount = d?.tickerOverrides ? Object.keys(d.tickerOverrides).length : 0;

  return (
    <>
      <button type="button" onClick={() => void handleExport()} className={BTN}>
        <FileDown className="h-3.5 w-3.5" />
        Bajar respaldo
      </button>
      <button type="button" onClick={() => fileRef.current?.click()} className={BTN}>
        <FileUp className="h-3.5 w-3.5" />
        Restaurar respaldo
      </button>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        aria-label="Archivo de respaldo de TURBONOS"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void handleFile(file);
        }}
      />

      {(notice || failure) && (
        <div
          role={failure ? "alert" : "status"}
          className={`basis-full rounded-lg border px-3 py-2 text-[0.6875rem] ${
            failure
              ? "border-[var(--signal-neg)] bg-[var(--signal-neg-soft)] text-[var(--ink-primary)]"
              : "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]"
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              {failure ? (
                <>
                  <strong className="text-[var(--signal-neg)]">
                    {failure.title}
                  </strong>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {failure.items.map((err) => (
                      <li key={err}>{err}</li>
                    ))}
                  </ul>
                </>
              ) : (
                notice
              )}
            </div>
            <button
              type="button"
              aria-label="Cerrar aviso"
              onClick={() => {
                setFailure(null);
                setNotice(null);
              }}
              className="cursor-pointer text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {pending && d && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="backup-confirm-title"
        >
          <div className="w-full max-w-md rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-4 shadow-[var(--shadow-popover)]">
            <h3
              id="backup-confirm-title"
              className="font-display text-sm font-semibold text-[var(--ink-primary)]"
            >
              Confirmar importación
            </h3>
            <p className="mt-0.5 truncate text-[0.6875rem] text-[var(--ink-muted)]">{pending.fileName}</p>

            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
              <dt className="text-[var(--ink-secondary)]">Fecha del respaldo</dt>
              <dd className="font-mono tabular-nums text-[var(--ink-primary)]">
                {formatDateAR(d.exportedAt.slice(0, 10))} {formatTimeAR(d.exportedAt)}
              </dd>
              {/* Con el libro completo, estas listas son un resumen: la cuenta va abajo, en registros. */}
              {!d.portfolioV2 && (
                <>
                  <dt className="text-[var(--ink-secondary)]">Operaciones</dt>
                  <dd className="font-mono tabular-nums text-[var(--ink-primary)]">
                    {formatNumberAR(d.portfolioTrades.length, 0)}
                  </dd>
                  <dt className="text-[var(--ink-secondary)]">Bonos sin fecha de compra</dt>
                  <dd className="font-mono tabular-nums text-[var(--ink-primary)]">
                    {formatNumberAR(d.portfolioPositions?.length ?? 0, 0)}
                  </dd>
                  <dt className="text-[var(--ink-secondary)]">Acciones, CEDEARs, fondos y efectivo</dt>
                  <dd className="font-mono tabular-nums text-[var(--ink-primary)]">
                    {formatNumberAR(countAssets(d.portfolioAssets ?? EMPTY_ASSETS), 0)}
                  </dd>
                </>
              )}
              {d.portfolioBenchmarks !== undefined && (
                <>
                  <dt className="text-[var(--ink-secondary)]">Benchmarks propios</dt>
                  <dd className="font-mono tabular-nums text-[var(--ink-primary)]">
                    {formatNumberAR(d.portfolioBenchmarks.custom.length, 0)}
                  </dd>
                </>
              )}
              {d.portfolioScenarios !== undefined && (
                <>
                  <dt className="text-[var(--ink-secondary)]">Escenarios propios</dt>
                  <dd className="font-mono tabular-nums text-[var(--ink-primary)]">
                    {formatNumberAR(d.portfolioScenarios.length, 0)}
                  </dd>
                </>
              )}
              {d.portfolioAliases !== undefined && (
                <>
                  <dt className="text-[var(--ink-secondary)]">Alias recordados</dt>
                  <dd className="font-mono tabular-nums text-[var(--ink-primary)]">
                    {formatNumberAR(Object.keys(d.portfolioAliases).length, 0)}
                  </dd>
                </>
              )}
              {d.portfolioSplits !== undefined && (
                <>
                  <dt className="text-[var(--ink-secondary)]">Splits recordados</dt>
                  <dd className="font-mono tabular-nums text-[var(--ink-primary)]">
                    {formatNumberAR(d.portfolioSplits.adjustments.length, 0)}
                  </dd>
                </>
              )}
              {d.portfolioTargets !== undefined && (
                <>
                  <dt className="text-[var(--ink-secondary)]">Carteras con objetivos</dt>
                  <dd className="font-mono tabular-nums text-[var(--ink-primary)]">
                    {formatNumberAR(Object.keys(d.portfolioTargets).length, 0)}
                  </dd>
                </>
              )}
              <dt className="text-[var(--ink-secondary)]">Escenario global</dt>
              <dd className="text-[var(--ink-primary)]">{d.globalScenario ? "Sí" : "No"}</dd>
              <dt className="text-[var(--ink-secondary)]">Overrides por ticker</dt>
              <dd className="text-[var(--ink-primary)]">
                {overridesCount > 0 ? formatNumberAR(overridesCount, 0) : "No"}
              </dd>
              <dt className="text-[var(--ink-secondary)]">Perfil de costos</dt>
              <dd className="text-[var(--ink-primary)]">{d.costProfile ? "Sí" : "No"}</dd>
              <dt className="text-[var(--ink-secondary)]">Margen tomador de caución</dt>
              <dd className="text-[var(--ink-primary)]">
                {d.caucionTakerMarginPct !== undefined ? `${formatNumberAR(d.caucionTakerMarginPct, 2)} pp` : "No"}
              </dd>
              <dt className="text-[var(--ink-secondary)]">Umbrales del semáforo</dt>
              <dd className="text-[var(--ink-primary)]">
                {d.signalThresholds && Object.keys(d.signalThresholds).length > 0 ? "Personalizados" : "Por defecto"}
              </dd>
              <dt className="text-[var(--ink-secondary)]">Alertas</dt>
              <dd className="text-[var(--ink-primary)]">
                {d.alerts && d.alerts.length > 0 ? formatNumberAR(d.alerts.length, 0) : "No"}
              </dd>
            </dl>

            {pending.warnings.length > 0 && (
              <div className="mt-3 rounded-lg border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-2.5 py-2 text-[0.6875rem] text-[var(--ink-primary)]">
                <strong className="text-[var(--signal-warn)]">Advertencias</strong>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {pending.warnings.slice(0, 8).map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                  {pending.warnings.length > 8 && (
                    <li>…y {formatNumberAR(pending.warnings.length - 8, 0)} más.</li>
                  )}
                </ul>
              </div>
            )}

            <fieldset className="mt-3 space-y-1.5 text-xs text-[var(--ink-primary)]">
              <legend className="mb-1 text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                Modo
              </legend>
              {d.portfolioV2 && (
                <p>
                  Trae el libro completo, con {formatNumberAR(d.portfolioV2.portfolios.length, 0)}{" "}
                  {d.portfolioV2.portfolios.length === 1 ? "cartera" : "carteras"} y {formatNumberAR(d.portfolioV2.events.length, 0)} registros. Se suma lo que falte;
                  lo que ya está no se toca.
                </p>
              )}
              {!d.portfolioV2 && (
                <>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="backup-mode"
                  checked={mode === "merge"}
                  onChange={() => setMode("merge")}
                  className="accent-[var(--brand-accent)]"
                />
                Fusionar con la cartera actual
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="backup-mode"
                  checked={mode === "replace"}
                  onChange={() => setMode("replace")}
                  className="accent-[var(--brand-accent)]"
                />
                Reemplazar cartera actual
              </label>
                </>
              )}
              {hasSettings(d) && (
                <label className="flex cursor-pointer items-center gap-2 pt-1">
                  <input
                    type="checkbox"
                    checked={restoreSettings}
                    onChange={(e) => setRestoreSettings(e.target.checked)}
                    className="accent-[var(--brand-accent)]"
                  />
                  Restaurar también escenario, overrides, costos, margen de caución, umbrales del semáforo y alertas
                </label>
              )}
              {hasSettings(d) && restoreSettings && d.signalThresholds !== undefined && (
                <p className="pl-5 text-[0.6875rem] text-[var(--signal-warn)]">
                  Tus umbrales del semáforo se reemplazan por los del respaldo.
                </p>
              )}
            </fieldset>

            {mode === "replace" && !d.portfolioV2 && (
              <p className="mt-2 text-[0.6875rem] text-[var(--signal-warn)]">
                Se anula lo que tenés cargado hoy, que sigue a la vista en el libro:{" "}
                {contents(
                  trades.length,
                  d.portfolioPositions ? positions.length : 0,
                  d.portfolioAssets ? countAssets(assets) : 0
                )}
                .
              </p>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setPending(null)} className={BTN}>
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleConfirm()}
                className="accent-solid inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold"
              >
                Importar
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
