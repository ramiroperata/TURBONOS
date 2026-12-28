export type SortValue = string | number | null | undefined;

/** Ordena por una columna sin tocar la lista original. Lo que no tiene dato va último en los dos sentidos. */
export function sortRows<T>(rows: readonly T[], valueOf: (row: T) => SortValue, desc: boolean): T[] {
  const isMissing = (value: SortValue) => value == null || Number.isNaN(value);
  return [...rows].sort((a, b) => {
    const [x, y] = [valueOf(a), valueOf(b)];
    if (isMissing(x) || isMissing(y)) return Number(isMissing(x)) - Number(isMissing(y));
    const order = typeof x === "string" ? x.localeCompare(String(y), "es") : Number(x) - Number(y);
    return desc ? -order : order;
  });
}
