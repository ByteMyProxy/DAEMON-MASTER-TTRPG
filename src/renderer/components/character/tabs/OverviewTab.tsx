import { useState } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import type { CyberpunkCharacter, CharacterStats } from '@shared/types/character';
import { ROLE_ABILITIES } from '@shared/types/character';
import { useReputationStore } from '@/state/reputationStore';
import { usePlayerIpStore } from '@/state/playerIpStore';
import { getSkillCostMultiplier } from '@/components/character/create/wizardState';
import { apiClient } from '@/lib/api';
import { useCharacterStore } from '@/state/characterStore';
import { useCampaignStore } from '@/state/campaignStore';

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
  if (level >= 3) return 'text-amber';
  return 'text-neon-green';
}

export function OverviewTab({ character }: OverviewTabProps) {
  const repStatus = useReputationStore((s) => s.status);
  const lifetimeEarned = usePlayerIpStore((s) => s.lifetimeEarned);
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id);
  const [roleUpgrading, setRoleUpgrading] = useState(false);
  const [roleUpgradeError, setRoleUpgradeError] = useState<string | null>(null);

  async function handleUpgradeRoleAbility() {
    const currentRank = character.role_ability_rank ?? 0;
    if (!campaignId || currentRank >= 10) return;
    const cost = (currentRank + 1) * 60;
    setRoleUpgrading(true);
    setRoleUpgradeError(null);
    try {
      await apiClient.post(`/api/campaigns/${encodeURIComponent(campaignId)}/ip/spend`, {
        role_ability_rank_to: currentRank + 1,
        cost,
        notes: `Role ability rank ${currentRank}→${currentRank + 1}`,
      });
      await useCharacterStore.getState().fetchCharacter(campaignId);
      await usePlayerIpStore.getState().fetchHistory(campaignId);
    } catch (err) {
      setRoleUpgradeError(err instanceof Error ? err.message : 'Failed to upgrade role ability');
    } finally {
      setRoleUpgrading(false);
    }
  }

  const currentIp = character.ip ?? 0;
  const skills = character.skills ?? [];
  const upgradeOptions = skills
    .filter((sk) => sk.level < 10)
    .map((sk) => ({
      label: `${sk.name} (${sk.level}→${sk.level + 1})`,
      cost: (sk.level + 1) * 10 * getSkillCostMultiplier(sk.name),
    }))
    .sort((a, b) => a.cost - b.cost);
  const canUpgrade = upgradeOptions.some((u: { label: string; cost: number }) => u.cost <= currentIp);
  const nextUpgrade = upgradeOptions[0] ?? null;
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
              <div key={stat} className="flex flex-col items-center rounded-none border border-border/50 p-2">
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
              <div className="h-1.5 w-full rounded-none bg-surface-elevated overflow-hidden">
                <div
                  className={`h-full rounded-none transition-all ${getHpColor(hpPct)}`}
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
            <div className="space-y-1">
              <div className="flex justify-between items-start">
                <div className="flex flex-col">
                  <span className={`text-2xl font-bold ${canUpgrade ? 'text-neon-green' : 'text-text'}`}>
                    {currentIp}
                  </span>
                  <span className="text-xs text-text-muted">available</span>
                </div>
                <span className="text-xs text-text-muted">/ {lifetimeEarned} earned</span>
              </div>
              {nextUpgrade && (
                <p className="text-xs text-text-muted">
                  {nextUpgrade.cost - currentIp > 0
                    ? `${nextUpgrade.cost - currentIp} IP away from ${nextUpgrade.label}`
                    : `${nextUpgrade.label} — ready to upgrade`}
                </p>
              )}
            </div>
          </CardContent>
        </Card>


        {character.role && ROLE_ABILITIES[character.role] && (() => {
          const currentRank = character.role_ability_rank ?? 0;
          const atMaxRank = currentRank >= 10;
          const upgradeCost = (currentRank + 1) * 60;
          const canAffordRank = currentIp >= upgradeCost;
          return (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">
                  {ROLE_ABILITIES[character.role!].name}
                  <span className="ml-1 text-xs font-normal text-text-muted">
                    ({ROLE_ABILITIES[character.role!].stat})
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-1">
                  <div className="flex items-baseline justify-between">
                    <span className="text-2xl font-bold text-neon-cyan">{currentRank || '—'}</span>
                    {!atMaxRank && (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-text-muted font-mono">{upgradeCost} IP</span>
                        <button
                          disabled={!canAffordRank || roleUpgrading || !campaignId}
                          onClick={() => void handleUpgradeRoleAbility()}
                          className="text-xs px-1.5 py-0.5 rounded-none border border-neon-cyan/40 text-neon-cyan disabled:opacity-30 disabled:cursor-not-allowed hover:bg-neon-cyan/10"
                          title={!canAffordRank ? `Need ${upgradeCost} IP` : `Upgrade to rank ${currentRank + 1}`}
                        >{roleUpgrading ? '…' : '^'}</button>
                      </div>
                    )}
                  </div>
                  {roleUpgradeError && <p className="text-xs text-danger">{roleUpgradeError}</p>}
                </div>
              </CardContent>
            </Card>
          );
        })()}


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
