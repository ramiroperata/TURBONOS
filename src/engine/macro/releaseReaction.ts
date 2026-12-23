import type { Surprise } from "@/engine/macro/surprise";
import type { ReleaseEvent } from "@/types/macro";

/**
 * Qué hicieron los bonos cuando salió cada dato, con los cierres públicos. Va aparte de la cuenta
 * teórica (`bondImpact.ts`): esto es lo que pasó, con pocos datos y mucho ruido.
 */
export interface ClosePoint {
  date: string;
  close: number;
}

/**
 * El INDEC publica a las 16 y la rueda cierra a las 17. "siguiente" mide del cierre de ese día al del
 * día siguiente: es donde queda casi toda la reacción, pero pierde la primera hora. "dos" arranca en
 * el cierre anterior: no pierde nada, y suma lo que pasó ese día antes del dato.
 */
export type ReactionWindow = "siguiente" | "dos";

export interface ReleaseMove {
  /** Mes del dato (yyyy-MM). */
  period: string;
  /** Día en que se publicó. */
  date: string;
  /** Cambio de precio, en %. */
  move: number;
}

/** Dos ruedas y un feriado largo. Con más días en el medio faltan cierres y el cambio mide otra cosa. */
const MAX_WINDOW_DAYS = 10;
/** Cuántos días antes del cupón se descarta: el precio se corta una o dos ruedas antes del pago. */
const COUPON_MARGIN_DAYS = 3;

const dayNumber = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 864e5;

/** Si entre los dos cierres se cortó un cupón: el precio cae por el pago, no por el dato. */
function crossesCoupon(fromISO: string, toISO: string, couponDays: ReadonlySet<string>): boolean {
  if (couponDays.size === 0) return false;
  for (let day = dayNumber(fromISO); day <= dayNumber(toISO) + COUPON_MARGIN_DAYS; day++) {
    if (couponDays.has(new Date(day * 864e5).toISOString().slice(5, 10))) return true;
  }
  return false;
}

export interface ReactionInput {
  /** Cierres por fecha, del más viejo al más nuevo. */
  closes: readonly ClosePoint[];
  /** Días del año (MM-dd) en los que el bono paga. */
  couponDays: ReadonlySet<string>;
}

/** Cambio alrededor del cierre `day`, el último que hubo cuando salió el dato. */
function moveAt({ closes, couponDays }: ReactionInput, day: number, window: ReactionWindow): number | null {
  const from = closes[window === "dos" ? day - 1 : day];
  const to = closes[day + 1];
  if (!from || !to || dayNumber(to.date) - dayNumber(from.date) > MAX_WINDOW_DAYS) return null;
  return crossesCoupon(from.date, to.date, couponDays) ? null : (to.close / from.close - 1) * 100;
}

type EventDate = Pick<ReleaseEvent, "date" | "period">;

/** El movimiento del bono en cada publicación. Faltan las que no tienen los cierres de ese día y del siguiente. */
export function movesAround(bond: ReactionInput, events: readonly EventDate[], window: ReactionWindow): ReleaseMove[] {
  const dayOf = new Map(bond.closes.map((c, i) => [c.date, i]));
  return events.flatMap(({ date, period }) => {
    const day = dayOf.get(date);
    const move = day === undefined ? null : moveAt(bond, day, window);
    return move === null ? [] : [{ period, date, move }];
  });
}

/** Los mismos movimientos desde `fromISO` en los días en que no salió el dato: la vara de un día común. */
export function ordinaryMoves(bond: ReactionInput, events: readonly EventDate[], fromISO: string, window: ReactionWindow): number[] {
  const releases = new Set(events.map((e) => e.date));
  return bond.closes.flatMap(({ date }, day) => {
    if (date < fromISO || releases.has(date)) return [];
    return moveAt(bond, day, window) ?? [];
  });
}

/** Cuantil con interpolación. `sorted` va de menor a mayor. */
function quantile(sorted: readonly number[], p: number): number {
  const at = Math.min(Math.max(p, 0), 1) * (sorted.length - 1);
  const low = Math.floor(at);
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low);
}
const sizes = (values: readonly number[]) => values.map(Math.abs).sort((a, b) => a - b);

/** Con menos datos que esto, la mediana no dice nada. */
export const MIN_RELEASES = 12;
/** Desvíos que abarcan el 95% de una distribución normal. */
const Z_95 = 1.96;

export interface ReactionSummary {
  releases: number;
  /** Mediana del movimiento, sin signo, cuando sale el dato. */
  typicalMove: number;
  /** La misma mediana en los días sin el dato. */
  ordinaryMove: number;
  /** Cuántas veces un día común. */
  ratio: number;
  /** Entre qué valores cae `ratio` 95 de cada 100 veces si el dato no mueve nada. */
  byChance: [number, number];
  /** Más grande que lo que puede dar el azar. */
  stands: boolean;
}

