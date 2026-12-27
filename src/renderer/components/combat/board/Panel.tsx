import { useId, type ReactNode } from 'react';

/** One framed part of the Combat Board; `aside` stands at the end of its title line. */
export function Panel({ title, id: panelId, aside, className = '', children }: { title: string; /** Can take the focus. */ id?: string; aside?: ReactNode; className?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section id={panelId} tabIndex={panelId ? -1 : undefined} aria-labelledby={id} className={`flex flex-col border border-border bg-surface ${className}`}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border bg-surface-raised px-3 py-1.5">
        <h3 id={id} className="font-display text-base font-bold tracking-wider text-primary">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

const HP_COLORS = [[0.5, 'bg-primary'], [0.25, 'bg-warning'], [-1, 'bg-danger']] as const;

/** The number next to it says the same, so it is no more than a picture. */
export function HpBar({ hp, className = '' }: { hp: { current: number; max: number }; className?: string }) {
  const part = hp.max > 0 ? Math.max(0, Math.min(1, hp.current / hp.max)) : 0;
  return (
    <span aria-hidden="true" className={`block h-1.5 bg-secondary ${className}`}>
      <span className={`block h-full ${HP_COLORS.find(([over]) => part > over)![1]}`} style={{ width: `${part * 100}%` }} />
    </span>
  );
}
