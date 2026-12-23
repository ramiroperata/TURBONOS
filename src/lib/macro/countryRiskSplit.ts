import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { shiftMonth } from "@/engine/macro/months";
import { splitCountryRisk, type RiskSplit } from "@/engine/macro/riskSplit";
import { fetchIndexPoints } from "@/lib/macro/sources/argentinaDatos";
import { fetchEmergingSpread } from "@/lib/macro/sources/fred";
import { SourceBreaker, SourceError } from "@/lib/macro/sources/sourceFetch";

export interface RiskSplitResponse {
  /** null si no hay con qué hacer la cuenta. */
  split: RiskSplit | null;
  /** Por qué falta, o por qué es de una consulta anterior. */
  error: string | null;
}

/** Un año de semanas y dos meses de margen. Desde el primer día del mes, para que la dirección no cambie a diario. */
const HISTORY_MONTHS = 14;

const embiBreaker = new SourceBreaker();
const spreadBreaker = new SourceBreaker();
let lastGood: RiskSplit | null = null;

export async function loadRiskSplit(): Promise<RiskSplitResponse> {
  const desde = `${shiftMonth(getTodayBuenosAiresISO().slice(0, 7), -HISTORY_MONTHS)}-01`;
  try {
    const [embi, spread] = await Promise.all([fetchIndexPoints("riesgo-pais", embiBreaker, desde), fetchEmergingSpread(spreadBreaker, desde)]);
    const split = splitCountryRisk(embi, spread);
    if (!split) return { split: lastGood, error: "Faltan semanas de datos para separar el riesgo país." };
    lastGood = split;
    return { split, error: null };
  } catch (err) {
    if (!(err instanceof SourceError)) throw err;
    return { split: lastGood, error: `${err.message}.` };
  }
}
