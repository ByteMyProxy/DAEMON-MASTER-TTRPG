import { useState, useMemo, useEffect } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { CyberpunkCharacter } from '@shared/types/character';
import { getSkills } from '@shared/data/GameDataLoader';
import {
  SPECIALISATION_BASES,
  buildSkillCatalogMap,
  buildSpecialisedName,
  normSkillName,
  resolveCatalogSkill,
  skillIpCostOrNull,
  specialisationPrompt,
} from '@shared/rules/improvement';
import { buildSkillRows, spendPayload } from './skillRows';
import type { SkillRow } from './skillRows';
import { useSkillText } from '../skillText';
import { useCatalogStore } from '@/state/catalogStore';
import { complianceCyberwareLookup } from '../create/compliance';
import { useInventoryRows, useInventoryVersion } from '@/lib/useInventoryRows';
import { chipGear } from '@shared/data/chipGear';
import { chipTerm } from '@shared/data/skillChip';
import { apiClient } from '@/lib/api';
import { useDrugEffects } from '@/lib/drugEffects';
import { drugTerms } from '@shared/rules/drugEffects';
import { modifierNote, sumModifiers } from '@shared/dice/modifiers';
import { useCharacterStore } from '@/state/characterStore';
import { usePlayerIpStore } from '@/state/playerIpStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { ScanPanel } from '@/components/ui/scan-panel';

interface SkillsTabProps {
  character: CyberpunkCharacter;
  /** Its inventory says which Skills are on a working Skill Chip (#550). */
  characterId?: string;
  /** The campaign this sheet belongs to, which need not be the active one (#742). Without it (a library character) nothing can be bought. */
  campaignId?: string;
}

