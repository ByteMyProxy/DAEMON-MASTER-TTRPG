import { useState, useMemo } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import type { CyberpunkCharacter } from '@shared/types/character';
import { getSkillCostMultiplier } from '@/components/character/create/wizardState';
import { getSkills } from '@shared/data/GameDataLoader';
import { apiClient } from '@/lib/api';
import { useCharacterStore } from '@/state/characterStore';
import { useCampaignStore } from '@/state/campaignStore';
import { usePlayerIpStore } from '@/state/playerIpStore';

interface SkillsTabProps {
  character: CyberpunkCharacter;
}

export function SkillsTab({ character }: SkillsTabProps) {
  // Merge full skill catalog with character's allocated skills so 0-point skills are visible
  const skills = useMemo(() => {
    const charMap = new Map((character.skills ?? []).map((s) => [s.name, s.level]));
    return getSkills().map((s) => ({ name: s.name, stat: s.stat, level: charMap.get(s.name) ?? 0 }));
  }, [character.skills]);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [upgrading, setUpgrading] = useState<string | null>(null);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  const campaignId = useCampaignStore((s: { activeCampaign: { id: string } | null }) => s.activeCampaign?.id);
  const currentIp = character.ip ?? 0;

  async function handleUpgradeSkill(skill: { name: string; level: number; stat?: string }) {
    if (!campaignId) return;
    const cost = (skill.level + 1) * 10 * getSkillCostMultiplier(skill.name);
    setUpgrading(skill.name);
    setUpgradeError(null);
    try {
      await apiClient.post(`/api/campaigns/${encodeURIComponent(campaignId)}/ip/spend`, {
        skill_name: skill.name,
        skill_stat: skill.stat,
        skill_level_from: skill.level,
        skill_level_to: skill.level + 1,
        cost,
      });
      await useCharacterStore.getState().fetchCharacter(campaignId);
      await usePlayerIpStore.getState().fetchHistory(campaignId);
    } catch (err) {
      setUpgradeError(err instanceof Error ? err.message : 'Failed to upgrade skill');
    } finally {
      setUpgrading(null);
    }
  }

  if (!skills || skills.length === 0) {
    return (
      <div className="pt-4">
        <p className="text-sm text-text-muted">No skills recorded</p>
      </div>
    );
  }

  // Group skills by stat (null-prototype object prevents prototype pollution)
  const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const grouped = skills.reduce<Record<string, typeof skills>>((acc, skill) => {
    const stat = skill.stat || 'Other';
    if (PROTO_KEYS.has(stat)) return acc;
    if (!acc[stat]) acc[stat] = [];
    acc[stat].push(skill);
    return acc;
  }, Object.create(null) as Record<string, typeof skills>);

  // Sort group names alphabetically
  const sortedStats = Object.keys(grouped).sort();

  const toggleGroup = (stat: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(stat)) next.delete(stat);
      else next.add(stat);
      return next;
    });
  };

  return (
    <div className="space-y-3 pt-4">
      {upgradeError && (
        <p className="text-xs text-red-400 px-1">{upgradeError}</p>
      )}
      {sortedStats.map((stat) => {
        const isExpanded = expandedGroups.has(stat);
        const groupSkills = grouped[stat];
        return (
          <Card key={stat}>
            <CardHeader
              className="pb-2 cursor-pointer select-none"
              onClick={() => toggleGroup(stat)}
            >
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm">{stat}</CardTitle>
                <span className="text-xs text-text-muted">
                  {groupSkills.length} skill{groupSkills.length !== 1 ? 's' : ''} {isExpanded ? '▾' : '▸'}
                </span>
              </div>
            </CardHeader>
            {isExpanded && (
              <CardContent>
                <div className="space-y-1">
                  {groupSkills.map((skill) => {
                    const upgradeCost = (skill.level + 1) * 10 * getSkillCostMultiplier(skill.name);
                    const canAfford = currentIp >= upgradeCost;
                    const isDouble = getSkillCostMultiplier(skill.name) === 2;
                    const atMax = skill.level >= 10;
                    const isUpgrading = upgrading === skill.name;
                    return (
                      <div key={skill.name} className="flex items-center justify-between text-sm gap-2">
                        <span className="text-text flex items-center gap-1">
                          {skill.name}
                          {isDouble && <span className="text-xs text-amber-400 font-mono">x2</span>}
                        </span>
                        <div className="flex items-center gap-2">
                          {!atMax && (
                            <span className="text-xs text-text-muted font-mono">{upgradeCost} IP</span>
                          )}
                          <span className="text-text font-mono w-4 text-right">{skill.level}</span>
                          <button
                            disabled={atMax || !canAfford || isUpgrading || !campaignId}
                            onClick={() => void handleUpgradeSkill(skill)}
                            className="text-xs px-1.5 py-0.5 rounded border border-neon-cyan/40 text-neon-cyan disabled:opacity-30 disabled:cursor-not-allowed hover:bg-neon-cyan/10"
                            title={atMax ? 'Max level' : !canAfford ? `Need ${upgradeCost} IP` : `Upgrade to ${skill.level + 1}`}
                          >{isUpgrading ? '…' : '^'}</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            )}
          </Card>
        );
      })}
    </div>
  );
}