/**
 * Compara los días con dato contra los comunes. El rango del azar es el de la mediana de `n` días
 * tomados al azar entre los comunes.
 */
export function summarizeReaction(moves: readonly ReleaseMove[], ordinary: readonly number[]): ReactionSummary | null {
  const n = moves.length;
  if (n < MIN_RELEASES || ordinary.length < 5 * MIN_RELEASES) return null;
  const common = sizes(ordinary);
  const typicalMove = quantile(sizes(moves.map((m) => m.move)), 0.5);
  const ordinaryMove = quantile(common, 0.5);
  if (!(ordinaryMove > 0)) return null;
  const halfWidth = (Z_95 * 0.5) / Math.sqrt(n);
  const byChance: [number, number] = [quantile(common, 0.5 - halfWidth) / ordinaryMove, quantile(common, 0.5 + halfWidth) / ordinaryMove];
  const ratio = typicalMove / ordinaryMove;
  return { releases: n, typicalMove, ordinaryMove, ratio, byChance, stands: ratio > byChance[1] };
}

/** Los datos que se miran. La construcción sale siempre el mismo día y a la misma hora que la industria. */
export const REACTION_RELEASES = [
  { id: "ipc", label: "Inflación (IPC)" },
  { id: "emae", label: "Actividad (EMAE)" },
  { id: "ica", label: "Balanza comercial" },
  { id: "salarios", label: "Salarios" },
  { id: "mayoristas", label: "Precios mayoristas" },
  { id: "industria", label: "Industria y construcción" },
] as const;
export type ReactionReleaseId = (typeof REACTION_RELEASES)[number]["id"];

export interface BondReaction {
  /** Ticker de la especie en pesos. */
  ticker: string;
  /** Último cierre con el que se midió. */
  until: string;
  byWindow: Record<
    ReactionWindow,
    {
      byRelease: Record<ReactionReleaseId, ReactionSummary | null>;
      /** Un movimiento por cada IPC, para verlo al lado de la sorpresa. */
      ipcMoves: ReleaseMove[];
    }
  >;
}

/** Las reacciones de un bono a cada dato. null si no hay cierres. */
export function buildBondReaction(ticker: string, bond: ReactionInput, events: readonly ReleaseEvent[]): BondReaction | null {
  const until = bond.closes.at(-1)?.date;
  if (!until) return null;
  const read = (window: ReactionWindow) => {
    const byRelease = Object.fromEntries(
      REACTION_RELEASES.map(({ id }) => {
        const past = events.filter((e) => e.release === id && e.date < until).sort((a, b) => a.date.localeCompare(b.date));
        const from = past[0]?.date;
        return [id, from ? summarizeReaction(movesAround(bond, past, window), ordinaryMoves(bond, past, from, window)) : null];
      })
    ) as Record<ReactionReleaseId, ReactionSummary | null>;
    const ipc = events.filter((e) => e.release === "ipc");
    return { byRelease, ipcMoves: movesAround(bond, ipc, window) };
  };
  return { ticker, until, byWindow: { siguiente: read("siguiente"), dos: read("dos") } };
}

export interface IpcEpisode extends Surprise {
  /** Día en que salió. */
  released: string;
  /** Movimiento de cada bono, en %. Falta el que no tiene cierre. */
  moves: Record<string, number>;
}

/** Cada IPC con su sorpresa contra el REM y lo que hizo cada bono, del más nuevo al más viejo. */
export function buildIpcEpisodes(bonds: readonly BondReaction[], surprises: readonly Surprise[], window: ReactionWindow): IpcEpisode[] {
  return surprises
    .flatMap((s): IpcEpisode[] => {
      const period = s.date.slice(0, 7);
      const found = bonds.flatMap((b) => {
        const move = b.byWindow[window].ipcMoves.find((m) => m.period === period);
        return move ? [{ ticker: b.ticker, ...move }] : [];
      });
      return found.length === 0
        ? []
        : [{ ...s, released: found[0].date, moves: Object.fromEntries(found.map((m) => [m.ticker, m.move])) }];
    })
    .reverse();
}

export interface DirectionCount {
  /** Veces que el IPC salió arriba de la mediana del REM, y en cuántas subió el bono. */
  above: { total: number; rose: number };
  /** Lo mismo cuando salió abajo. */
  below: { total: number; rose: number };
}

/** Para qué lado se movió el bono según la sorpresa. Los meses en línea con el REM no cuentan. */
export function countDirections(episodes: readonly IpcEpisode[], ticker: string): DirectionCount {
  const count = (sign: 1 | -1) => {
    const moves = episodes.flatMap((e) => (Math.sign(e.difference) === sign ? (e.moves[ticker] ?? []) : []));
    return { total: moves.length, rose: moves.filter((m) => m > 0).length };
  };
  return { above: count(1), below: count(-1) };
}
