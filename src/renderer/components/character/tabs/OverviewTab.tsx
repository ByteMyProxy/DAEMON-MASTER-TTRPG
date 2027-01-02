import { useState, useMemo } from 'react';
import type { CyberpunkCharacter, CharacterStats } from '@shared/types/character';
import { ROLE_ABILITIES } from '@shared/types/character';
import { useCampaignStore } from '@/state/campaignStore';
import { useReputationStore } from '@/state/reputationStore';
import { usePlayerIpStore } from '@/state/playerIpStore';
import { getSkills } from '@shared/data/GameDataLoader';
import { deedText } from '@shared/rules/reputation';
import { buildSkillCatalogMap, roleIpCostOrNull } from '@shared/rules/improvement';
import { skillUpgradeOptions } from './skillRows';
import { useCatalogStore } from '@/state/catalogStore';
import { apiClient } from '@/lib/api';
import { useDrugEffects } from '@/lib/drugEffects';
import { useCharacterStore } from '@/state/characterStore';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { statDisplay } from '@/lib/statDisplay';
import { withLegsOut } from '@shared/combat/injuryEffects';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryRows, useInventoryVersion } from '@/lib/useInventoryRows';
import { useCharacterTrackers } from '@/lib/useCharacterTrackers';
import { trackerText } from '@/lib/trackers';
import { inventoryArmorPenalty } from '@shared/combat/derivedStats';
import { readTimedPenalties } from '@shared/combat/timedPenalties';
import { woundState } from '@shared/combat/rules';
import { inventoryBodyEffects } from '@shared/data/bodyEffects';
import { frameEffect } from '@shared/data/linearFrame';
import { useFrames } from '@/lib/frames';
import { complianceCyberwareLookup, snapshotCreationLookup } from '../create/compliance';
import { chipGear } from '@shared/data/chipGear';
import { StartRank } from '../StartRank';
import { START_RANK } from '@shared/rules/roleRanks';
import { WoundTracker } from './WoundTracker';
import { patronText } from '@shared/data/patron';
import { CHARACTER_STATS } from '@shared/data/catalogGuards';

interface OverviewTabProps {
  character: CyberpunkCharacter;
  /** The character row whose inventory gives the armor penalty; absent when the campaign has none. */
  characterId?: string;
  /** The campaign this sheet belongs to (#742); without it (a library character) the Role Ability cannot be raised. */
  campaignId?: string;
  /** Reads the character again after a change made here. */
  onSaved?: () => void | Promise<void>;
}

function statColor(value: number | undefined): string {
  if (value === undefined) return 'text-[#3a5a6a]';
  if (value >= 9) return 'text-[#00f0ff]';
  if (value >= 7) return 'text-[#5ba4d8]';
  if (value >= 4) return 'text-[#a8c4d4]';
  return 'text-[#f03a47]';
}

function getHpColor(pct: number): string {
  if (pct > 50) return '#00f0ff';
  if (pct >= 25) return '#ffb627';
  return '#f03a47';
}

function heatColor(level: number | undefined): string {
  if (level === undefined) return 'text-[#3a5a6a]';
  if (level >= 9) return 'text-[#f03a47]';
  if (level >= 6) return 'text-[#ffb627]';
  if (level >= 3) return 'text-[#ffb627]';
  return 'text-[#00f0ff]';
}

