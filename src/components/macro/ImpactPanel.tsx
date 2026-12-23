"use client";

import { FACTOR_LABEL, ImpactCell, scaleOf } from "@/components/macro/ImpactTable";
import { OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import { IMPACT_FACTORS, type FamilyImpact, type ImpactFactor, type ShockInputs } from "@/engine/macro/bondImpact";
import { formatMonthName, NBSP, signedText } from "@/lib/macro/formatMacro";

/** "+0,2 pp" */
const sizeOf = (inputs: ShockInputs): Record<ImpactFactor, string> => ({
  ipc: signedText(inputs.ipcPp, 1, `${NBSP}pp`),
  dolar: signedText(inputs.fxPct, 1, "%"),
  tasa: signedText(inputs.arsRateBps, 0, `${NBSP}pb`),
  riesgo: signedText(inputs.countryRiskBps, 0, `${NBSP}pb`),
});

/** En la pantalla general: cada familia con el movimiento de un mes común. Acostada en la computadora y parada en el celular. */
export function ImpactPanel({
  families,
  inputs,
  nextIpcMonth,
  dense = false,
  onOpen,
  className,
}: {
  families: readonly FamilyImpact[];
  inputs: ShockInputs;
  nextIpcMonth: string;
  /** En la pantalla de mesa: renglones más bajos y la nota corta. */
  dense?: boolean;
  onOpen: () => void;
  className?: string;
}) {
  const scale = scaleOf(families);
  const sizes = sizeOf(inputs);
  const nameOf = (factor: ImpactFactor) => (factor === "ipc" ? `IPC de ${formatMonthName(nextIpcMonth)}` : FACTOR_LABEL[factor].long);
  return (
    <OverviewCard id="macro-panel-bonos" title="Qué bonos mueve cada dato" note="% en pesos" onOpen={onOpen} className={className}>
      {families.length === 0 ? (
        <p className="py-6 text-center text-[0.8125rem] text-[var(--ink-secondary)]">Faltan los precios de los bonos para hacer la cuenta.</p>
      ) : (
        <>
          <table className="hidden w-full table-fixed border-collapse @4xl:table">
            <caption className="sr-only">Cambio de precio de cada familia por cada movimiento</caption>
            <colgroup>
              <col className="w-[19%]" />
            </colgroup>
            <thead>
              <tr className="border-b border-[var(--border-strong)]">
                <th scope="col" className={`${OVERVIEW_TH} text-left`}>
                  Si sube…
                </th>
                {families.map((f) => (
                  <th key={f.id} scope="col" className={`${OVERVIEW_TH} px-1 text-center align-bottom leading-tight`}>
                    {f.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {IMPACT_FACTORS.map((factor) => (
                <tr key={factor}>
                  <th scope="row" className="py-0.5 text-left text-sm font-normal text-[var(--ink-primary)]">
                    {nameOf(factor)} <span className="whitespace-nowrap text-xs text-[var(--ink-secondary)]">{sizes[factor]}</span>
                  </th>
                  {families.map((f) => (
                    <ImpactCell key={f.id} value={f.byFactor[factor]} scale={scale} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <table className="w-full table-fixed border-collapse @4xl:hidden">
            <caption className="sr-only">Cambio de precio de cada familia por cada movimiento</caption>
            <colgroup>
              <col className="w-[34%]" />
            </colgroup>
            <thead>
              <tr className="border-b border-[var(--border-strong)]">
                <th scope="col" className={`${OVERVIEW_TH} text-left align-bottom`}>
                  Si sube…
                </th>
                {IMPACT_FACTORS.map((factor) => (
                  <th key={factor} scope="col" className={`${OVERVIEW_TH} text-center`}>
                    <span className="block text-[var(--ink-primary)]">{FACTOR_LABEL[factor].short}</span>
                    <span className="block whitespace-nowrap font-normal">{sizes[factor]}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {families.map((f) => (
                <tr key={f.id}>
                  <th scope="row" className="py-0.5 pr-1 text-left text-[0.8125rem] font-normal leading-tight text-[var(--ink-primary)]">
                    {f.label}
                  </th>
                  {IMPACT_FACTORS.map((factor) => (
                    <ImpactCell key={factor} value={f.byFactor[factor]} scale={scale} dense={dense} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className={`mt-auto text-xs leading-snug text-[var(--ink-secondary)] ${dense ? "pt-1.5" : "pt-3"}`}>
            {dense
              ? "Cada movimiento, del tamaño de un mes común."
              : "Cada movimiento por separado, del tamaño de un mes común: la mediana de 20 ruedas en el último año y, en el IPC, lo que se equivoca el REM. Es una cuenta con los precios de los bonos y el promedio de cada familia, no un pronóstico."}
          </p>
        </>
      )}
    </OverviewCard>
  );
}
