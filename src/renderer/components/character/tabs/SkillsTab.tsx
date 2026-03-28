import { useState, useMemo, useEffect } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { CyberpunkCharacter } from '@shared/types/character';
import { getSkillCostMultiplier } from '@/components/character/create/wizardState';
import { getSkills } from '@shared/data/GameDataLoader';
import { apiClient } from '@/lib/api';
import { useCharacterStore } from '@/state/characterStore';
import { useCampaignStore } from '@/state/campaignStore';
import { usePlayerIpStore } from '@/state/playerIpStore';
import { ScanPanel } from '@/components/ui/scan-panel';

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

  // Group skills by stat before expansion init (null-prototype prevents prototype pollution)
  const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const grouped = skills.reduce<Record<string, typeof skills>>((acc, skill) => {
    const stat = skill.stat || 'Other';
    if (PROTO_KEYS.has(stat)) return acc;
    if (!acc[stat]) acc[stat] = [];
    acc[stat].push(skill);
    return acc;
  }, Object.create(null) as Record<string, typeof skills>);

  const sortedStats = Object.keys(grouped).sort();

  // Expand all groups by default on first mount — useEffect avoids lazy-init issue
  // (grouped is computed inline, not in useMemo, so it can't be used as useState initializer)
  useEffect(() => {
    setExpandedGroups((prev) => prev.size > 0 ? prev : new Set(Object.keys(grouped)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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
        <p
          className="text-[10px] tracking-[0.16em] uppercase text-[#2a4a5a]"
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          No skills recorded
        </p>
      </div>
    );
  }

  const toggleGroup = (stat: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(stat)) next.delete(stat);
      else next.add(stat);
      return next;
    });
  };

  return (
    <div className="space-y-1.5 pt-3">
      {upgradeError && (
        <p
          className="text-[9px] text-[#f03a47] px-1"
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          {upgradeError}
        </p>
      )}
      {sortedStats.map((stat) => {
        const isExpanded = expandedGroups.has(stat);
        const groupSkills = grouped[stat];
        const allocatedCount = groupSkills.filter((s) => s.level > 0).length;
        return (
          <ScanPanel key={stat}>
            <button
              className="w-full flex items-center justify-between px-3 py-1.5 border-b border-[#1a2a3a] select-none"
              onClick={() => toggleGroup(stat)}
            >
              <div className="flex items-center gap-1.5">
                {isExpanded
                  ? <ChevronDown className="w-3 h-3 text-[#3a6a80]" />
                  : <ChevronRight className="w-3 h-3 text-[#3a6a80]" />
                }
                <span
                  className="text-[10px] tracking-[0.16em] uppercase text-[#5a8a9a]"
                  style={{ fontFamily: "'Rajdhani', sans-serif" }}
                >
                  {stat}
                </span>
              </div>
              <span
                className="text-[9px] tracking-[0.1em] text-[#3a5a6a]"
                style={{ fontFamily: "'JetBrains Mono', monospace" }}
              >
                {allocatedCount}/{groupSkills.length}
              </span>
            </button>
            {isExpanded && (
              <div className="px-3 py-2 space-y-1">
                {groupSkills.map((skill, skillIdx) => {
                  const upgradeCost = (skill.level + 1) * 10 * getSkillCostMultiplier(skill.name);
                  const canAfford = currentIp >= upgradeCost;
                  const isDouble = getSkillCostMultiplier(skill.name) === 2;
                  const atMax = skill.level >= 10;
                  const isUpgrading = upgrading === skill.name;
                  return (
                    <div key={skill.name} className={`flex items-center gap-2 min-h-[20px] px-1 -mx-1 ${skillIdx % 2 === 1 ? 'bg-[#0d1e2e]' : ''}`}>
                      {/* Name */}
                      <span
                        className="text-[11px] flex-1 truncate text-[#a8c4d4]"
                        style={{ fontFamily: "'JetBrains Mono', monospace" }}
                      >
                        {skill.name}
                        {isDouble && (
                          <span
                            className="ml-1 text-[9px] text-[#ffb627]"
                            style={{ fontFamily: "'Rajdhani', sans-serif" }}
                          >
                            ×2
                          </span>
                        )}
                      </span>

                      {/* 10-pip level bar */}
                      <div className="flex gap-[2px] flex-shrink-0">
                        {Array.from({ length: 10 }).map((_, i) => (
                          <div
                            key={i}
                            className="w-[5px] h-[5px]"
                            style={{ backgroundColor: i < skill.level ? '#00f0ff' : '#1a2030' }}
                          />
                        ))}
                      </div>

                      {/* Level number */}
                      <span
                        className="text-[10px] tabular-nums w-4 text-right text-[#5a8a9a]"
                        style={{ fontFamily: "'JetBrains Mono', monospace" }}
                      >
                        {skill.level}
                      </span>

                      {/* IP cost + upgrade button */}
                      {!atMax && (
                        <span
                          className="text-[9px] text-[#a8c4d4] tabular-nums w-10 text-right"
                          style={{ fontFamily: "'JetBrains Mono', monospace" }}
                        >
                          {upgradeCost} IP
                        </span>
                      )}
                      <button
                        disabled={atMax || !canAfford || isUpgrading || !campaignId}
                        onClick={() => void handleUpgradeSkill(skill)}
                        className="text-[9px] px-1 py-0.5 border border-[#00f0ff]/40 text-[#00f0ff] disabled:opacity-20 disabled:cursor-not-allowed hover:bg-[#00f0ff]/10 transition-colors flex-shrink-0 w-5 text-center"
                        style={{ fontFamily: "'Rajdhani', sans-serif" }}
                        title={atMax ? 'Max level' : !canAfford ? `Need ${upgradeCost} IP` : `Upgrade to ${skill.level + 1}`}
                      >
                        {isUpgrading ? '…' : '^'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </ScanPanel>
        );
      })}
    </div>
  );
}
