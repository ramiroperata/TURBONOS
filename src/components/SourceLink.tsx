/** Nombre de una fuente, con el enlace al documento si se conoce. */
export function SourceLink({ name, url }: { name: string; url: string | null | undefined }) {
  if (!url) return <>{name}</>;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]">
      {name}
    </a>
  );
}
