import { useState, useMemo } from 'react';
import { rollPercentileBlock, rollRawDice } from '@/lib/diceClient';
import { useDiceStore } from '@/state/diceStore';
import { useChatStore } from '@/state/chatStore';
import { isOtherCampaign } from '@/state/activeCampaign';
import { useCampaignCharacter } from '@/lib/campaignCharacter';
import { useCampaignStore } from '@/state/campaignStore';
import { apiClient } from '@/lib/api';
import { extractRollHistory } from '@/lib/rollHistorySelectors';
import type { PlayerRollBlock } from '@shared/types/chat';
import { readRoleRanks } from '@shared/rules/roleRanks';
import type { CharacterSkill } from '@shared/types/character';
import { hasRoleCheck, ROLE_ABILITIES, roleOfAbility } from '@shared/types/character';
import { withChipSkills } from '@shared/data/chipGear';
import { chipTerm } from '@shared/data/skillChip';
import { ImpactPicker } from '@/components/dice/ImpactPicker';
import { followImpact, shownImpact, useImpactDvs } from '@/lib/impact';
import { useCombatStore } from '@/state/combatStore';
import { useNpcStore } from '@/state/npcStore';
import { IMPACT_ERRORS, IMPACT_ROLE, impactLabel, impactResult, type ImpactRequest } from '@shared/rules/charismaticImpact';
import { formatModifiers, modifierNote } from '@shared/dice/modifiers';
import { getSkills } from '@shared/data/GameDataLoader';
import { buildSkillCatalogMap, resolveCatalogSkill } from '@shared/rules/improvement';
import { CPR_STATS } from '@shared/combat/combatants';
import { useCatalogStore } from '@/state/catalogStore';
import { linkedStat, statDisplay, statDisplayText } from '@/lib/statDisplay';
import { ModifierPicker } from '@/components/dice/ModifierPicker';
import { LuckSpinner } from '@/components/dice/LuckSpinner';
import { InjuryPicker } from '@/components/dice/InjuryPicker';
import { DrugNotes } from '@/components/dice/DrugNotes';
import { useDrugEffects } from '@/lib/drugEffects';
import { SkillBonusPicker } from '@/components/dice/SkillBonusPicker';
import { involvedAtFirst, involvesToSend } from '@/lib/involves';
import { openPenalties, type Involves } from '@shared/combat/injuryEffects';
import { bonusesFor, claimedNow } from '@shared/data/skillBonus';
import { luckChanged, luckToSpend, useLuckPoints, useLuckPool, withLuck } from '@/lib/luckPool';
import { roleLuckRoll } from '@shared/rules/luck';
import { EMPTY_PICKER, buildRequestTerms } from '@/lib/modifierForm';
import type { ModifierPickerState } from '@/lib/modifierForm';
import {
  ROLE_STAT_SENTINEL, diceTrayFill, diceTrayRollBody, playerRollFromServer, roleRollBody, validDv,
} from '@/lib/diceTrayRoll';
import type { ServerRollResponse } from '@/lib/diceTrayRoll';
import { ApiError } from '@/lib/api';
import { useInventoryRows, useInventoryVersion } from '@/lib/useInventoryRows';
import { inventoryBodyEffects } from '@shared/data/bodyEffects';
import { frameEffect } from '@shared/data/linearFrame';
import { useFrames } from '@/lib/frames';
import { complianceCyberwareLookup } from '@/components/character/create/compliance';

/** Fixed text: a DV that is not a whole number of 1 or more is refused, never silently dropped. */
const DV_ERROR = 'DV must be a whole number of 1 or more';

type Tab = 'roll' | 'history';

/** #742: another campaign starts with an empty tray: its own character's skills, and no roll of the old one. */
export function DiceTrayPanel() {
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id);
  return <DiceTray key={campaignId} />;
}

