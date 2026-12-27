import { useCombatStore } from '@/state/combatStore';
import { Panel } from './Panel';

const tagColor = (tag: string) => (/^-\d|FAILED/.test(tag) ? 'text-danger' : tag.startsWith('+') ? 'text-neon-green' : 'text-accent-foreground');

/** #784: the mechanics of the whole fight, newest first. The story is in the GM chat. */
export function CombatLog() {
  const lines = useCombatStore((s) => s.combatLog);
  return (
    <Panel title="Combat log" className="min-h-40 flex-1">
      {lines.length === 0 ? <p className="p-3 text-sm text-muted-foreground">No actions yet.</p> : (
        <ol tabIndex={0} aria-label="Combat log" className="min-h-0 flex-1 overflow-y-auto px-3 text-sm">
          {lines.map((line, i) => (
            <li key={lines.length - i} className="border-b border-border/50 py-2">
              {(line.round !== null || line.tag) && (
                <div className="flex justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">{line.round !== null && `Round ${line.round}`}</span>
                  {line.tag && <b className={tagColor(line.tag)}>{line.tag}</b>}
                </div>
              )}
              <p className="break-words">{line.text}</p>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
