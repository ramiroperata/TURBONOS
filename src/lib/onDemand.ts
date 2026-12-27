/**
 * Una cuenta que se hace recién cuando alguien pide el resultado, y una sola vez. Se arma dentro de un
 * `useMemo` con los datos que usa: si cambian hay una cuenta nueva, así que nunca devuelve algo viejo.
 */
export function onDemand<T>(compute: () => T): () => T {
  let result: { value: T } | null = null;
  return () => (result ??= { value: compute() }).value;
}