export function OverviewTab({ character, characterId, campaignId, onSaved }: OverviewTabProps) {
  // The store holds the active campaign's Reputation only; a sheet of another campaign shows a dash (#742).
  const activeCampaignId = useCampaignStore((s) => s.activeCampaign?.id);
  const activeReputation = useReputationStore((s) => s.status);
  const repStatus = campaignId !== undefined && campaignId === activeCampaignId ? activeReputation : null;
  const lifetimeEarned = usePlayerIpStore((s) => s.lifetimeEarned);
  const [roleUpgrading, setRoleUpgrading] = useState(false);
  const [roleUpgradeError, setRoleUpgradeError] = useState<string | null>(null);
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const catalogMap = useMemo(() => buildSkillCatalogMap(getSkills()), [catalogVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  // #653: this character's own rows; switching characters shows the base values until the new rows arrive.
  const legsOut = useCombatStore((s) => (characterId && s.status?.inventory_character_id === characterId ? s.status.legs_out : undefined)); // #601
  const inventory = useInventoryRows(characterId, useInventoryVersion());
  const { rows } = inventory;
  const trackers = useCharacterTrackers(character, inventory);
  const armorPenalty = useMemo(
    () => inventoryArmorPenalty(rows, snapshotCreationLookup()),
    [rows, catalogVersion], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const bodyEffects = useMemo(
    () => inventoryBodyEffects(rows, complianceCyberwareLookup()),
    [rows, catalogVersion], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [frame] = useFrames(characterId, rows); // #610
  const drugs = useDrugEffects(campaignId ? character : null); // #612
  const painless = useMemo(() => chipGear(rows, complianceCyberwareLookup()).painless, [rows, catalogVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleUpgradeRoleAbility() {
    const currentRank = character.role_ability_rank;
    const cost = currentRank === undefined ? null : roleIpCostOrNull(currentRank + 1);
    if (!campaignId || currentRank === undefined || cost === null) return;
    setRoleUpgrading(true);
    setRoleUpgradeError(null);
    try {
      await apiClient.post(`/api/campaigns/${encodeURIComponent(campaignId)}/ip/spend`, {
        role_ability_rank_to: currentRank + 1,
        cost,
        notes: `Role ability rank ${currentRank}→${currentRank + 1}`,
      });
      await useCharacterStore.getState().refreshShown(campaignId);
      await usePlayerIpStore.getState().fetchHistory(campaignId);
    } catch (err) {
      setRoleUpgradeError(err instanceof Error ? err.message : 'Failed to upgrade role ability');
    } finally {
      setRoleUpgrading(false);
    }
  }

  const currentIp = character.ip ?? 0;
  const upgradeOptions = skillUpgradeOptions(character.skills, catalogMap);
  const canUpgrade = upgradeOptions.some((u: { label: string; cost: number }) => u.cost <= currentIp);
  const nextUpgrade = upgradeOptions[0] ?? null;
  const stats = character.stats;
  const hp = character.hp;
  const currentHp = hp?.current ?? 0;
  const maxHp = hp?.max ?? 0;
  const hpPct = maxHp > 0 ? (currentHp / maxHp) * 100 : 0;
  const hpBarColor = getHpColor(hpPct);
  const timed = readTimedPenalties(character.timed_penalties);
  const patron = patronText(character.patron);
  const wound = Number.isFinite(hp?.current) && Number.isFinite(hp?.max) ? woundState(currentHp, maxHp) : null;

  return (
    <div className="space-y-2 pt-3">

      {/* Stats Grid */}
      <ScanPanel>
        <SectionLabel label="Stats" />
        <div className="px-3 py-2 space-y-2">
          <div className="grid grid-cols-5 gap-1.5">
            {CHARACTER_STATS.map((stat) => {
              // Effective value: armor penalty and wounds (#653), EMP lowered by Humanity (#471); base when it differs
              const shown = statDisplay(stat, stats?.[stat], { armorPenalty, wound, humanity: character.humanity, body: [...bodyEffects.working, ...frameEffect(frame)], timed, drugs: drugs.stats, injuries: withLegsOut(character.critical_injuries, legsOut) });
              // #488: LUCK and EMP as current / maximum
              const tracker = stat === 'LUCK' ? trackers.luck : stat === 'EMP' ? trackers.emp : null;
              const value = tracker?.current ?? shown.value ?? undefined;
              return (
                <div key={stat as string} className="flex flex-col items-center border border-[#1a2a3a] py-2 px-1">
                  <span
                    className="text-[9px] tracking-[0.14em] uppercase text-[#5a8a9a]"
                    style={{ fontFamily: "'Rajdhani', sans-serif" }}
                  >
                    {stat as string}
                  </span>
                  <span
                    className={`text-lg font-bold tabular-nums ${statColor(value)}`}
                    style={{ fontFamily: "'JetBrains Mono', monospace" }}
                  >
                    {tracker ? trackerText(tracker) : value ?? '—'}
                  </span>
                  {!tracker && shown.base !== undefined && (
                    <span className="text-[9px] text-[#5a8a9a] tabular-nums">(base {shown.base})</span>
                  )}
                </div>
              );
            })}
          </div>
          <p className="text-xs text-[#a8c4d4]" title="Current / maximum. Installed cyberware lowers the maximum.">
            Humanity <span className="tabular-nums">{trackerText(trackers.humanity)}</span>
          </p>
        </div>
      </ScanPanel>

      {/* HP Tracker */}
      <ScanPanel>
        <div className="flex items-baseline gap-2 px-3 py-1.5 border-b border-[#00f0ff]/8">
          <span
            className="text-[10px] font-semibold tracking-[0.22em] uppercase text-[#00f0ff]"
            style={{ fontFamily: "'Rajdhani', sans-serif" }}
          >
            Hit Points
          </span>
          <span
            className="text-[10px] font-semibold tracking-[0.22em] uppercase text-[#00f0ff]"
            style={{ fontFamily: "'Rajdhani', sans-serif" }}
          >
            {currentHp} / {maxHp}
          </span>
        </div>
        {hp ? (
          <div className="px-3 py-2 space-y-1.5">
            <div className="h-1.5 w-full bg-[#0f1620] rounded-none overflow-hidden">
              <div
                className="h-full rounded-none transition-all"
                style={{ width: `${Math.min(100, hpPct)}%`, backgroundColor: hpBarColor, boxShadow: `0 0 6px ${hpBarColor}50` }}
              />
            </div>
            <WoundTracker hp={hp} painless={painless || drugs.painless !== undefined} />
          </div>
        ) : (
          <p
            className="px-3 py-2 text-[10px] tracking-[0.1em] uppercase text-[#2a4a5a]"
            style={{ fontFamily: "'Rajdhani', sans-serif" }}
          >
            No HP data
          </p>
        )}
      </ScanPanel>

      {/* IP + Role Ability + Reputation row */}
      <div className="grid grid-cols-3 gap-2">

        {/* Improvement Points */}
        <ScanPanel>
          <SectionLabel label="IP" />
          <div className="px-3 py-2">
            <span
              className={`text-2xl font-bold tabular-nums ${canUpgrade ? 'text-[#00f0ff]' : 'text-[#a8c4d4]'}`}
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {currentIp}
            </span>
            {nextUpgrade && (
              <p
                className="text-[9px] tracking-[0.08em] text-[#3a6a80] mt-0.5 truncate"
                style={{ fontFamily: "'Rajdhani', sans-serif" }}
              >
                {nextUpgrade.cost - currentIp > 0
                  ? `${nextUpgrade.cost - currentIp} to next`
                  : 'ready to upgrade'}
              </p>
            )}
          </div>
        </ScanPanel>

        {/* Role Ability */}
        {character.role && ROLE_ABILITIES[character.role] && (() => {
          const currentRank = character.role_ability_rank ?? 0;
          const isSet = currentRank > 0; // #501: a missing rank has no price
          const upgradeCost = isSet ? roleIpCostOrNull(currentRank + 1) : null;
          const atMaxRank = isSet && upgradeCost === null;
          const canAffordRank = upgradeCost !== null && currentIp >= upgradeCost;
          return (
            <ScanPanel>
              <SectionLabel label={ROLE_ABILITIES[character.role!].name} />
              <div className="px-3 py-2 space-y-1.5">
                <div className="flex items-baseline justify-between">
                  <span
                    className="text-2xl font-bold text-[#00f0ff]"
                    style={{ fontFamily: "'JetBrains Mono', monospace" }}
                  >
                    {isSet ? currentRank : 'Not set'}
                  </span>
                  {atMaxRank ? (
                    <span
                      className="text-[9px] text-[#3a6a80] tabular-nums"
                      style={{ fontFamily: "'JetBrains Mono', monospace" }}
                    >
                      MAX
                    </span>
                  ) : isSet && (
                    <div className="flex items-center gap-1.5">
                      <span
                        className="text-[9px] text-[#3a6a80] tabular-nums"
                        style={{ fontFamily: "'JetBrains Mono', monospace" }}
                      >
                        {upgradeCost} IP
                      </span>
                      <button
                        disabled={!canAffordRank || roleUpgrading || !campaignId}
                        onClick={() => void handleUpgradeRoleAbility()}
                        className="text-[9px] px-1 py-0.5 border border-[#00f0ff]/40 text-[#00f0ff] disabled:opacity-30 disabled:cursor-not-allowed hover:bg-[#00f0ff]/10 transition-colors"
                        style={{ fontFamily: "'Rajdhani', sans-serif" }}
                        title={!canAffordRank ? `Need ${upgradeCost} IP` : `Upgrade to rank ${currentRank + 1}`}
                      >
                        {roleUpgrading ? '…' : '^'}
                      </button>
                    </div>
                  )}
                </div>
                {/* 10-segment rank bar */}
                <div className="flex gap-0.5">
                  {Array.from({ length: 10 }).map((_, i) => (
                    <div
                      key={i}
                      className="flex-1 h-1"
                      style={{ backgroundColor: i < currentRank ? '#00f0ff' : '#1a2030' }}
                    />
                  ))}
                </div>
                {currentRank < START_RANK && <StartRank rank={character.role_ability_rank} characterId={characterId} onSaved={onSaved} />}
                {roleUpgradeError && (
                  <p className="text-[9px] text-[#f03a47]" style={{ fontFamily: "'Rajdhani', sans-serif" }}>
                    {roleUpgradeError}
                  </p>
                )}
              </div>
            </ScanPanel>
          );
        })()}

        {/* Reputation */}
        <ScanPanel>
          <SectionLabel label="Reputation" />
          <div className="px-3 py-2">
            <span
              className="text-2xl font-bold text-[#a8c4d4]"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {repStatus?.base ?? '—'}
            </span>
            {repStatus?.negative && <span className="ml-2 text-xs font-mono text-danger">NEGATIVE</span>}
            {repStatus && <p className="text-xs text-[#5a8a9a] break-words">{deedText(repStatus)}</p>}
          </div>
        </ScanPanel>

      </div>

      {/* Patron (#483) */}
      {patron && (
        <ScanPanel>
          <SectionLabel label="Patron" />
          <p className="px-3 py-2 text-sm text-[#a8c4d4]">{patron}. They paid for your cyberware, and you owe them service.</p>
        </ScanPanel>
      )}

      {/* Corpo Heat */}
      <ScanPanel>
        <SectionLabel label="Corpo Heat" />
        <div className="px-3 py-2 flex gap-8">
          <div>
            <span
              className="text-[9px] tracking-[0.16em] uppercase text-[#3a5a6a] block"
              style={{ fontFamily: "'Rajdhani', sans-serif" }}
            >
              Heat Level
            </span>
            <span
              className={`text-2xl font-bold tabular-nums ${heatColor(repStatus?.corpo_heat?.level)}`}
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {repStatus?.corpo_heat?.level != null ? repStatus.corpo_heat.level.toFixed(1) : '—'}
            </span>
          </div>
          <div>
            <span
              className="text-[9px] tracking-[0.16em] uppercase text-[#3a5a6a] block"
              style={{ fontFamily: "'Rajdhani', sans-serif" }}
            >
              Tier
            </span>
            <span
              className="text-sm text-[#a8c4d4]"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {repStatus?.corpo_heat?.consequence_tier ?? '—'}
            </span>
          </div>
        </div>
      </ScanPanel>

    </div>
  );
}
