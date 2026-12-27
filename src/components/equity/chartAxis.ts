/** Primera rueda de cada mes, de cada semestre o de cada año, según cuánto abarca el dibujo. */
export function monthTicks(dates: readonly string[]): string[] {
  const months = dates.length > 900 ? ["01"] : dates.length > 300 ? ["01", "07"] : null;
  return dates.flatMap((date, i) =>
    i > 0 && dates[i - 1].slice(0, 7) !== date.slice(0, 7) && (months === null || months.includes(date.slice(5, 7))) ? [date] : []
  );
}