export function SkillsTab({ character, characterId, campaignId }: SkillsTabProps) {
  // Catalog rows matched to stored skills (Skill naming rules) plus every other stored skill as its own row
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const catalogMap = useMemo(() => buildSkillCatalogMap(getSkills()), [catalogVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const catalogSkills = useMemo(() => getSkills(), [catalogVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const about = useSkillText(catalogSkills);
  const { rows } = useInventoryRows(characterId, useInventoryVersion());
  const { chips } = useMemo(() => chipGear(rows, complianceCyberwareLookup()), [rows, catalogVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const drugs = useDrugEffects(campaignId ? character : null); // #612
  const skills = useMemo(() => buildSkillRows(getSkills(), character.skills), [character.skills, catalogVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const specialisationBases = SPECIALISATION_BASES.filter((b) => catalogMap.has(normSkillName(b)));
  const [specBase, setSpecBase] = useState<string>('');
  const [specText, setSpecText] = useState('');
  const chosenBase = specialisationBases.find((b) => b === specBase) ?? specialisationBases[0] ?? '';
  const specialisedName = chosenBase ? buildSpecialisedName(chosenBase, specText, character.skills) : null;
  const specialisedCost = specialisedName ? skillIpCostOrNull(1, resolveCatalogSkill(catalogMap, specialisedName)?.mult) : null;

  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [upgrading, setUpgrading] = useState<string | null>(null);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  const currentIp = character.ip ?? 0;
  const openWindow = useWindowManagerStore((s) => s.openWindow);
  const unpriced = skills.filter((s) => s.unpriced).length;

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

  async function postSpend(key: string, body: object) {
    if (!campaignId) return;
    setUpgrading(key);
    setUpgradeError(null);
    try {
      await apiClient.post(`/api/campaigns/${encodeURIComponent(campaignId)}/ip/spend`, body);
      await useCharacterStore.getState().refreshShown(campaignId);
      await usePlayerIpStore.getState().fetchHistory(campaignId);
      return true;
    } catch (err) {
      setUpgradeError(err instanceof Error ? err.message : 'Failed to upgrade skill');
      return false;
    } finally {
      setUpgrading(null);
    }
  }

  /** #496: an older bare skill (`Science`) gets its specialty; free, the level stays. */
  async function handleName(skill: SkillRow, specialisation: string) {
    if (!campaignId) return;
    setUpgrading(skill.key);
    setUpgradeError(null);
    try {
      await apiClient.post(`/api/campaigns/${encodeURIComponent(campaignId)}/ip/name-skill`, { skill_name: skill.spendName, specialisation });
      await useCharacterStore.getState().refreshShown(campaignId);
    } catch (err) {
      setUpgradeError(err instanceof Error ? err.message : 'Failed to name the skill');
    } finally {
      setUpgrading(null);
    }
  }

  async function handleUpgradeSkill(skill: SkillRow) {
    const body = spendPayload(skill);
    if (!body) return; // max level or a bare specialisation base: never send cost: null
    await postSpend(skill.key, body);
  }

  async function handleAddSpecialised() {
    if (!specialisedName || specialisedCost === null) return;
    const ok = await postSpend('add-specialised', {
      skill_name: specialisedName,
      skill_level_from: 0,
      skill_level_to: 1,
      cost: specialisedCost,
    });
    if (ok) setSpecText('');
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
      {unpriced > 0 && (
        <div role="status" className="px-1 space-y-1 text-[10px] text-[#ffb627]" style={{ fontFamily: "'JetBrains Mono', monospace" }}>
          <p>
            {unpriced === 1 ? '1 skill is' : `${unpriced} skills are`} not in the loaded catalog, so the I.P. cost is unknown and the level cannot be raised.
            If a sourcebook lists {unpriced === 1 ? 'it' : 'them'}, import or re-extract that book.
          </p>
          <button
            type="button"
            onClick={() => openWindow('sourcebooks')}
            className="border border-[#ffb627]/60 px-2 py-0.5 hover:bg-[#ffb627]/10"
          >
            Open Sourcebooks
          </button>
        </div>
      )}
      {chips.length > 0 && (
        <p className="text-[10px] text-[#a8c4d4] px-1" style={{ fontFamily: "'JetBrains Mono', monospace" }}>
          On Skill Chips: {chips.map((c) => `${c.skill} ${c.level}`).join(', ')}
        </p>
      )}
      {specialisationBases.length > 0 && (
        <ScanPanel>
          <div className="flex items-center gap-1.5 px-3 py-1.5">
            <span
              className="text-[10px] tracking-[0.16em] uppercase text-[#5a8a9a] flex-shrink-0"
              style={{ fontFamily: "'Rajdhani', sans-serif" }}
            >
              Add specialised skill
            </span>
            <select
              value={chosenBase}
              onChange={(e) => setSpecBase(e.target.value)}
              aria-label="Specialisation base skill"
              className="text-[10px] bg-[#0d1e2e] border border-[#1a2a3a] text-[#a8c4d4] px-1 py-0.5"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {specialisationBases.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
            <input
              value={specText}
              onChange={(e) => setSpecText(e.target.value)}
              maxLength={100}
              placeholder={specialisationPrompt(chosenBase)}
              aria-label="Specialisation"
              className="flex-1 min-w-0 text-[10px] bg-[#0d1e2e] border border-[#1a2a3a] text-[#a8c4d4] px-1 py-0.5"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            />
            <span
              className="text-[9px] text-[#a8c4d4] tabular-nums w-10 text-right"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {specialisedCost !== null ? `${specialisedCost} IP` : '—'}
            </span>
            <button
              disabled={specialisedCost === null || currentIp < specialisedCost || upgrading !== null || !campaignId}
              onClick={() => void handleAddSpecialised()}
              className="text-[9px] px-1 py-0.5 border border-[#00f0ff]/40 text-[#00f0ff] disabled:opacity-20 disabled:cursor-not-allowed hover:bg-[#00f0ff]/10 transition-colors flex-shrink-0"
              style={{ fontFamily: "'Rajdhani', sans-serif" }}
              title={specialisedName === null
                ? 'Letters, digits, spaces, apostrophes and hyphens (1-100); not a skill you already have'
                : `Learn ${specialisedName} at level 1`}
            >
              {upgrading === 'add-specialised' ? '…' : '+'}
            </button>
          </div>
        </ScanPanel>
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
                  const upgradeCost = skill.cost;
                  const atMax = skillIpCostOrNull(skill.level + 1, 1) === null; // a missing price is no maximum (#629)
                  const canAfford = upgradeCost !== null && currentIp >= upgradeCost;
                  const isDouble = skill.mult === 2;
                  const isUpgrading = upgrading === skill.key;
                  const chip = chipTerm(chips, skill.name, skill.level);
                  const drug = drugTerms(drugs, skill.name);
                  const drugSum = sumModifiers(drug);
                  return (
                    <div key={skill.key} className={`px-1 -mx-1 ${skillIdx % 2 === 1 ? 'bg-[#0d1e2e]' : ''}`}>
                    <div className="flex items-center gap-2 min-h-[20px]">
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
                      {about.button(skill.name)}

                      {skill.unnamed && campaignId && (
                        <NameField
                          base={skill.spendName} held={character.skills} busy={upgrading !== null}
                          onName={(text) => void handleName(skill, text)}
                        />
                      )}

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
                      {chip && <span className="text-[9px] text-[#00f0ff]" title="Used at this level because of a Skill Chip">chip {skill.level + chip.value}</span>}
                      {drug.length > 0 && <span className="text-[9px] text-[#ffb627]" title={`Street drugs${modifierNote(drug)}`}>drug {drugSum > 0 ? '+' : ''}{drugSum}</span>}

                      {/* IP cost + upgrade button */}
                      <span
                        className="text-[9px] text-[#a8c4d4] tabular-nums w-10 text-right"
                        style={{ fontFamily: "'JetBrains Mono', monospace" }}
                      >
                        {skill.unpriced ? '?' : atMax ? 'MAX' : !skill.buyable ? '—' : `${upgradeCost} IP`}
                      </span>
                      <button
                        disabled={atMax || !skill.buyable || !canAfford || isUpgrading || !campaignId}
                        onClick={() => void handleUpgradeSkill(skill)}
                        className="text-[9px] px-1 py-0.5 border border-[#00f0ff]/40 text-[#00f0ff] disabled:opacity-20 disabled:cursor-not-allowed hover:bg-[#00f0ff]/10 transition-colors flex-shrink-0 w-5 text-center"
                        style={{ fontFamily: "'Rajdhani', sans-serif" }}
                        title={skill.unpriced ? skill.hint : atMax ? 'Max level' : !skill.buyable ? skill.hint : !canAfford ? `Need ${upgradeCost} IP` : `Upgrade to ${skill.level + 1}`}
                      >
                        {isUpgrading ? '…' : '^'}
                      </button>
                    </div>
                    {about.panel(skill.name)}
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

function NameField({ base, held, busy, onName }: { base: string; held: unknown; busy: boolean; onName: (text: string) => void }) {
  const [text, setText] = useState('');
  const name = buildSpecialisedName(base.trim(), text, held);
  return (
    <>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={100}
        placeholder={specialisationPrompt(base)}
        aria-label={`${base}: ${specialisationPrompt(base)}`}
        className="flex-1 min-w-0 text-[10px] bg-[#0d1e2e] border border-[#1a2a3a] text-[#a8c4d4] px-1 py-0.5"
        style={{ fontFamily: "'JetBrains Mono', monospace" }}
      />
      <button
        disabled={!name || busy}
        onClick={() => onName(text.trim())}
        title={name ? `Name it ${name}; the level stays` : 'Letters, digits, spaces, apostrophes and hyphens (1-100); not a skill you already have'}
        className="text-[9px] px-1 py-0.5 border border-[#00f0ff]/40 text-[#00f0ff] disabled:opacity-20 disabled:cursor-not-allowed hover:bg-[#00f0ff]/10 transition-colors flex-shrink-0"
        style={{ fontFamily: "'Rajdhani', sans-serif" }}
      >
        Name
      </button>
    </>
  );
}
