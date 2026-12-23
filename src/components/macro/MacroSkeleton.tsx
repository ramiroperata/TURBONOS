export function MacroSkeleton() {
  return (
    <div role="status" className="grid gap-3.5 motion-safe:animate-pulse">
      <span className="sr-only">Cargando los datos macro</span>
      <div className="h-80 rounded-xl bg-[var(--surface-panel)]" />
      <div className="h-96 rounded-xl bg-[var(--surface-panel)]" />
      <div className="h-96 rounded-xl bg-[var(--surface-panel)]" />
    </div>
  );
}
