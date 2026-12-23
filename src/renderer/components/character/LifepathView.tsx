import { lifepathBlocks, readLifepath } from '@shared/data/lifepath';

/** #490: the structured lifepath, grouped as on the character sheet (Core PDF p.452). Nothing without one. */
export function LifepathView({ record }: { record: unknown }) {
  const read = readLifepath(record);
  if (!read) return null;
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {lifepathBlocks(read).map((b) => (
        <section key={b.title} aria-label={b.title}>
          <h4 className="text-xs font-semibold text-neon-cyan">{b.title}</h4>
          {b.lines.length === 0 && <p className="text-xs text-text-muted">Not decided</p>}
          <dl className="space-y-1">
            {b.lines.map((l) => (
              <div key={l.key}>
                {l.label && <dt className="text-[10px] text-text-muted">{l.label}</dt>}
                <dd className="break-words text-xs text-text">{l.text}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
