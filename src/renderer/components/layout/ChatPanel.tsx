import { useEffect, useMemo, useRef, useState, useCallback, KeyboardEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { GM_MARKDOWN_COMPONENTS, PLAYER_MARKDOWN_COMPONENTS, gmTransformLinkUri } from '@/lib/markdownComponents';
import { getEntityCandidates, getMissionCandidates, getWorldCandidates, tokenizeWithWorld } from '@/lib/entityTokenizer';
import { MessageSquare, ThumbsUp, ThumbsDown, RotateCcw, Send, Plus, History, Pencil, Check, X, CornerDownLeft, ListTree, TrendingUp } from 'lucide-react';
import { useChatStore } from '@/state/chatStore';
import { useGMContextStore } from '@/state/gmContextStore';
import { useCampaignStore } from '@/state/campaignStore';
import { restoredSince, useRestoreRevisionStore } from '@/state/restoreRevisionStore';
import { useSessionStore } from '@/state/sessionStore';
import { useCombatStore } from '@/state/combatStore';
import { useCharacterStore } from '@/state/characterStore';
import { nightMarketChanged } from '@/lib/nightMarket';
import { refreshInventoryOf, useInventoryStore } from '@/state/inventoryStore';
import { isOtherCampaign } from '@/state/activeCampaign';
import { useBeatChartStore } from '@/state/beatChartStore';
import { useReputationStore } from '@/state/reputationStore';
import { useIntelRevisionStore } from '@/state/intelRevisionStore';
import { useNpcStore } from '@/state/npcStore';
import { useMissionStore } from '@/state/missionStore';
import { usePlaceStore } from '@/state/placeStore';
import { useStreetEncounterStore } from '@/state/streetEncounterStore';
import { useWorldStore } from '@/state/worldStore';
import { apiClient, createNpc, updateNpc, addNpcInteraction, addNpcRelation, createIntel, attributeIntel } from '@/lib/api';
import {
  isValidMechanicsBlock,
  mechanicsDispatcher,
  parsePlayerRollFence,
  stripPlayerRollFence,
  parseRollRequestFence,
  stripRollRequestFence,
  stripNetrunActionFence,
  stripDiveLogFence,
  stripLootLogFence,
  stripNpcMentionFence,
  parseAllNpcUpdateFences,
  stripNpcUpdateFence,
  parseAllGenerateArchitectureFences,
  stripGenerateArchitectureFence,
  parseAllIpMomentFences,
  stripIpMomentFences,
  parseSessionOutcomeFence,
  stripSessionOutcomeFence,
  parseAllSessionBeatFences,
  stripSessionBeatFences,
  parseBeatAdvanceFence,
  stripBeatAdvanceFences,
  parseMissionFences,
  stripMissionFences,
  stripOfferFences,
} from '@/lib/mechanicsDispatcher';
import type { NpcMentionFencePayload } from '@/lib/mechanicsDispatcher';
import { dispatchCommittedMessage, dispatchedMessageIds, NETRUN_KEYWORDS } from '@/lib/chatDispatch';
import { applyGmCombat, logGmCombat, GM_COMBAT_ERRORS } from '@/lib/gmCombat';
import type { GmCombatOutcome } from '@/lib/gmCombat';
import { GM_DAYS_MAX } from '@shared/rules/calendar';
import { applyGmReputation, awardLabel, isAward, isGmReputation } from '@/lib/gmReputation';
import { applyGmFacedowns, facedownLabel, isGmFacedown } from '@/lib/gmFacedown';
import { applyGmHazards, hazardLabel, isGmHazard } from '@/lib/gmHazards';
import { applyGmGrant, grantLabel, isGrant } from '@/lib/gmGrant';
import { applyGmPlace, isGmPlace, placeLabel } from '@/lib/gmPlace';
import { applyGmEncounter } from '@/lib/gmEncounter';
import { readEncounterFence } from '@shared/combat/encounterRoll';
import { followImpact, useImpactDvs } from '@/lib/impact';
import { ACT_TEXT, AUDIENCE_TEXT } from '@shared/rules/charismaticImpact';
import { rollPercentileBlock, rollRawDice, serializePlayerRoll } from '@/lib/diceClient';
import { LuckSpinner } from '@/components/dice/LuckSpinner';
import { InjuryPicker } from '@/components/dice/InjuryPicker';
import { DrugNotes } from '@/components/dice/DrugNotes';
import { linkedStat } from '@/lib/statDisplay';
import { useDrugEffects } from '@/lib/drugEffects';
import { NO_DRUG_EFFECTS, type DrugEffects } from '@shared/rules/drugEffects';
import { SkillBonusPicker } from '@/components/dice/SkillBonusPicker';
import { involvedAtFirst, involvesToSend } from '@/lib/involves';
import { openPenalties, type Involves } from '@shared/combat/injuryEffects';
import type { ActiveCriticalInjury } from '@shared/types/character';
import { bonusesFor, claimedNow } from '@shared/data/skillBonus';
import type { SkillBonusView } from '@shared/data/skillBonus';
import { characterChanged, readCampaignCharacter, timePassed, useCampaignCharacter } from '@/lib/campaignCharacter';
import { luckChanged, luckToSpend, takesLuck, useLuckPoolOf, withLuck } from '@/lib/luckPool';
import type { LuckPool } from '@/lib/luckPool';
import { isDeathSave, opposedOf, planRollNow, rollNowBody, shouldApplyRollAnswer, gmStatNote, ROLL_NOW_ERRORS } from '@/lib/rollNow';
import type { RollNowPlan } from '@/lib/rollNow';
import { playerRollFromServer } from '@/lib/diceTrayRoll';
import type { ServerRollResponse } from '@/lib/diceTrayRoll';
import { ApiError } from '@/lib/api';
import { useCatalogStore } from '@/state/catalogStore';
import { getSkills } from '@shared/data/GameDataLoader';
import { buildSkillCatalogMap } from '@shared/rules/improvement';
import { checkAgainstDV } from '@shared/dice/index.js';
import { useDiceStore } from '@/state/diceStore';
import { dispatchNetrunAction, useNetrunningStore } from '@/state/netrunningStore';
import { architectureFollowUp } from '@/state/netrunErrors';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { CHAT_REMINDER, chatReminderVisible } from '@/components/onboarding/featureGate';
import { PlayerMechanicsCard } from '@/components/layout/PlayerMechanicsCard';
import { SessionHistoryDrawer } from './SessionHistoryDrawer';
import { HarvestPanel } from './HarvestPanel';
import { NightMarketDoor } from './NightMarketDoor';
import { ServiceButton } from './ServiceButton';
import { FacedownButton } from './FacedownButton';
import { SaleOfferButton } from './SaleOfferButton';
import { HumanityLossButton } from './HumanityLossButton';
import { GmControlNotice, useGmControlled } from '@/components/character/GmControl';
import { readFacedownCall } from '@shared/combat/facedown';
import { readHarvestFence } from '@shared/rules/harvest';
import { readMarketOffer } from '@shared/rules/nightMarket';
import { readServiceOffer } from '@shared/rules/services';
import { readSaleOffer } from '@shared/rules/selling';
import { readHumanityLossFence } from '@shared/rules/trauma';
import type { ChatMessage, MechanicsBlock, PlayerRollBlock, RollRequestBlock } from '@shared/types/chat';
import { withoutComments } from '@shared/utils/chatFence';
import { usePlayerIpStore } from '@/state/playerIpStore';

// A3: Module-scope Set deduplicates NPC auto-creates per campaign (`<campaign id>:<name>`) within a session.
// Clears on page refresh (module reload), matching the correct session boundary.
const autoCreatedNpcMentions = new Set<string>();

// ── MechanicsCard ──────────────────────────────────────────────────────────

const OUTCOME_PREFIX: Readonly<Record<GmCombatOutcome['kind'], string>> = { applied: 'Applied: ', refused: 'Refused: ', note: '' };

function Outcomes({ outcomes }: { outcomes: GmCombatOutcome[] }) {
  return (
    <div className="mt-1 text-xs">
      {outcomes.map((o, i) => (
        <span key={i} className={`block text-xs ${o.kind === 'refused' ? 'text-red-400' : o.kind === 'applied' ? 'text-neon-cyan' : 'text-text-muted'}`}>
          {OUTCOME_PREFIX[o.kind]}{o.text}
        </span>
      ))}
    </div>
  );
}

/** #638: what the app rolled on an encounter table. The text is the book's, so it is shown as it is and never read as Markdown. */
function EncounterMessage({ message }: { message: ChatMessage }) {
  const undone = message.metadata?.undone === true;
  return (
    <div className={`mb-3 border border-warning/40 bg-void px-3 py-2 ${undone ? 'opacity-60' : ''}`}>
      {undone && <p className="mb-1 text-xs text-text-muted">Turn undone: this did not happen</p>}
      <p className="whitespace-pre-line break-words font-mono text-xs text-text-primary">{message.content}</p>
    </div>
  );
}

function MechanicsCard({ block, outcomes }: { block: MechanicsBlock; outcomes?: GmCombatOutcome[] }) {
  // #472: combat changes show their own per-change outcome; the static badge is for non-combat mutations only
  // A message of another campaign applied nothing (#472), so it gets no Applied badge either
  const nonCombat = (block.state_mutations ?? []).some((m) => !m.field.toLowerCase().startsWith('combat.') && !isGrant(m) && !isGmReputation(m) && !isGmFacedown(m) && !isGmPlace(m))
    && !(outcomes ?? []).some((o) => o.text === GM_COMBAT_ERRORS.NO_CAMPAIGN);
  return (
    <div className="mt-2 border border-neon-cyan/30 bg-void p-2 text-xs font-mono text-text-muted">
      <div className="flex items-center justify-between mb-1">
        <span className="text-neon-cyan text-xs font-bold tracking-wider">MECHANICS</span>
        {nonCombat && (
          <span className="px-2 py-0.5 text-xs border border-text-muted text-text-muted">
            Applied
          </span>
        )}
      </div>
      {block.roll && (
        <div className="mb-1">
          <span className="text-text-muted">Roll: </span>
          <span className={block.roll.result === 'HIT' || block.roll.result === 'CRITICAL' ? 'text-neon-cyan' : 'text-red-400'}>
            {block.roll.skill} {block.roll.base} vs DV {block.roll.dv} → {block.roll.result}
          </span>
        </div>
      )}
      {block.damage && (
        <div className="mb-1">
          <span className="text-text-muted">Damage: </span>
          <span className="text-red-400">{block.damage.amount} to {block.damage.location}</span>
          {typeof block.damage.armor_remaining === 'number' && (
            <span className="text-text-muted"> (SP remaining: {block.damage.armor_remaining})</span>
          )}
        </div>
      )}
      {block.state_mutations && block.state_mutations.length > 0 && (
        <div>
          <span className="text-text-muted">Mutations: </span>
          {block.state_mutations.map((m, i) => (
            <span key={i} className="block text-xs pl-2">
              {m.field}: {isGrant(m) ? grantLabel(m) : isAward(m) ? awardLabel(m) : isGmFacedown(m) ? facedownLabel(m) : isGmHazard(m) ? hazardLabel(m) : isGmPlace(m) ? placeLabel(m) : m.delta !== undefined ? (m.delta >= 0 ? `+${m.delta}` : m.delta) : String(m.value)}
            </span>
          ))}
        </div>
      )}
      {outcomes && outcomes.length > 0 && <Outcomes outcomes={outcomes} />}
    </div>
  );
}

// ── MessageBubble ──────────────────────────────────────────────────────────

function MessageBubble({
  message,
  campaignId,
  onFeedback,
  onRollRequest,
  luck: pool = null,
  skillBonuses = [],
  drugs = NO_DRUG_EFFECTS,
  statOf,
  injuries,
  rollDisabled = false,
  combatOutcomes,
  newest = false,
}: {
  message: ChatMessage;
  /** #557: the last message of the session that is played now; only that one can cost Humanity. */
  newest?: boolean;
  /** #472: outcomes of this message's GM combat changes (only for messages dispatched in this page session). */
  combatOutcomes?: GmCombatOutcome[];
  campaignId: string;
  onFeedback: (messageId: string, type: 'up' | 'down' | 'regen') => void;
  onRollRequest?: (request: RollRequestBlock, luck: number, cyberware: string[], involves: Involves[] | undefined) => void;
  /** The Luck the player can put into a check (#494). */
  luck?: LuckPool | null;
  /** What the character's cyberware adds to Skills (#549). */
  skillBonuses?: readonly SkillBonusView[];
  /** #612: what street drugs do to the character, and the linked STAT of a Skill. */
  drugs?: DrugEffects;
  statOf?: (skill: string) => string | undefined;
  /** #532: the character's Critical Injuries. */
  injuries?: readonly ActiveCriticalInjury[];
  /** #471: a Roll Now is in flight. */
  rollDisabled?: boolean;
}) {
  const isPlayer = message.role === 'player';
  const fullContent = message.content;

  const rawMechanics = !isPlayer ? mechanicsDispatcher.parseFence(fullContent) : null;
  const mechanics = isValidMechanicsBlock(rawMechanics) ? rawMechanics : null; // the model's block can have any shape
  const playerRollBlock = isPlayer ? parsePlayerRollFence(fullContent) : null;
  const undone = message.metadata?.undone === true; // #789: still to be read, nothing in it can be used
  const rollRequest = !isPlayer && !undone ? parseRollRequestFence(fullContent) : null;
  const [luck, setLuck] = useState(0);
  const [claimed, setClaimed] = useState<string[]>([]);
  const bonuses = rollRequest?.dice === '1d10' && rollRequest.skill ? bonusesFor(skillBonuses, rollRequest.skill) : [];
  const [involved, setInvolved] = useState<Involves[] | null>(null);
  const open = rollRequest?.dice === '1d10' && !isDeathSave(rollRequest) ? openPenalties(injuries, rollRequest.skill) : [];
  const luckPool = rollRequest && pool && takesLuck(rollRequest) ? pool : null;
  const impactDvs = useImpactDvs();
  const impact = rollRequest?.impact; // #504
  const rollAgainst = rollRequest && !impact ? opposedOf(rollRequest) : undefined;
  const rollDv = impact ? impactDvs?.[impact.audience].dv ?? rollRequest?.dv : rollRequest?.dv;
  const hasGenArchFence = !isPlayer && /<!--GENERATE_ARCHITECTURE/.test(fullContent);
  const genArchPayload = hasGenArchFence ? (parseAllGenerateArchitectureFences(fullContent)[0] ?? null) : null;

  let displayText = rawMechanics ? mechanicsDispatcher.stripFence(fullContent) : fullContent;
  if (playerRollBlock) displayText = stripPlayerRollFence(displayText);
  if (!isPlayer) displayText = stripRollRequestFence(displayText);
  if (!isPlayer) displayText = stripNetrunActionFence(displayText);
  if (!isPlayer) displayText = stripDiveLogFence(displayText);
  if (!isPlayer) displayText = stripLootLogFence(displayText);
  if (!isPlayer) displayText = stripNpcMentionFence(displayText);
  if (!isPlayer) displayText = stripNpcUpdateFence(displayText);
  if (!isPlayer) displayText = stripGenerateArchitectureFence(displayText);
  if (!isPlayer) displayText = stripIpMomentFences(displayText);
  if (!isPlayer) displayText = stripSessionOutcomeFence(displayText);
  if (!isPlayer) displayText = stripSessionBeatFences(displayText);
  if (!isPlayer) displayText = stripMissionFences(stripBeatAdvanceFences(displayText));
  const humanityEvent = isPlayer || undone ? null : readHumanityLossFence(fullContent);
  const harvest = isPlayer || undone ? null : readHarvestFence(fullContent);
  const marketOffer = isPlayer || undone ? null : readMarketOffer(fullContent);
  const serviceOffer = isPlayer || undone ? null : readServiceOffer(fullContent);
  const saleOffer = useMemo(() => (isPlayer || undone ? null : readSaleOffer(fullContent)), [isPlayer, undone, fullContent]);
  const facedownCall = isPlayer || undone ? null : readFacedownCall(fullContent);
  const streetAct = isPlayer ? null : readEncounterFence(fullContent);
  if (!isPlayer) displayText = stripOfferFences(displayText);

  // Re-run candidates when NPC store changes (auto-creates add NPCs mid-session)
  const npcCount = useNpcStore((s) => s.npcs.length);
  const candidates = useMemo(
    () => (!isPlayer ? getEntityCandidates() : []),
    [isPlayer, npcCount]
  );
  const worldNames = useWorldStore((s) => s.entities);
  const jobs = useMissionStore((s) => s.board?.under_way);
  const world = useMemo(() => (!isPlayer ? [...getMissionCandidates(), ...getWorldCandidates()] : []), [isPlayer, worldNames, jobs]);
  const tokens = useMemo(
    () => (!isPlayer ? tokenizeWithWorld(displayText, candidates, world) : null),
    [displayText, isPlayer, candidates, world]
  );

  // Extract RAG citations from metadata
  const citations = message.metadata?.retrieval?.chunks
    ?.filter((c) => c.score > 0.5)
    .slice(0, 3) ?? [];

  return (
    <div className={`flex ${isPlayer ? 'justify-end' : 'justify-start'} mb-3 ${undone ? 'opacity-60' : ''}`}>
      <div className={`${isPlayer ? 'max-w-[85%] items-end' : 'w-full items-start'} flex flex-col`}>
        {undone && <span className="mb-1 text-xs text-text-muted">Turn undone: this did not happen</span>}
        {/* Render text bubble: always for player; for GM only when there's visible text.
            When the GM emits only fence blocks (mechanics/roll-request) and no narrative,
            displayText is empty — skip the bubble so it doesn't render as a ghost box.
            A fallback indicator is shown below if there's also no mechanics or roll card. */}
        {(isPlayer || displayText) ? (
          <div
            className={`rounded px-3 py-2 text-sm text-text-primary break-words ${
              isPlayer
                ? 'bg-surface border border-neon-cyan/40 text-right'
                : 'bg-void border border-border'
            }`}
          >
            {isPlayer ? (
              <ReactMarkdown components={PLAYER_MARKDOWN_COMPONENTS}>{displayText}</ReactMarkdown>
            ) : ( // nosemgrep: typescript.react.security.react-markdown-insecure-html.react-markdown-insecure-html -- gmTransformLinkUri is an explicit allowlist (http/https/mailto/tel/entity), strictly more restrictive than the react-markdown default
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={GM_MARKDOWN_COMPONENTS} transformLinkUri={gmTransformLinkUri}>
                {tokens
                  ? tokens.map((t) =>
                      typeof t === 'string'
                        ? t
                        : `[${t.matchedText}](entity://${t.componentKey}/${encodeURIComponent(t.name)})`
                    ).join('')
                  : displayText}
              </ReactMarkdown>
            )}
          </div>
        ) : (!mechanics && !rollRequest && !humanityEvent && !harvest && !marketOffer && !serviceOffer && !saleOffer && !facedownCall && !(streetAct && combatOutcomes)) ? (
          /* Truly empty GM response — no narrative, no mechanics, no roll request.
             When the raw content was all-fence (NETRUN_ACTION only), the fence has
             already been dispatched; show a dim acknowledgement so the player knows
             the GM responded and an action was processed. */
          <div className="rounded px-3 py-2 text-xs text-text-muted bg-void border border-border/50 italic">
            [action processed]
          </div>
        ) : null}

        {citations.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-1">
            {citations.map((c, i) => (
              <span key={i} className="text-xs text-text-muted bg-void border border-border px-1">
                [{c.source_id.replace(/\.[^.]+$/, '')}]
              </span>
            ))}
          </div>
        )}

        {mechanics && (
          <MechanicsCard block={mechanics} outcomes={combatOutcomes} />
        )}
        {!mechanics && streetAct && combatOutcomes && <Outcomes outcomes={combatOutcomes} />}

        {playerRollBlock && (
          <PlayerMechanicsCard block={playerRollBlock} />
        )}

        {rollRequest && onRollRequest && (
          <div className="mt-2 flex flex-wrap items-center gap-3">
          <button
            onClick={() => { setLuck(0); setClaimed([]); setInvolved(null); onRollRequest(rollRequest, luckToSpend(luck, luckPool), claimedNow(bonuses, claimed), involvesToSend(open, involved, rollRequest.involves)); }}
            disabled={rollDisabled}
            className="px-3 py-1.5 text-xs border border-neon-green/50 text-neon-green hover:bg-neon-green/10 transition-colors font-mono disabled:opacity-50 disabled:cursor-not-allowed"
          >
            🎲 Roll Now — {rollRequest.label}
            {rollAgainst
              ? ` (vs ${rollAgainst.opponent ? `${rollAgainst.opponent}, ` : ''}${rollAgainst.skill})`
              : rollDv !== undefined && ` (DV ${rollDv})`}
            {rollRequest.dice && ` [${rollRequest.dice}]`}
          </button>
          {impact && <p className="text-xs text-text-muted">{ACT_TEXT[impact.act]}: {impact.npc ?? AUDIENCE_TEXT[impact.audience]}</p>}
          <LuckSpinner pool={luckPool} points={luck} onChange={setLuck} disabled={rollDisabled} />
          {rollRequest.dice === '1d10' && !isDeathSave(rollRequest) && <DrugNotes effects={drugs} skill={rollRequest.skill} stat={(rollRequest.skill ? statOf?.(rollRequest.skill) : undefined) ?? rollRequest.stat} />}
          <SkillBonusPicker bonuses={bonuses} claimed={claimed} onChange={setClaimed} disabled={rollDisabled} />
          <InjuryPicker open={open} ticked={involved ?? involvedAtFirst(rollRequest.involves)} onChange={setInvolved} disabled={rollDisabled} />
          </div>
        )}

        {humanityEvent && (
          <HumanityLossButton campaignId={campaignId} messageId={message.id} event={humanityEvent} newest={newest} />
        )}

        {harvest && <HarvestPanel campaignId={campaignId} messageId={message.id} pieces={harvest} newest={newest} />}

        {marketOffer && <NightMarketDoor campaignId={campaignId} messageId={message.id} offer={marketOffer} newest={newest} />}

        {serviceOffer && <ServiceButton campaignId={campaignId} messageId={message.id} offer={serviceOffer} newest={newest} />}

        {saleOffer && <SaleOfferButton campaignId={campaignId} offer={saleOffer} newest={newest} />}

        {facedownCall && <FacedownButton campaignId={campaignId} messageId={message.id} call={facedownCall} newest={newest} />}

        {genArchPayload && (
          <div className="mt-2 flex items-center gap-2 px-3 py-1.5 text-xs border border-neon-cyan/50 text-neon-cyan font-mono bg-void">
            <span className="text-neon-cyan/60">NET</span>
            <span>{genArchPayload.name}</span>
            <span className="text-text-muted">difficulty: {genArchPayload.difficulty}</span>
          </div>
        )}
        {hasGenArchFence && !genArchPayload && (
          <div className="mt-2 flex items-center gap-2 px-3 py-1.5 text-xs border border-amber-500/50 text-amber-400 font-mono bg-void">
            <span>⚠</span>
            <span>NET generation — invalid spec</span>
          </div>
        )}

        {!isPlayer && !undone && (
          <div className="flex gap-1 mt-1 opacity-0 hover:opacity-100 transition-opacity group-hover:opacity-100">
            <button
              onClick={() => onFeedback(message.id, 'up')}
              className="p-1 text-text-muted hover:text-neon-cyan transition-colors"
              title="Good response"
            >
              <ThumbsUp className="w-3 h-3" />
            </button>
            <button
              onClick={() => onFeedback(message.id, 'down')}
              className="p-1 text-text-muted hover:text-red-400 transition-colors"
              title="Bad response"
            >
              <ThumbsDown className="w-3 h-3" />
            </button>
            <button
              onClick={() => onFeedback(message.id, 'regen')}
              className="p-1 text-text-muted hover:text-neon-cyan transition-colors"
              title="Regenerate"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── StreamingBubble ────────────────────────────────────────────────────────

function StreamingBubble({ content }: { content: string }) {
  if (!content) {
    return (
      <div className="flex justify-start mb-3">
        <div className="bg-void border border-border/50 rounded px-3 py-2 text-sm text-text-muted font-mono flex items-center gap-2">
          <span className="text-neon-cyan/60 text-xs tracking-widest uppercase">GM</span>
          <span className="flex gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-neon-cyan/50 animate-bounce" style={{ animationDelay: '0ms' }} />
            <span className="w-1.5 h-1.5 rounded-full bg-neon-cyan/50 animate-bounce" style={{ animationDelay: '150ms' }} />
            <span className="w-1.5 h-1.5 rounded-full bg-neon-cyan/50 animate-bounce" style={{ animationDelay: '300ms' }} />
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className="flex justify-start mb-3">
      <div className="w-full bg-void border border-border rounded px-3 py-2 text-sm text-text-primary break-words">
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={GM_MARKDOWN_COMPONENTS}>
          {/* #849: the blocks for the app stay hidden from their first character on; this has to come last */}
          {withoutComments(stripOfferFences(stripGenerateArchitectureFence(content)))}
        </ReactMarkdown>
        <span className="inline-block w-1.5 h-3.5 bg-neon-cyan ml-0.5 animate-pulse align-middle" />
      </div>
    </div>
  );
}

// ── SessionTitle (inline rename) ────────────────────────────────────────────

function formatSessionTitle(session: { name: string | null; started_at: string }): string {
  if (session.name) return session.name;
  const d = new Date(session.started_at);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function SessionTitle({ campaignId, sessionId, name, nameLocked, startedAt }: {
  campaignId: string;
  sessionId: string;
  name: string | null;
  nameLocked: boolean;
  startedAt: string;
}) {
  const { renameSession } = useSessionStore();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const displayTitle = name || formatSessionTitle({ name, started_at: startedAt });

  function startEdit() {
    setDraft(name ?? '');
    setEditing(true);
    setTimeout(() => inputRef.current?.select(), 0);
  }

  async function confirmEdit() {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== name) {
      await renameSession(campaignId, sessionId, trimmed).catch(() => {});
    }
    setEditing(false);
  }

  function cancelEdit() {
    setEditing(false);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') { e.preventDefault(); void confirmEdit(); }
    if (e.key === 'Escape') cancelEdit();
  }

  if (editing) {
    return (
      <div className="flex items-center gap-1 flex-1 min-w-0">
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          maxLength={100}
          className="flex-1 min-w-0 bg-void border border-neon-cyan/50 px-1.5 py-0.5 text-xs text-text-primary focus:outline-none"
          autoFocus
        />
        <button onClick={() => void confirmEdit()} className="p-0.5 text-neon-green hover:text-neon-green/80"><Check className="w-3 h-3" /></button>
        <button onClick={cancelEdit} className="p-0.5 text-text-muted hover:text-red-400"><X className="w-3 h-3" /></button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1 flex-1 min-w-0 group">
      <span className="text-xs text-text-muted truncate">{displayTitle}</span>
      {!nameLocked && (
        <button
          onClick={startEdit}
          className="opacity-0 group-hover:opacity-100 p-0.5 text-text-muted hover:text-neon-cyan transition-opacity"
          title="Rename session"
        >
          <Pencil className="w-2.5 h-2.5" />
        </button>
      )}
    </div>
  );
}

/** The GM's money changes under way, one after the other: days pass only when they are done (#618). */
let gmMoney: Promise<void> = Promise.resolve();
/** The days the GM lets pass: an encounter of the same message is rolled for the hour after them (#638). */
let gmDays: Promise<void> = Promise.resolve();

/** Apply GM money deltas to the message campaign's own character (never the open sheet's); dropped when that campaign has none. Best-effort. */
function applyGmMoney(campaignId: string, deltas: number[]): void {
  if (deltas.length === 0) return;
  const restored = restoredSince();
  gmMoney = gmMoney.then(async () => {
    const { characterId } = await readCampaignCharacter(campaignId);
    if (!characterId) return;
    for (const delta of deltas) {
      if (restored()) return;
      await useInventoryStore.getState().adjustBalance(characterId, delta, 'GM: mechanics update', 'gm_grant');
    }
  }).catch(() => { /* silent — GM mutations are best-effort */ });
}

// A3: NPC_MENTION fence — auto-create new NPCs so their names become clickable chips
function autoCreateMentionedNpc(campaignId: string, mention: NpcMentionFencePayload): void {
  const wanted = mention.name.toLowerCase();
  const key = `${campaignId}:${wanted}:${useRestoreRevisionStore.getState().revision}`; // a restore can have taken them away again (#812)
  if (autoCreatedNpcMentions.has(key)) return;
  const alreadyInStore = useNpcStore.getState().npcs.some((n) => n.name.toLowerCase() === wanted);
  if (alreadyInStore) return;
  autoCreatedNpcMentions.add(key);
  const today = new Date().toISOString().slice(0, 10);
  createNpc(campaignId, {
    name: mention.name,
    relationship: mention.relationship ?? 'neutral',
    position: mention.role ?? null,
    role: mention.cpr_role ?? null,
    role_ability_rank: mention.role_ability_rank ?? null,
    fan: mention.fan ?? false,
    organization: mention.organization ?? null,
    first_met: today,
    attitude_score: 0,
    favors_owed: 0,
    last_interaction: null,
    backstory: null,
    personality_traits: null,
    plot_hooks: null,
    notes: null,
    stats: null,
    skills: null,
    created_by: 'ai',
    tags: null,
    pinned: false,
  }).then((npc) => {
    useNpcStore.getState().addNpc(npc);
  }).catch(() => { /* non-fatal — NPC creation is best-effort */ });
}

/** NPC_UPDATE, IP_MOMENT, SESSION_BEAT, BEAT_ADVANCE, MISSION, SESSION_OUTCOME and GENERATE_ARCHITECTURE fences of a committed message. */
function dispatchOtherFences(last: ChatMessage, campaignId: string): void {
  const currentSession = useSessionStore.getState().currentSession;
  // A4: NPC_UPDATE fence — GM updates existing NPC fields and logs interactions
  const npcUpdates = parseAllNpcUpdateFences(last.content);
  for (const update of npcUpdates) {
    const existing = useNpcStore.getState().npcs.find(
      (n) => n.name.toLowerCase() === update.name.toLowerCase()
    );
    if (!existing) continue;

    const patches: Record<string, unknown> = {};
    if (update.relationship) patches.relationship = update.relationship;
    if (update.attitude_delta !== undefined) {
      patches.attitude_score = Math.max(-10, Math.min(10,
        (existing.attitude_score ?? 0) + update.attitude_delta
      ));
    }
    if (update.fan !== undefined) patches.fan = update.fan; // #504
    if (update.notes !== undefined) patches.notes = update.notes;
    if (update.cpr_role) {
      patches.role = update.cpr_role;
      if (update.role_ability_rank !== undefined) patches.role_ability_rank = update.role_ability_rank;
    }
    if (update.backstory !== undefined) patches.backstory = update.backstory;
    // Compute updated plot_hooks for add/resolve operations
    if (update.add_hooks?.length || update.resolve_hooks?.length) {
      const DONE_PREFIX = '[x] ';
      let hooks = existing.plot_hooks ? [...existing.plot_hooks] : [];
      if (update.add_hooks?.length) {
        hooks = [...hooks, ...update.add_hooks];
      }
      if (update.resolve_hooks?.length) {
        const resolveSet = new Set(update.resolve_hooks.map((h) => h.toLowerCase()));
        hooks = hooks.map((h: string) => {
          const bare = h.startsWith(DONE_PREFIX) ? h.slice(DONE_PREFIX.length) : h;
          return resolveSet.has(bare.toLowerCase()) ? `${DONE_PREFIX}${bare}` : h;
        });
      }
      patches.plot_hooks = hooks;
    }
    if (Object.keys(patches).length > 0) {
      updateNpc(campaignId, existing.id, patches as Parameters<typeof updateNpc>[2])
        .then((updated) => useNpcStore.getState().updateNpc(existing.id, updated))
        .catch(() => { /* non-fatal */ });
    }
    if (update.interaction) {
      const sessionId = useSessionStore.getState().currentSession?.id;
      addNpcInteraction(campaignId, existing.id, {
        summary: update.interaction,
        ...(sessionId ? { sessionId } : {}),
      }).catch(() => { /* non-fatal */ });
    }
    if (update.add_relation) {
      // Resolve target_label to a known NPC ID if one exists in the store
      const targetNpc = useNpcStore.getState().npcs.find(
        (n) => n.name.toLowerCase().trim() === update.add_relation!.target_label.toLowerCase().trim()
      );
      addNpcRelation(campaignId, existing.id, {
        target_npc_id: targetNpc?.id ?? null,
        target_label: update.add_relation.target_label,
        relation_type: update.add_relation.relation_type,
        description: update.add_relation.description ?? null,
      }).catch(() => { /* non-fatal */ });
    }
    if (update.add_intel) {
      const today = new Date().toISOString().slice(0, 10);
      createIntel(campaignId, {
        description: update.add_intel.description,
        acquired_at: today,
        source: 'manual',
        hot: update.add_intel.hot ?? false,
      }).then(async (intel: { id: string }) => {
        try {
          await attributeIntel(campaignId, intel.id, existing.id);
        } finally {
          useIntelRevisionStore.getState().bump(); // it is there, whoever it is about (#117)
        }
      }).catch(() => { /* non-fatal */ });
    }
  }

  // IP_MOMENT fence -- auto-log session moments
  const ipMoments = parseAllIpMomentFences(last.content);
  for (const moment of ipMoments) {
    void apiClient.post(`/api/campaigns/${campaignId}/ip/moments`, {
      session_id: currentSession?.id,
      ...moment,
    }).then(() => {
      if (!isOtherCampaign(campaignId)) usePlayerIpStore.getState().addMoment({ ...moment, created_at: new Date().toISOString() });
    }).catch(() => { /* best-effort */ });
  }

  // SESSION_BEAT fence -- auto-log narrative beats
  if (campaignId && currentSession?.id) {
    const sessionBeats = parseAllSessionBeatFences(last.content);
    for (const beat of sessionBeats) {
      void apiClient.post(`/api/campaigns/${campaignId}/beats`, {
        session_id: currentSession.id,
        ...beat,
      }).then(() => {
        if (!isOtherCampaign(campaignId)) usePlayerIpStore.getState().addBeat({ ...beat, outcome: beat.outcome ?? null, created_at: new Date().toISOString() });
      }).catch(() => { /* best-effort */ });
    }
  }

  // BEAT_ADVANCE fence (#632) — the story has moved on to the next beat, in the session the message belongs to
  const nextBeat = parseBeatAdvanceFence(last.content);
  if (nextBeat !== null) void useBeatChartStore.getState().gmAdvance(campaignId, last.session_id, nextBeat);

  // MISSION fence (#24) — what came out or was done in the jobs under way
  const missionSteps = parseMissionFences(last.content);
  if (missionSteps.length > 0) void useMissionStore.getState().tellStory(campaignId, missionSteps);

  // SESSION_OUTCOME fence — GM session outcome suggestion
  const sessionOutcome = parseSessionOutcomeFence(last.content);
  if (sessionOutcome) {
    usePlayerIpStore.getState().setSessionOutcome(sessionOutcome);
  }

  // GENERATE_ARCHITECTURE fence — GM-initiated NET architecture generation
  const genArchFences = parseAllGenerateArchitectureFences(last.content);
  if (genArchFences.length > 0 && !campaignId) {
    console.error('[NET:GENERATE] fence detected but no active campaignId — skipping');
  }
  if (genArchFences.length > 0 && campaignId) {
    for (const fence of genArchFences) {
      const archMeta = (fence.node_name || fence.associated_npc || fence.location)
        ? { node_name: fence.node_name, associated_npc: fence.associated_npc, location: fence.location }
        : undefined;
      if (fence.floors && fence.floors.length > 0) {
        // GM-authored import: floors provided inline — skip LLM generation
        console.log('[NET:IMPORT] dispatching import:', { name: fence.name, floors: fence.floors.length, archMeta, campaignId });
        void useNetrunningStore.getState()
          .importArchitecture(campaignId, fence.name, fence.floors, archMeta, fence.difficulty)
          .then((outcome) => {
            // Decided from this request's own outcome (several fences can run at once)
            const next = architectureFollowUp(outcome);
            if (next === 'select') {
              console.log('[NET:IMPORT] complete, selecting:', fence.name);
              useNetrunningStore.getState().setPendingArchitectureName(fence.name);
              useWindowManagerStore.getState().openWindow('netrunning');
            } else if (next === 'data_notice') {
              useWindowManagerStore.getState().openWindow('architectureGenerator');
            }
          })
          .catch((err: unknown) => { console.error('[NET:IMPORT] import failed:', err); });
      } else {
        // Rolled by the server on the rulebook's tables (#575)
        console.log('[NET:GENERATE] dispatching:', { name: fence.name, difficulty: fence.difficulty, floor_count: fence.floor_count, campaignId });
        void useNetrunningStore.getState()
          .generateArchitecture(campaignId, fence.name, fence.difficulty, fence.context, fence.floor_count, archMeta)
          .then((outcome) => {
            // Decided from this request's own outcome (several fences can run at once)
            const next = architectureFollowUp(outcome);
            if (next === 'select') {
              console.log('[NET:GENERATE] complete, selecting:', fence.name);
              useNetrunningStore.getState().setPendingArchitectureName(fence.name);
              useWindowManagerStore.getState().openWindow('netrunning');
            } else if (next === 'data_notice') {
              useWindowManagerStore.getState().openWindow('architectureGenerator');
            }
          })
          .catch((err: unknown) => { console.error('[NET:GENERATE] generation failed:', err); });
      }
    }
  }
}

// ── ChatPanel ──────────────────────────────────────────────────────────────

export function ChatPanel() {
  const { messages, streamingContent, isStreaming, error, lastCommittedId, loadHistory, sendMessage, updateFeedback, clearMessages } = useChatStore();
  const { unregisterContext } = useGMContextStore();
  const { activeCampaign } = useCampaignStore();
  const coreSignal = useOnboardingStore((s) => s.signal);
  const pendingRoll = useDiceStore((s) => s.pendingRoll);
  const setPendingRoll = useDiceStore((s) => s.setPendingRoll);
  const pendingIntentText = useDiceStore((s) => s.pendingIntentText);
  const clearIntentText = useDiceStore((s) => s.clearIntentText);
  const {
    currentSession,
    browsingSession,
    resumedFromDate,
    dismissResumeBanner,
    setBrowsingSession,
    resumeSession,
    endSession,
    fetchActiveSession,
    fetchSessionHistory,
  } = useSessionStore();

  const [input, setInput] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  // animatingIdRef tracks the last committed assistant message for fence dispatch.
  // Written synchronously during render when a reply is committed.
  const animatingIdRef = useRef<string | null>(null);
  const seenCommitRef = useRef(lastCommittedId);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const isCreatingSessionRef = useRef(false);
  const justCreatedSessionRef = useRef<'pending' | null>(null);

  // Synchronously detect a commit during render (same pass as the new MessageBubble mount). Only the message a stream
  // committed dispatches, never one that history brought. Not tied to `isStreaming`: after switching away and back a
  // reply can end while a later one still streams, or after the switch has ended the wait for it (#742).
  if (seenCommitRef.current !== lastCommittedId) {
    seenCommitRef.current = lastCommittedId;
    if (messages.some((m) => m.id === lastCommittedId && m.role === 'assistant')) animatingIdRef.current = lastCommittedId;
  }

  const animatingId = animatingIdRef.current;


  // Register store-backed mechanics handlers
  useEffect(() => {
    // Money goes to the message campaign's own character (applyGmMoney); other deltas only update local display state.
    mechanicsDispatcher.register('character', (mutations, campaignId) => {
      const money: number[] = [];
      for (const m of mutations) {
        if (m.delta === undefined) continue;
        if (m.field === 'character.money') money.push(m.delta);
        else if (useCharacterStore.getState().campaignId === campaignId) useCharacterStore.getState().applyCharacterFieldDelta(m.field, m.delta);
      }
      applyGmMoney(campaignId, money);
    });
    // inventory namespace: handles LLM mutations that use `inventory.balance` field
    mechanicsDispatcher.register('inventory', (mutations, campaignId) => {
      applyGmMoney(campaignId, mutations.flatMap((m) =>
        m.field === 'inventory.balance' && m.delta !== undefined ? [m.delta] : []));
    });
    // living namespace (#617): the GM records that the Exec left or joined a Corporation
    mechanicsDispatcher.register('living', (mutations, campaignId) => {
      const value = mutations.filter((m) => m.field === 'living.corporation').at(-1)?.value;
      if (value !== 'left' && value !== 'joined') return;
      const restored = restoredSince();
      void readCampaignCharacter(campaignId)
        .then(async ({ campaignCharacterId }) => {
          if (!campaignCharacterId || restored()) return;
          await apiClient.put(`/api/inventory/${encodeURIComponent(campaignCharacterId)}/corporation`, { member: value === 'joined' });
          await characterChanged(campaignId);
        })
        .catch(() => { /* best-effort */ });
    });
    // time namespace (#618): the story skipped whole days
    mechanicsDispatcher.register('time', (mutations, campaignId) => {
      const days = mutations.find((m) => m.field === 'time.days')?.delta;
      if (days === undefined || !Number.isInteger(days) || days < 1 || days > GM_DAYS_MAX) return;
      // The money of the same message first, wherever it stands in it
      const restored = restoredSince();
      gmDays = Promise.resolve().then(() => gmMoney).then(async () => {
        if (restored()) return;
        await apiClient.post('/api/game/pass-time', { campaign_id: campaignId, hours: days * 24 });
        if (!isOtherCampaign(campaignId)) await timePassed(campaignId); await characterChanged(campaignId);
      })
        .catch(() => { /* best-effort: refused in a fight or a Netrun */ });
    });
    // reputation namespace: faction and heat changes; an award goes through awardReputation (#625)
    mechanicsDispatcher.register('reputation', (mutations, campaignId) => {
      for (const m of mutations) {
        if (m.delta === undefined) continue;
        if (m.field === 'reputation.heat') {
          void apiClient.post('/api/game/heat', { campaign_id: campaignId, amount: m.delta, source: 'GM: mechanics update' })
            .then(() => useReputationStore.getState().fetch(campaignId))
            .catch(() => { /* best-effort */ });
        } else if (m.field === 'reputation.heat_decay') {
          void apiClient.post('/api/game/heat-decay', { campaign_id: campaignId })
            .then(() => useReputationStore.getState().fetch(campaignId))
            .catch(() => { /* best-effort */ });
        } else if (m.field.startsWith('reputation.faction.')) {
          const faction = m.field.slice('reputation.faction.'.length);
          if (faction) {
            void apiClient.post('/api/game/faction-rep', { campaign_id: campaignId, faction, amount: m.delta, reason: 'GM: mechanics update' })
              .then(() => useReputationStore.getState().fetch(campaignId))
              .catch(() => { /* best-effort */ });
          }
        }
      }
    });
  }, []);

  // #472 (S1): fences of a message committed from streaming are dispatched once per message id (dispatchedMessageIds),
  // so a loadHistory or snapshot restore that re-sets `messages` never re-applies them. History never dispatches:
  // loadHistory marks every id it loads, and only the id this stream committed (lastCommittedId) is dispatched.
  const [combatOutcomes, setCombatOutcomes] = useState<ReadonlyMap<string, GmCombatOutcome[]>>(() => new Map());
  useEffect(() => {
    if (!animatingId) return;
    const last = messages.find((m) => m.id === animatingId); // an enemy's Turn may have written behind it (#788)
    if (!last) return;
    void dispatchCommittedMessage(last, {
      dispatched: dispatchedMessageIds,
      activeCampaignId: useCampaignStore.getState().activeCampaign?.id ?? null,
      currentCampaignId: () => useCampaignStore.getState().activeCampaign?.id ?? null,
      mechanics: (campaignId, block) => mechanicsDispatcher.dispatch(block, campaignId),
      runCombat: async (campaignId, block) => {
        const out = await applyGmCombat(campaignId, block, (path, body) => apiClient.post(path, body));
        void useCombatStore.getState().refreshFight(campaignId).then(() => {
          const { encounter, addLogEntry } = useCombatStore.getState();
          if (encounter?.campaign_id === campaignId) logGmCombat(out, (text, tag) => addLogEntry(text, campaignId, tag));
        });
        return out;
      },
      grantItems: async (campaignId, block) => {
        const { outcomes, characterId } = await applyGmGrant(campaignId, block, (path, body) => apiClient.post(path, body));
        if (characterId !== null) {
          // A weapon or a shield shows in the Combat window, and the quick view follows the status
          void useCombatStore.getState().refreshFight(campaignId);
          void refreshInventoryOf(characterId);
          nightMarketChanged(); // an invitation is a way in
        }
        return outcomes;
      },
      awardReputation: async (campaignId, block) => {
        const out = await applyGmReputation(campaignId, block, (path, body) => apiClient.post(path, body));
        void useReputationStore.getState().fetch(campaignId);
        return out;
      },
      changeFacedowns: async (campaignId, block) => {
        const out = await applyGmFacedowns(campaignId, block, (path, body) => apiClient.post(path, body));
        void useCombatStore.getState().refreshFight(campaignId);
        return out;
      },
      changeHazards: async (campaignId, block) => {
        const out = await applyGmHazards(campaignId, block, (path, body) => apiClient.post(path, body));
        void useCombatStore.getState().refreshFight(campaignId);
        return out;
      },
      movePlace: async (campaignId, block) => {
        const out = await applyGmPlace(campaignId, block, (path, body) => apiClient.post(path, body));
        void usePlaceStore.getState().load(campaignId);
        return out;
      },
      encounter: async (campaignId, sessionId, act) => {
        const restored = restoredSince();
        const { outcome, answer } = await applyGmEncounter(campaignId, sessionId, act, (path, body) => apiClient.post(path, body));
        void useStreetEncounterStore.getState().follow(campaignId, act.act, restored() ? undefined : answer);
        return [outcome];
      },
      daysPassed: () => gmDays,
      planConsequence: async (campaignId, plan) => {
        await apiClient.post(`/api/consequences/${encodeURIComponent(campaignId)}`, plan)
          .catch(() => console.warn('[chat] a planned consequence was not taken'));
      },
      onCombatOutcomes: (id, out) => {
        if (mountedRef.current) setCombatOutcomes((prev) => new Map(prev).set(id, [...(prev.get(id) ?? []), ...out]));
      },
      netrunAction: dispatchNetrunAction,
      post: (path, body) => apiClient.post(path, body),
      createNpc: autoCreateMentionedNpc,
      other: dispatchOtherFences,
    });
    animatingIdRef.current = null;
  }, [animatingId, messages]);

  // Append pending intent text (from UI buttons) to the chat input so the player can review and submit
  useEffect(() => {
    if (!pendingIntentText) return;
    setInput((prev) => prev ? `${prev}\n${pendingIntentText}` : pendingIntentText);
    clearIntentText();
  }, [pendingIntentText, clearIntentText]);

  // Restore the active campaign's session on page refresh (once on mount).
  // Reads store state imperatively so it doesn't depend on reactive state changes.
  // This avoids the async timing gap of waiting for activeCampaign to populate via a separate effect.
  useEffect(() => {
    async function restoreOnMount() {
      let campaignId = useCampaignStore.getState().activeCampaign?.id;
      if (!campaignId) {
        await useCampaignStore.getState().fetchActiveCampaign();
        campaignId = useCampaignStore.getState().activeCampaign?.id;
      }
      if (!campaignId) return;
      if (useSessionStore.getState().currentSession) return;
      await useSessionStore.getState().fetchActiveSession(campaignId);
    }
    void restoreOnMount();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Another campaign has its own session and messages (the stores have dropped the old ones by now).
  const shownCampaignRef = useRef(activeCampaign?.id);
  useEffect(() => {
    const before = shownCampaignRef.current;
    shownCampaignRef.current = activeCampaign?.id;
    if (before === activeCampaign?.id) return;
    setRollNowNote(null);
    if (activeCampaign?.id) void fetchActiveSession(activeCampaign.id);
  }, [activeCampaign?.id, fetchActiveSession]);

  // #557: who plays the character, and which Humanity Loss was taken, also with no other window open
  const gmControlled = useGmControlled(activeCampaign?.id);
  const sheetCharacter = useCharacterStore((s) => (activeCampaign && s.campaignId === activeCampaign.id ? s.campaignCharacterId : undefined));
  useEffect(() => {
    const id = activeCampaign?.id;
    if (!id) return;
    const { statusFor, status, fetchStatus } = useCombatStore.getState();
    // Read again too when the sheet shows that the campaign has another character now
    if (statusFor !== id || (sheetCharacter !== undefined && (status?.inventory_character_id ?? null) !== sheetCharacter)) void fetchStatus(id);
  }, [activeCampaign?.id, sheetCharacter]);

  // Load history whenever the displayed session changes (current or browsing)
  const displaySessionId = browsingSession?.id ?? currentSession?.id;
  useEffect(() => {
    if (activeCampaign?.id && displaySessionId) {
      // Skip if a new session is being lazily created. The sentinel is set synchronously
      // BEFORE fetchActiveSession so it's visible when this effect fires (the store update
      // inside fetchActiveSession triggers the re-render before the await resolves).
      if (justCreatedSessionRef.current !== null) {
        justCreatedSessionRef.current = null;
        return;
      }
      loadHistory(activeCampaign.id, displaySessionId);
    }
  }, [activeCampaign?.id, displaySessionId, loadHistory]);

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent]);

  // Called when player clicks "Roll Now" on a GM roll request
  // #471: Roll Now plans with the skill catalog (linked STAT); skill and role-ability checks roll on the server.
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const skillCatalogMap = useMemo(() => buildSkillCatalogMap(getSkills()), [catalogVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const own = useCampaignCharacter(activeCampaign?.id);
  const drugs = useDrugEffects(own?.character); // #612
  const luckPool = useLuckPoolOf(own); // #494: known before any click, also with no sheet open
  const [rollNowBusy, setRollNowBusy] = useState(false);
  const [rollNowNote, setRollNowNote] = useState<string | null>(null);
  const rollNowBusyRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const handleRollNow = useCallback(async (request: RollRequestBlock, luck: number, cyberware: string[], involves: Involves[] | undefined) => {
    if (rollNowBusyRef.current) return;
    setRollNowNote(null);
    const campaignId = useCampaignStore.getState().activeCampaign?.id ?? '';
    const stillCurrent = () =>
      shouldApplyRollAnswer(campaignId, useCampaignStore.getState().activeCampaign?.id ?? null, mountedRef.current);
    const withDv = (block: PlayerRollBlock, dv: number | undefined): PlayerRollBlock =>
      dv !== undefined ? { ...block, dv, hit: checkAgainstDV(block.total, dv) } : block;

    // A check needs the character: it is read from the campaign at every click, never from an open sheet (#742).
    let plan: RollNowPlan = planRollNow(request, null, skillCatalogMap);
    if (plan.kind !== 'refused' || plan.error !== ROLL_NOW_ERRORS.NO_CHARACTER) {
      if (plan.kind === 'refused') setRollNowNote(plan.error);
      else if (plan.kind === 'percentile') setPendingRoll(withDv(rollPercentileBlock(plan.label), plan.dv));
      else if (plan.kind === 'raw') setPendingRoll(withDv(rollRawDice(plan.label, plan.count, plan.sides), plan.dv));
      return;
    }
    if (campaignId === '') {
      setRollNowNote(ROLL_NOW_ERRORS.NO_CAMPAIGN);
      return;
    }

    rollNowBusyRef.current = true;
    setRollNowBusy(true);
    try {
      const { character, skillChips } = await readCampaignCharacter(campaignId);
      if (!stillCurrent()) return;
      plan = planRollNow(request, character, skillCatalogMap, skillChips);
      if (plan.kind === 'refused') {
        setRollNowNote(plan.error);
        return;
      }
      if (plan.kind !== 'server' && plan.kind !== 'role') return; // dice plans never need a character
      const resp = await apiClient.post<ServerRollResponse>('/api/game/roll', withLuck(rollNowBody(plan, campaignId, cyberware, involves), luck));
      if (!stillCurrent()) return;
      const level = plan.kind === 'role' ? plan.rank : plan.skillLevel;
      setPendingRoll(playerRollFromServer(resp, plan.label, level, plan.dv).block);
      followImpact(campaignId, resp.impact);
      if (plan.kind === 'server' && plan.gmStatIgnored !== undefined) setRollNowNote(gmStatNote(plan.gmStatIgnored, plan.statName));
    } catch (err) {
      if (stillCurrent()) setRollNowNote(err instanceof ApiError ? err.message : ROLL_NOW_ERRORS.FAILED);
    } finally {
      rollNowBusyRef.current = false;
      if (luck > 0) luckChanged(campaignId);
      if (mountedRef.current) setRollNowBusy(false);
    }
  }, [setPendingRoll, skillCatalogMap]);

  const handleSend = async () => {
    const hasContent = input.trim() || pendingRoll;
    if (!hasContent || isStreaming || !activeCampaign?.id || browsingSession) return;
    if (isCreatingSessionRef.current) return; // prevent duplicate session creation on rapid clicks
    if (!currentSession?.id) {
      isCreatingSessionRef.current = true;
      // Set sentinel BEFORE fetchActiveSession — the store update inside it triggers a re-render
      // (and the loadHistory effect) before this await resolves, so a post-await write is too late.
      justCreatedSessionRef.current = 'pending';
      try {
        await fetchActiveSession(activeCampaign.id); // auto-creates on 404
      } finally {
        isCreatingSessionRef.current = false;
        justCreatedSessionRef.current = null;
      }
    }
    const sessionId = useSessionStore.getState().currentSession?.id;
    if (!sessionId || isOtherCampaign(activeCampaign.id)) return; // creation failed, or the player has moved on

    // Build content — prepend roll fence when pendingRoll present
    let text = input.trim();
    let contextToSend = useGMContextStore.getState().contexts;
    if (pendingRoll) {
      // When submitting roll-only (no player text), append a readable label so the GM
      // always has text to respond to. The fence carries full mechanical data; the label
      // ensures it survives fence-stripping in conversation history.
      const rollText = text || `[${pendingRoll.label} — rolled ${pendingRoll.total}]`;
      text = serializePlayerRoll(pendingRoll) + '\n' + rollText;
      contextToSend = { ...contextToSend, roll: pendingRoll as unknown as Record<string, unknown> };
    }

    // Proactively inject netrunning narrator when player hints at hacking/scanning,
    // so the GM has the GENERATE_ARCHITECTURE spec before it needs to respond
    if (!contextToSend['netrunning']) {
      if (NETRUN_KEYWORDS.test(text)) {
        contextToSend = { ...contextToSend, netrunning: { active: false } };
      }
    }

    setInput('');
    setPendingRoll(null);
    setRollNowNote(null);
    await sendMessage(activeCampaign.id, sessionId, text, contextToSend);
    // Ensure roll context doesn't persist in subsequent messages
    unregisterContext('roll');
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleFeedback = async (messageId: string, type: 'up' | 'down' | 'regen') => {
    if (!activeCampaign?.id) return;
    if (type === 'up') await updateFeedback(activeCampaign.id, messageId, { explicit_rating: 1 });
    if (type === 'down') await updateFeedback(activeCampaign.id, messageId, { explicit_rating: -1 });
    if (type === 'regen') await updateFeedback(activeCampaign.id, messageId, { regenerated: true });
  };

  const handleNewChat = async () => {
    if (!activeCampaign?.id || !currentSession?.id) return;
    await endSession(currentSession.id, '', 'new_chat');
    clearMessages();
    // Session creation is deferred — endSession already sets currentSession: null
  };

  const handleOpenHistory = () => {
    if (activeCampaign?.id) {
      void fetchSessionHistory(activeCampaign.id);
    }
    setHistoryOpen(true);
  };

  const isBrowsing = !!browsingSession;
  const showCoreReminder = chatReminderVisible(coreSignal);
  const inputDisabled = isBrowsing || isStreaming || !activeCampaign;

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between h-12 px-3 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-neon-cyan" />
          <span className="text-sm font-semibold text-neon-cyan tracking-wider">GM CHAT</span>
        </div>
      </div>

      {/* #353: fixed reminder while the Core Rulebook is not usable; chat stays fully usable. */}
      {showCoreReminder && (
        <div role="status" className="flex items-center gap-2 px-3 py-1.5 border-b border-border/50 bg-void/30 flex-shrink-0">
          <span className="text-xs text-text-muted flex-1">{CHAT_REMINDER}</span>
          <button
            type="button"
            onClick={() => useWindowManagerStore.getState().openWindow('sourcebooks')}
            className="text-xs text-neon-cyan hover:underline shrink-0"
          >
            Open Sourcebooks
          </button>
        </div>
      )}

      <GmControlNotice controlled={gmControlled} />

      {/* Session sub-header */}
      {activeCampaign && (
        <div className="flex items-center gap-1 px-3 py-1.5 border-b border-border/50 bg-void/30 flex-shrink-0">
          {isBrowsing ? (
            <>
              <span className="text-xs text-text-muted truncate flex-1">
                {formatSessionTitle({ name: browsingSession.name, started_at: browsingSession.started_at })}
              </span>
              <span className="text-xs text-neon-cyan/60 shrink-0">read-only</span>
              <button
                onClick={() => void resumeSession(browsingSession)}
                className="p-0.5 text-text-muted hover:text-neon-green ml-1"
                title="Continue this session"
              >
                <CornerDownLeft className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setBrowsingSession(null)}
                className="p-0.5 text-text-muted hover:text-neon-cyan"
                title="Return to current session"
              >
                <X className="w-3 h-3" />
              </button>
            </>
          ) : (
            <>
              {currentSession ? (
                <>
                  <SessionTitle
                    campaignId={activeCampaign.id}
                    sessionId={currentSession.id}
                    name={currentSession.name}
                    nameLocked={currentSession.name_locked}
                    startedAt={currentSession.started_at}
                  />
                  <button
                    onClick={() => useWindowManagerStore.getState().openWindow('playerIp')}
                    className="p-1 text-text-muted hover:text-neon-cyan hover:bg-neon-cyan/10 transition-colors shrink-0"
                    title="Player IP"
                  >
                    <TrendingUp className="w-4.5 h-4.5" />
                  </button>
                  <button
                    onClick={() => useWindowManagerStore.getState().openWindow('sessionPlanner')}
                    className="p-1 text-text-muted hover:text-neon-cyan hover:bg-neon-cyan/10 transition-colors shrink-0"
                    title="Session Planner"
                  >
                    <ListTree className="w-4.5 h-4.5" />
                  </button>
                  <button
                    onClick={() => void handleNewChat()}
                    className="p-1 text-text-muted hover:text-neon-cyan hover:bg-neon-cyan/10 transition-colors shrink-0"
                    title="New chat"
                  >
                    <Plus className="w-4.5 h-4.5" />
                  </button>
                </>
              ) : (
                <span className="text-xs text-text-muted italic flex-1">New Session</span>
              )}
              <button
                onClick={handleOpenHistory}
                className="p-1 text-text-muted hover:text-neon-cyan hover:bg-neon-cyan/10 transition-colors shrink-0"
                title="Session history"
              >
                <History className="w-4.5 h-4.5" />
              </button>
            </>
          )}
        </div>
      )}

      {/* Resume banner */}
      {resumedFromDate && !isBrowsing && (
        <div className="flex items-center justify-between px-3 py-1.5 bg-neon-cyan/5 border-b border-neon-cyan/20 flex-shrink-0">
          <span className="text-xs text-neon-cyan/70">
            Resumed from {new Date(resumedFromDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
          </span>
          <button
            onClick={dismissResumeBanner}
            className="text-text-muted hover:text-neon-cyan"
            title="Dismiss"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Message list */}
      <div className="flex-1 overflow-y-auto p-3">
        {messages.length === 0 && !isStreaming ? (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <MessageSquare className="w-10 h-10 text-text-muted mb-3 opacity-50" />
            <p className="text-sm text-text-muted">
              {isBrowsing ? 'No messages in this session.' : 'What do you do?'}
            </p>
          </div>
        ) : (
          <>
            {messages.map((msg, i) => (msg.metadata?.undo ? (
              <p key={msg.id} className="mb-3 border-y border-warning/40 py-2 text-center text-sm text-text-secondary">{msg.content}</p>
            ) : msg.metadata?.encounter ? (
              <EncounterMessage key={msg.id} message={msg} />
            ) : (
              <MessageBubble
                key={msg.id}
                message={msg}
                campaignId={activeCampaign?.id ?? ''}
                onFeedback={handleFeedback}
                onRollRequest={(r, luck, cyberware, involves) => { void handleRollNow(r, luck, cyberware, involves); }}
                injuries={own?.character?.critical_injuries}
                skillBonuses={own?.skillBonuses}
                drugs={drugs}
                statOf={(skill) => linkedStat({ name: skill }, skillCatalogMap)}
                luck={luckPool}
                rollDisabled={rollNowBusy}
                combatOutcomes={combatOutcomes.get(msg.id)}
                newest={!isBrowsing && !isStreaming && !messages.slice(i + 1).some((m) => !m.metadata?.enemy_turn && !m.metadata?.undone && !m.metadata?.undo && !m.metadata?.encounter)}
              />
            )))}
            {isStreaming && <StreamingBubble content={streamingContent} />}
          </>
        )}
        {error && (
          <div className="text-xs text-red-400 text-center mt-2">{error}</div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="flex-shrink-0 border-t border-border p-2">
        {/* Pending roll chip — hidden in read-only browsing mode */}
        {rollNowNote && !isBrowsing && (
          <div className="text-xs text-neon-yellow font-mono mb-1">{rollNowNote}</div>
        )}
        {pendingRoll && !isBrowsing && (
          <PlayerMechanicsCard block={pendingRoll} onDismiss={() => { setPendingRoll(null); setRollNowNote(null); }} />
        )}
        <div className="flex gap-2 items-end mt-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={isBrowsing ? 'Viewing past session — read only' : 'What do you do? (Enter to send)'}
            disabled={inputDisabled}
            rows={4}
            className="flex-1 resize-none bg-void border border-border text-sm text-text-primary placeholder:text-text-muted px-2 py-1.5 focus:outline-none focus:border-neon-cyan/50 disabled:opacity-50 disabled:cursor-not-allowed"
          />
          <button
            onClick={() => void handleSend()}
            disabled={(!input.trim() && !pendingRoll) || inputDisabled}
            className="p-2 bg-neon-cyan/10 border border-neon-cyan/30 text-neon-cyan hover:bg-neon-cyan/20 disabled:opacity-30 disabled:cursor-not-allowed transition-colors flex-shrink-0"
            title="Send"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </div>


      {/* Session history drawer */}
      {activeCampaign && (
        <SessionHistoryDrawer
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          campaignId={activeCampaign.id}
        />
      )}
    </div>
  );
}