function DiceTray() {
  const setPendingRoll = useDiceStore((s) => s.setPendingRoll);
  const addToHistory = useDiceStore((s) => s.addToHistory);
  const sessionHistory = useDiceStore((s) => s.sessionHistory);
  const messages = useChatStore((s) => s.messages);
  const activeCampaign = useCampaignStore((s) => s.activeCampaign);
  const own = useCampaignCharacter(activeCampaign?.id);
  const activeChar = own?.character;

  const [tab, setTab] = useState<Tab>('roll');
  const [sides, setSides] = useState<6 | 10 | 100>(10);
  const [count, setCount] = useState(1);
  const [skillMode, setSkillMode] = useState(false);
  const [selectedSkillName, setSelectedSkillName] = useState('');
  const [stat, setStat] = useState('');
  // #470: the picked skill's STAT key; with a campaign the server reads that STAT itself
  const [statName, setStatName] = useState('');
  const [lastBaseStat, setLastBaseStat] = useState<number | null>(null);
  const [skill, setSkill] = useState('');
  const [picker, setPicker] = useState<ModifierPickerState>(EMPTY_PICKER);
  const [luck, setLuck] = useLuckPoints(activeCampaign?.id);
  const [dv, setDv] = useState('');
  const [impactOf, setImpactOf] = useState<ImpactRequest>({ act: 'win', audience: 'single' }); // #504
  const [label, setLabel] = useState('');
  const [lastRoll, setLastRoll] = useState<PlayerRollBlock | null>(null);
  const [sentToChat, setSentToChat] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Session history takes priority (in-memory, current page load).
  // After reload, falls back to rolls found in chat message fences (SQLite-persisted).
  const chatHistory = useMemo(() => extractRollHistory(messages), [messages]);
  const rollHistory = sessionHistory.length > 0 ? sessionHistory : chatHistory;

  // #471: linked STAT lookup (catalog row first), memoised on the catalog snapshot
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const skillCatalogMap = useMemo(() => buildSkillCatalogMap(getSkills()), [catalogVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  // Build skill list with role ability prepended as a synthetic entry
  // #487: BODY with the working implants and a Linear Frame (#610), which moves no stored value
  const { rows: inventoryRows } = useInventoryRows(own?.characterId, `${activeChar?.death_save} ${useInventoryVersion()}`);
  const [frame] = useFrames(own?.characterId, inventoryRows); // #610
  const bodyEffects = useMemo(
    () => [...inventoryBodyEffects(inventoryRows, complianceCyberwareLookup()).working, ...frameEffect(frame)],
    [inventoryRows, catalogVersion, frame], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const drugs = useDrugEffects(own?.character); // #612

  const augmentedSkills = useMemo<CharacterSkill[]>(() => {
    // #550: a Skill only on a chip is on no sheet
    const base = withChipSkills(activeChar?.skills ?? [], own?.skillChips ?? [], (name) => ({
      name, level: 0, stat: resolveCatalogSkill(skillCatalogMap, name)?.stat ?? '',
    })).sort((a, b) => a.name.localeCompare(b.name));
    // Role abilities roll as 1d10 + Rank only — no stat added.
    // Use a sentinel stat key so the stat lookup returns undefined → 0.
    // #501: only the abilities with such a roll; #503: of every Role the character has
    const abilities = readRoleRanks(activeChar).filter((r) => hasRoleCheck(r.role)).reverse()
      .map((r): CharacterSkill => ({ name: ROLE_ABILITIES[r.role].name, stat: ROLE_STAT_SENTINEL, level: r.gains.length }));
    return [...abilities, ...base];
  }, [activeChar, own?.skillChips, skillCatalogMap]);

  // #652: a role ability is 1d10 + rank with no STAT; #494: only a check of the campaign's character takes Luck
  const isRole = statName === ROLE_STAT_SENTINEL;
  const abilityRole = isRole ? roleOfAbility(selectedSkillName) : undefined;
  // #504: what Charismatic Impact is for; the audience gives the DV
  const npcs = useNpcStore((s) => s.npcs);
  const impact = abilityRole === IMPACT_ROLE && activeCampaign?.id ? shownImpact(impactOf, npcs) : undefined;
  const impactDvs = useImpactDvs();
  const inFight = useCombatStore((s) => s.encounter !== null);
  const serverStat = !!activeCampaign?.id && CPR_STATS.some((s) => s === statName);
  // #549: what the character's cyberware adds to the picked Skill
  const skillBonuses = serverStat ? bonusesFor(own?.skillBonuses ?? [], selectedSkillName) : [];
  const chip = serverStat ? chipTerm(own?.skillChips ?? [], selectedSkillName, Number(skill) || 0) : null;
  const [claimed, setClaimed] = useState<string[]>([]);
  // #532: the Critical Injuries that only count for some checks; what was ticked belongs to one Skill
  const open = serverStat || (isRole && activeCampaign?.id) ? openPenalties(activeChar?.critical_injuries, selectedSkillName) : [];
  const [involved, setInvolved] = useState<{ of: string | undefined; ticked: Involves[] } | null>(null);
  const ticked = involved?.of === selectedSkillName ? involved.ticked : null;
  const pool = useLuckPool(activeCampaign?.id);
  const luckPool = pool && (isRole ? roleLuckRoll(abilityRole) !== null : serverStat) ? pool : null;

  async function handleRoll() {
    setError(null);
    setSentToChat(false);
    setLastBaseStat(null);

    if (skillMode) {
      const statN = parseInt(stat, 10);
      const skillN = parseInt(skill, 10);
      const dvText = impact && impactDvs ? '' : dv.trim();
      const dvN = dvText ? Number(dvText) : undefined;
      if (dvN !== undefined && !validDv(dvN)) { setError(DV_ERROR); return; }

      if (isNaN(skillN) || skillN < 0 || skillN > 10) { setError('Skill must be 0–10'); return; }
      // #468: named terms, validated by the same rule as the server
      const built = buildRequestTerms(picker.selected, picker.manual);
      if (!built.ok) { setError(built.error); return; }

      const named = label.trim();
      const rollLabel = impact && (!named || named === selectedSkillName) ? impactLabel(impact) : named || 'Skill Check';

      // #471: every check rolls on the server; a campaign check names its STAT (wound term, armor, Humanity).
      // #652: a role ability is 1d10 + rank with no STAT; the campaign still adds the wound term.
      if (!isRole && !serverStat && (isNaN(statN) || statN < 0 || statN > 10)) { setError('Stat must be 1–10'); return; }
      const spend = luckToSpend(luck, luckPool);
      const campaignId = activeCampaign?.id;
      setLoading(true);
      try {
        const resp = await apiClient.post<ServerRollResponse>('/api/game/roll', withLuck(isRole
          ? roleRollBody({ campaignId: activeCampaign?.id, role: abilityRole, rank: skillN, dv: dvN, terms: built.terms, impact, involves: involvesToSend(open, ticked, undefined) })
          : diceTrayRollBody({
            campaignId: activeCampaign?.id, statName, stat: statN, skill: skillN, dv: dvN, terms: built.terms,
            skillName: selectedSkillName, cyberware: claimedNow(skillBonuses, claimed), involves: involvesToSend(open, ticked, undefined),
          }), spend));
        if (campaignId && isOtherCampaign(campaignId)) return;
        // #470: the chat block shows the STAT the server rolled (armor penalty / Humanity applied), never the typed one
        const { block, baseStat } = playerRollFromServer(resp, rollLabel, skillN, dvN);
        setLastBaseStat(baseStat ?? null);
        setLastRoll(block);
        addToHistory(block);
        if (campaignId) followImpact(campaignId, resp.impact);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Roll failed');
      } finally {
        setLoading(false);
        setClaimed([]);
        if (campaignId && spend > 0) {
          setLuck(0);
          luckChanged(campaignId);
        }
      }
    } else if (sides === 100) {
      // #471: percentile (tens + ones d10, 00 reads 100)
      const pctRoll = rollPercentileBlock(label.trim() || 'd100');
      setLastRoll(pctRoll);
      addToHistory(pctRoll);
    } else {
      const rollLabel = label.trim() || `${count}d${sides}`;
      const rawRoll = rollRawDice(rollLabel, count, sides);
      setLastRoll(rawRoll);
      addToHistory(rawRoll);
    }
  }

  function handleSendToChat() {
    if (!lastRoll) return;
    setPendingRoll(lastRoll);
    setSentToChat(true);
  }

  return (
    <div className="h-full flex flex-col font-mono text-xs">
      {/* Tab bar */}
      <div className="flex border-b border-neon-green/20 shrink-0">
        <button
          onClick={() => setTab('roll')}
          className={`flex-1 py-2 text-[11px] uppercase tracking-widest transition-colors ${
            tab === 'roll'
              ? 'text-neon-green border-b-2 border-neon-green'
              : 'text-text-muted hover:text-text'
          }`}
        >
          Roll
        </button>
        <button
          onClick={() => setTab('history')}
          className={`flex-1 py-2 text-[11px] uppercase tracking-widest transition-colors ${
            tab === 'history'
              ? 'text-neon-green border-b-2 border-neon-green'
              : 'text-text-muted hover:text-text'
          }`}
        >
          History {rollHistory.length > 0 && `(${rollHistory.length})`}
        </button>
      </div>

      {/* Roll tab */}
      {tab === 'roll' && (
        <div className="p-3 space-y-3 overflow-y-auto">
          {/* Skill check toggle */}
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={skillMode}
              onChange={(e) => { setSkillMode(e.target.checked); if (!e.target.checked) { setSelectedSkillName(''); setStat(''); setStatName(''); setSkill(''); } }}
              className="accent-neon-green"
            />
            <span className="text-text-muted">Skill Check</span>
          </label>

          {/* Label */}
          <div>
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={skillMode ? 'Skill name (optional)' : 'Label (optional)'}
              maxLength={80}
              className="w-full bg-void border border-border px-2 py-1 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-neon-green/50"
            />
          </div>

          {skillMode ? (
            /* Skill check fields */
            <div className="space-y-2">
              {augmentedSkills.length > 0 ? (
                <>
                  {/* Skill dropdown — auto-fills stat + skill from character sheet.
                      Role ability is prepended as the first entry. */}
                  <div>
                    <div className="text-text-muted mb-0.5">Skill</div>
                    <select
                      value={selectedSkillName}
                      onChange={(e) => {
                        const name = e.target.value;
                        setSelectedSkillName(name);
                        setClaimed([]);
                        if (name) {
                          const entry = augmentedSkills.find((s) => s.name === name);
                          if (entry) {
                            // #471: role entries fill STAT 0; others the linked STAT, EMP lowered by Humanity
                            const fill = diceTrayFill(entry, activeChar, skillCatalogMap, bodyEffects, drugs.stats);
                            setSkill(fill.skill);
                            setStat(fill.stat);
                            setStatName(fill.statName);
                            if (!label.trim() || label === selectedSkillName) setLabel(name);
                          }
                        } else {
                          setStat('');
                          setStatName('');
                          setSkill('');
                        }
                      }}
                      className="w-full bg-void border border-border px-2 py-1 text-xs text-text-primary focus:outline-none focus:border-neon-green/50"
                    >
                      <option value="">Select skill…</option>
                      {augmentedSkills.map((s) => {
                          const isRoleAbility = s.stat === ROLE_STAT_SENTINEL;
                          const linked = isRoleAbility ? undefined : linkedStat(s, skillCatalogMap);
                          const statText = linked === undefined
                            ? '?'
                            : statDisplayText(statDisplay(linked, activeChar?.stats?.[linked], { armorPenalty: 0, humanity: activeChar?.humanity, body: bodyEffects, drugs: drugs.stats }));
                          const label = isRoleAbility
                            ? `★ ${s.name} (Rank ${s.level})`
                            : `${s.name} (${linked ?? s.stat}: ${statText} / Lvl ${s.level})`;
                          return (
                            <option key={s.name} value={s.name}>
                              {label}
                            </option>
                          );
                        })}
                    </select>
                  </div>
                  {selectedSkillName && skill !== '' && (
                    <div className="text-[11px] text-text-muted flex gap-4">
                      {stat !== '0' && (
                        <span>Stat: <span className="text-text-primary">{stat}</span></span>
                      )}
                      <span>{stat !== '0' ? 'Skill lvl' : 'Rank'}: <span className="text-text-primary">{skill}</span></span>
                    </div>
                  )}
                </>
              ) : null}
              {!selectedSkillName && (
                /* Hand-typed check: no skill picked (or no character loaded) */
                <div className="grid grid-cols-2 gap-2">
                  {activeCampaign?.id && (
                    <div className="col-span-2">
                      <div className="text-text-muted mb-0.5">STAT (read by the server)</div>
                      <select
                        value={CPR_STATS.some((c) => c === statName) ? statName : ''}
                        onChange={(e) => setStatName(e.target.value)}
                        className="w-full bg-void border border-border px-2 py-1 text-xs text-text-primary focus:outline-none focus:border-neon-green/50"
                      >
                        <option value="">None (use the typed STAT)</option>
                        {CPR_STATS.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                  )}
                  <div>
                    <div className="text-text-muted mb-0.5">Stat (1–10)</div>
                    <input
                      value={stat}
                      onChange={(e) => setStat(e.target.value)}
                      placeholder="6"
                      className="w-full bg-void border border-border px-2 py-1 text-xs text-text-primary focus:outline-none focus:border-neon-green/50"
                    />
                  </div>
                  <div>
                    <div className="text-text-muted mb-0.5">Skill (0–10)</div>
                    <input
                      value={skill}
                      onChange={(e) => setSkill(e.target.value)}
                      placeholder="4"
                      className="w-full bg-void border border-border px-2 py-1 text-xs text-text-primary focus:outline-none focus:border-neon-green/50"
                    />
                  </div>
                </div>
              )}
              {impact && <ImpactPicker value={impact} onChange={setImpactOf} dvs={impactDvs} npcs={npcs} disabled={loading} />}
              {impact && inFight && <p className="text-danger text-xs">{IMPACT_ERRORS.IN_FIGHT}</p>}
              {/* Modifiers (#468); the DV too, but for the one the audience gives */}
              <ModifierPicker state={picker} onChange={setPicker} />
              {chip && <div className="text-xs text-text-muted">{modifierNote([chip]).trim()}</div>}
              {serverStat && <DrugNotes effects={drugs} skill={selectedSkillName} stat={statName} />}
              <SkillBonusPicker bonuses={skillBonuses} claimed={claimed} onChange={setClaimed} disabled={loading} />
              <InjuryPicker open={open} ticked={ticked ?? involvedAtFirst(undefined)} onChange={(t) => setInvolved({ of: selectedSkillName, ticked: t })} disabled={loading} />
              <LuckSpinner pool={luckPool} points={luck} onChange={setLuck} disabled={loading} />
              {!(impact && impactDvs) && <div className="grid grid-cols-2 gap-2">
                <div>
                  <div className="text-text-muted mb-0.5">DV (optional)</div>
                  <input
                    value={dv}
                    onChange={(e) => setDv(e.target.value)}
                    placeholder="15"
                    className="w-full bg-void border border-border px-2 py-1 text-xs text-text-primary focus:outline-none focus:border-neon-green/50"
                  />
                </div>
              </div>}
            </div>
          ) : (
            /* Raw dice fields */
            <div className="space-y-2">
              <div className="flex gap-2">
                <button
                  onClick={() => setSides(10)}
                  className={`flex-1 py-1 border transition-colors ${
                    sides === 10
                      ? 'border-neon-green text-neon-green'
                      : 'border-border text-text-muted hover:border-neon-green/50'
                  }`}
                >
                  d10
                </button>
                <button
                  onClick={() => setSides(6)}
                  className={`flex-1 py-1 border transition-colors ${
                    sides === 6
                      ? 'border-neon-green text-neon-green'
                      : 'border-border text-text-muted hover:border-neon-green/50'
                  }`}
                >
                  d6
                </button>
                <button
                  onClick={() => { setSides(100); setCount(1); }}
                  className={`flex-1 py-1 border transition-colors ${
                    sides === 100
                      ? 'border-neon-green text-neon-green'
                      : 'border-border text-text-muted hover:border-neon-green/50'
                  }`}
                >
                  d100
                </button>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-text-muted">Count:</span>
                <button
                  onClick={() => setCount(Math.max(1, count - 1))}
                  disabled={sides === 100}
                  className="w-6 h-6 border border-border text-text-muted hover:text-text hover:border-neon-green/50 flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  −
                </button>
                <span className="w-6 text-center">{count}</span>
                <button
                  onClick={() => setCount(Math.min(10, count + 1))}
                  disabled={sides === 100}
                  className="w-6 h-6 border border-border text-text-muted hover:text-text hover:border-neon-green/50 flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  +
                </button>
              </div>
            </div>
          )}

          {error && <p className="text-danger text-xs">{error}</p>}

          {/* Roll button */}
          <button
            onClick={() => void handleRoll()}
            disabled={loading || (skillMode && impact !== undefined && inFight)}
            className="w-full py-1.5 border border-neon-green/50 text-neon-green hover:bg-neon-green/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {loading ? 'Rolling…' : skillMode ? 'Roll Skill Check' : sides === 100 ? 'Roll d100' : `Roll ${count}d${sides}`}
          </button>

          {/* Result */}
          {lastRoll && (
            <div className="border border-neon-green/20 bg-void p-2 space-y-1">
              <div className="text-neon-green/80">{lastRoll.expression}</div>
              {lastBaseStat !== null && (
                <div className="text-text-muted">Stat {lastRoll.stat} (base {lastBaseStat}, armor or Humanity applied by the server)</div>
              )}
              {lastRoll.modifiers && lastRoll.modifiers.length > 0 && (
                <div className="text-text-muted">{formatModifiers(lastRoll.modifiers)}</div>
              )}
              <div className="text-sm font-semibold text-text-primary">
                Total: {lastRoll.total}
              </div>
              {lastRoll.dv !== undefined && (
                <div className={lastRoll.hit ? 'text-neon-green' : 'text-danger'}>
                  vs DV {lastRoll.dv} — {lastRoll.hit ? 'HIT' : 'MISS'}
                </div>
              )}
              {lastRoll.impact && <div className="text-text-primary">{impactResult(lastRoll.impact, lastRoll.hit === true)}</div>}
              {lastRoll.crit && (
                <div className="text-warning animate-pulse">
                  [CRITICAL{lastRoll.explodingD10 !== undefined ? ` +${lastRoll.explodingD10}` : ''}]
                </div>
              )}
              {lastRoll.fumble && (
                <div className="text-danger">
                  [FUMBLE{lastRoll.penaltyD10 !== undefined ? ` −${lastRoll.penaltyD10}` : ''}]
                </div>
              )}
              <button
                onClick={handleSendToChat}
                disabled={sentToChat}
                className="w-full mt-1 py-1 border border-neon-green/30 text-neon-green/70 hover:bg-neon-green/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                {sentToChat ? '✓ Added to Chat' : 'Send to Chat'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* History tab */}
      {tab === 'history' && (
        <div className="p-2 flex-1 overflow-y-auto space-y-1">
          {rollHistory.length === 0 ? (
            <p className="text-text-muted text-xs italic p-2">No rolls this session.</p>
          ) : (
            [...rollHistory].reverse().map((entry) => (
              <div
                key={entry.messageId}
                className="border border-neon-green/15 bg-void p-2 space-y-0.5"
              >
                <div className="flex items-center justify-between">
                  <span className="text-neon-green/80 text-xs">{entry.label}</span>
                  <span className="text-text-muted text-[10px]">
                    {new Date(entry.timestamp).toLocaleTimeString(undefined, {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <div className="text-text-primary text-sm font-semibold">
                  {entry.total}
                  {entry.opposed && ` vs ${entry.opposed.total}`}
                  {(entry.dv !== undefined || entry.opposed) && (
                    <span className={`ml-1 text-xs ${entry.hit ? 'text-neon-green' : 'text-danger'}`}>
                      {entry.opposed ? (entry.hit ? 'WON' : 'LOST') : entry.hit ? 'HIT' : 'MISS'}
                    </span>
                  )}
                  {entry.crit && (
                    <span className="ml-1 text-xs text-warning">
                      CRIT{entry.explodingD10 !== undefined ? ` +${entry.explodingD10}` : ''}
                    </span>
                  )}
                  {entry.fumble && (
                    <span className="ml-1 text-xs text-danger">
                      FUMBLE{entry.penaltyD10 !== undefined ? ` −${entry.penaltyD10}` : ''}
                    </span>
                  )}
                </div>
                <div className="text-text-muted text-[10px]">{entry.expression}</div>
                {entry.modifiers && entry.modifiers.length > 0 && (
                  <div className="text-text-muted text-[10px]">{formatModifiers(entry.modifiers)}</div>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
