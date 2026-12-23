import { describe, expect, it } from "vitest";
import { formatShock, parseShock } from "@/components/macro/shockLocation";
import type { FamilyImpact, ShockInputs } from "@/engine/macro/bondImpact";
import { buildImpactCsv } from "@/lib/macro/macroCsv";

const INPUTS: ShockInputs = { ipcPp: -0.3, ipcMonths: 3, fxPct: 1.5, arsRateBps: 125, countryRiskBps: -50 };

describe("movimientos en el enlace", () => {
  it("van y vuelven iguales", () => {
    expect(formatShock(INPUTS)).toBe("-0.3,3,1.5,125,-50");
    expect(parseShock(formatShock(INPUTS))).toEqual(INPUTS);
  });

  it("un enlace mal copiado o fuera de rango no cambia la pantalla", () => {
    for (const text of [null, "", "0.2,1,1.5,125", "0.2,1,1.5,125,75,9", "a,1,1,1,1", "0.2,,1,1,1", "0.2,1.5,1,1,1", "0.2,0,1,1,1", "0.2,1,900,1,1", "NaN,1,1,1,1"]) {
      expect(parseShock(text), String(text)).toBeNull();
    }
  });
});

describe("CSV del efecto", () => {
  it("dice el tamaño de cada movimiento en el encabezado y trae un renglón por bono", () => {
    const row = {
      ticker: "TZXM7",
      maturityDate: "2027-03-31",
      putDate: null,
      modifiedDuration: 0.25,
      lastIpcMonth: "2027-01",
      byFactor: { ipc: -0.588, dolar: 0, tasa: -0.26, riesgo: 0 },
      total: -0.8465,
    };
    const families = [{ id: "cer", label: "CER", rows: [row], byFactor: row.byFactor, total: row.total }] as FamilyImpact[];
    const [header, line, ...rest] = buildImpactCsv({ families, inputs: INPUTS, nextIpcMonth: "2026-12", currency: "ARS" }).split("\r\n");
    expect(header).toBe(
      "\uFEFFfamilia,ticker,vencimiento,put,duration_modificada,ultimo_ipc,ipc_-0.3_pp_desde_2026-12_por_3_mes,dolar_oficial_1.5_pct,tasa_en_pesos_125_pb,riesgo_pais_-50_pb,todo_junto_en_ars"
    );
    expect(line).toBe("CER,TZXM7,2027-03-31,,0.250,2027-01,-0.5880,0.0000,-0.2600,0.0000,-0.8465");
    expect(rest).toEqual([]);
  });
});
