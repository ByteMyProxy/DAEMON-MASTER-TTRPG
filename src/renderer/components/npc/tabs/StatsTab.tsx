import type { NpcRow } from '@shared/types/npc';
import { BlockFacts } from '../BlockFacts';

const STAT_LABELS: Record<string, string> = {
  INT: 'Intelligence',
  REF: 'Reflexes',
  DEX: 'Dexterity',
  TECH: 'Tech',
  COOL: 'Cool',
  WILL: 'Willpower',
  LUCK: 'Luck',
  MOVE: 'Move',
  BODY: 'Body',
  EMP: 'Empathy',
};

export function StatsTab({ npc }: { npc: NpcRow }) {
  const stats = npc.stats ?? {};
  const skills = npc.skills ?? {};
  const hasStats = Object.keys(stats).length > 0;
  const hasSkills = Object.keys(skills).length > 0;

  if (!hasStats && !hasSkills && !npc.stat_block) {
    return (
      <div className="p-3 text-xs text-text-muted/50 italic">
        No stats or skills recorded for this contact.
      </div>
    );
  }

  return (
    <div className="p-3 space-y-4">
      {npc.stat_block && (
        <section>
          <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-2">
            Stat block: {npc.stat_block.block}
          </h4>
          <BlockFacts block={npc.stat_block} />
        </section>
      )}
      {hasStats && (
        <section>
          <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-2">
            Stats
          </h4>
          <div className="grid grid-cols-2 gap-1">
            {Object.entries(stats).map(([key, val]) => (
              <div
                key={key}
                className="flex items-center justify-between px-2 py-1 bg-surface/50 border border-border/40 rounded-sm"
              >
                <span className="text-xs text-text-muted font-mono">
                  {STAT_LABELS[key] ?? key}
                </span>
                <span className="text-xs font-bold font-mono text-neon-cyan">{val}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {hasSkills && (
        <section>
          <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-2">
            Skills
          </h4>
          <div className="space-y-1">
            {Object.entries(skills)
              .sort((a, b) => b[1] - a[1])
              .map(([key, val]) => (
                <div key={key} className="flex items-center gap-2">
                  <span className="text-xs text-text-muted flex-1">{key}</span>
                  <div className="flex items-center gap-1">
                    <div className="w-16 h-1.5 bg-surface rounded-full overflow-hidden">
                      <div
                        className="h-full bg-neon-cyan/40 rounded-full"
                        style={{ width: `${Math.min(100, (val / 10) * 100)}%` }}
                      />
                    </div>
                    <span className="text-xs font-mono text-neon-cyan/70 w-4 text-right">
                      {val}
                    </span>
                  </div>
                </div>
              ))}
          </div>
        </section>
      )}
    </div>
  );
}
