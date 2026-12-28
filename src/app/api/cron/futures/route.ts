import { NextResponse } from "next/server";
import { addDaysISO } from "@/engine/curveEngine";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { rejectUnauthorizedCron } from "@/lib/cronAuth";
import { fetchClosings, fetchOfficialDollar, findClosingProblems, FIRST_SESSION } from "@/lib/futures/closingsFeed";
import { buildContractHistories, hasFullHistory, saveContractHistories } from "@/lib/futures/futuresHistory";
import { getKvConfig } from "@/lib/kvRest";

export const dynamic = "force-dynamic";
/** La primera vez baja siete años de cierres. */
export const maxDuration = 60;

/** Cada corrida vuelve a leer estos días: tapa las que fallaron y toma los ajustes que A3 corrija. */
const LOOKBACK_DAYS = 40;

/**
 * Guarda los cierres de los futuros de dólar. La primera vez carga la historia desde 2020, y solo si pasa los
 * controles. Después los controles avisan sin frenar: un feriado decretado a último momento no es un error de A3.
 */
export async function GET(req: Request) {
  const rejected = rejectUnauthorizedCron(req);
  if (rejected) return rejected;
  const kv = getKvConfig();
  if (!kv) return NextResponse.json({ ok: false, error: "Sin base configurada: no hay dónde guardar" }, { status: 503 });

  let isFirstLoad: boolean;
  try {
    isFirstLoad = !(await hasFullHistory(kv));
  } catch (err) {
    return fail(503, "No se pudo leer la base", err);
  }

  const today = getTodayBuenosAiresISO();
  const from = isFirstLoad ? FIRST_SESSION : addDaysISO(today, -LOOKBACK_DAYS);
  let rows, spot;
  try {
    [rows, spot] = await Promise.all([fetchClosings(from, today), fetchOfficialDollar(from, today)]);
  } catch (err) {
    return fail(502, "No se pudieron bajar los cierres", err);
  }
  if (rows.length === 0) return fail(502, "A3 no devolvió cierres");

  const histories = buildContractHistories(rows, today);
  const sessions = new Set(rows.map((r) => r.date));
  const lastSession = [...sessions].sort().at(-1)!;
  const problems = findClosingProblems({ histories, sessions, spot, fromISO: from, toISO: lastSession });
  if (problems.length > 0) console.warn("[cron/futures] Controles:", problems.join(" · "));
  if (isFirstLoad && problems.length > 0) {
    return NextResponse.json({ ok: false, error: "La historia no pasó los controles: no se guardó", problems }, { status: 502 });
  }

  try {
    const contracts = await saveContractHistories(kv, histories);
    return NextResponse.json({ ok: true, isFirstLoad, from, lastSession, sessions: sessions.size, contracts, problems });
  } catch (err) {
    return fail(503, "No se pudo guardar", err);
  }
}

function fail(status: number, error: string, cause?: unknown) {
  console.error(`[cron/futures] ${error}`, cause === undefined ? "" : String(cause));
  return NextResponse.json({ ok: false, error }, { status });
}
