import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import type { CyberpunkCharacter, CharacterStats } from '@shared/types/character';
import type { ReputationState, CorpoHeatState } from '@shared/types/session';

interface OverviewTabProps {
  character: CyberpunkCharacter;
  reputation: ReputationState | null;
  corpoHeat: CorpoHeatState | null;
}

const STAT_NAMES: (keyof CharacterStats)[] = ['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'LUCK', 'MOVE', 'BODY', 'EMP'];

function getHpColor(pct: number): string {
  if (pct > 50) return 'bg-neon-green';
  if (pct >= 25) return 'bg-warning';
  return 'bg-danger';
}

export function OverviewTab({ character, reputation, corpoHeat }: OverviewTabProps) {
  const stats = character.stats;
  const hp = character.hp;
  const currentHp = hp?.current ?? 0;
  const maxHp = hp?.max ?? 0;
  const hpPct = maxHp > 0 ? (currentHp / maxHp) * 100 : 0;

  return (
    <div className="space-y-6 pt-4">
      {/* Stats Grid */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Stats</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-5 gap-2">
            {STAT_NAMES.map((stat) => (
              <div key={stat} className="flex flex-col items-center rounded-md border border-border/50 p-2">
                <span className="text-xs text-text-muted">{stat}</span>
                <span className="text-lg font-bold text-text">
                  {stats?.[stat] ?? '—'}
                </span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* HP Tracker */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Hit Points</CardTitle>
        </CardHeader>
        <CardContent>
          {hp ? (
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-text-muted">HP</span>
                <span className="text-text">{currentHp} / {maxHp}</span>
              </div>
              <div className="h-3 w-full rounded-full bg-surface-elevated overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${getHpColor(hpPct)}`}
                  style={{ width: `${Math.min(100, hpPct)}%` }}
                />
              </div>
            </div>
          ) : (
            <p className="text-sm text-text-muted">No HP data</p>
          )}
        </CardContent>
      </Card>

      {/* IP & Reputation */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Improvement Points</CardTitle>
          </CardHeader>
          <CardContent>
            <span className="text-2xl font-bold text-text">{character.ip ?? 0}</span>
          </CardContent>
        </Card>

        {reputation && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Reputation</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="flex justify-between">
                <span className="text-sm text-text-muted">Base</span>
                <span className="text-sm font-bold text-text">{reputation.base}</span>
              </div>
              {reputation.faction_modifiers && Object.keys(reputation.faction_modifiers).length > 0 && (
                <div className="space-y-1">
                  <span className="text-xs text-text-muted">Faction Modifiers</span>
                  {Object.entries(reputation.faction_modifiers).map(([faction, mod]) => (
                    <div key={faction} className="flex justify-between text-xs">
                      <span className="text-text-muted">{faction}</span>
                      <span className={mod >= 0 ? 'text-neon-green' : 'text-danger'}>
                        {mod >= 0 ? '+' : ''}{mod}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Corpo Heat */}
      {corpoHeat && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Corpo Heat</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            <div className="flex justify-between text-sm">
              <span className="text-text-muted">Level</span>
              <span className="text-text font-bold">{corpoHeat.level}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-text-muted">Decay Rate</span>
              <span className="text-text">{corpoHeat.decay}</span>
            </div>
            {corpoHeat.sources && corpoHeat.sources.length > 0 && (
              <div className="pt-1">
                <span className="text-xs text-text-muted">Sources</span>
                <ul className="text-xs text-text-muted mt-1 space-y-0.5">
                  {corpoHeat.sources.map((source, i) => (
                    <li key={i}>• {source}</li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
