import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import type { CyberpunkCharacter, CharacterStats } from '@shared/types/character';
import { ROLE_ABILITIES } from '@shared/types/character';
import { useReputationStore } from '@/state/reputationStore';

interface OverviewTabProps {
  character: CyberpunkCharacter;
}

const STAT_NAMES: (keyof CharacterStats)[] = ['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'LUCK', 'MOVE', 'BODY', 'EMP'];

function getHpColor(pct: number): string {
  if (pct > 50) return 'bg-neon-green';
  if (pct >= 25) return 'bg-warning';
  return 'bg-danger';
}

function heatColor(level: number | undefined): string {
  if (level === undefined) return 'text-text-muted';
  if (level >= 9) return 'text-danger';
  if (level >= 6) return 'text-warning';
  if (level >= 3) return 'text-amber-500';
  return 'text-neon-green';
}

export function OverviewTab({ character }: OverviewTabProps) {
  const repStatus = useReputationStore((s) => s.status);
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

      {/* IP, Role Ability & Reputation */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Improvement Points</CardTitle>
          </CardHeader>
          <CardContent>
            <span className="text-2xl font-bold text-text">{character.ip ?? 0}</span>
          </CardContent>
        </Card>


        {character.role && ROLE_ABILITIES[character.role] && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">
                {ROLE_ABILITIES[character.role].name}
                <span className="ml-1 text-xs font-normal text-text-muted">
                  ({ROLE_ABILITIES[character.role].stat})
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <span className="text-2xl font-bold text-neon-cyan">
                {character.role_ability_rank ?? '—'}
              </span>
            </CardContent>
          </Card>
        )}


          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Reputation</CardTitle>
            </CardHeader>
            <CardContent>
              <span className="font-mono text-2xl text-text">{repStatus?.base ?? '—'}</span>
            </CardContent>
          </Card>
        </div>

      {/* Reputation & Heat Summary — full detail in Reputation dashboard */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm uppercase tracking-wider text-text-muted">
            Corpo Heat
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <div className="text-xs text-text-muted uppercase tracking-wider mb-1">Heat Level</div>
            <div className={`font-mono text-2xl ${heatColor(repStatus?.corpo_heat?.level)}`}>
              {repStatus?.corpo_heat?.level != null ? repStatus.corpo_heat.level.toFixed(1) : '—'}
            </div>
          </div>
          <div>
            <div className="text-xs text-text-muted uppercase tracking-wider mb-1">Tier</div>
            <div className="font-mono text-sm text-text">
              {repStatus?.corpo_heat?.consequence_tier ?? '—'}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
