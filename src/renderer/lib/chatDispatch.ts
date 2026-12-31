// #472 (S1): every fence of a committed GM message is dispatched at most once per message id. The module-level id Set
// lives here; a `loadHistory` or snapshot restore that re-sets `messages` with the same last id is a no-op, and every id
// `loadHistory` loads is marked dispatched (`markDispatched`), so stored history never dispatches, even after a reload.
import type { ChatMessage, MechanicsBlock } from '@shared/types/chat';
import {
  isValidMechanicsBlock,
  mechanicsDispatcher,
  parseAllDiveLogFences,
  parseAllLootLogFences,
  parseAllNetrunActionFences,
  parseAllNpcMentionFences,
} from '@/lib/mechanicsDispatcher';
import type { NpcMentionFencePayload } from '@/lib/mechanicsDispatcher';
import { GM_COMBAT_ERRORS, hasGmCombat } from '@/lib/gmCombat';
import type { GmCombatOutcome } from '@/lib/gmCombat';
import { hasGmGrant } from '@/lib/gmGrant';
import { hasGmFacedown } from '@/lib/gmFacedown';
import { hasGmHazard } from '@/lib/gmHazards';
import { hasGmPlace } from '@/lib/gmPlace';
import { hasGmReputation } from '@/lib/gmReputation';
import { readEncounterFence, type EncounterAct } from '@shared/combat/encounterRoll';
import { readConsequenceFence, type ConsequencePlan } from '@shared/rules/consequences';
import { restoredSince } from '@/state/restoreRevisionStore';

/** Invented cap on NETRUN_ACTION fences run from one message; the rest are dropped. */
export const MAX_NETRUN_ACTIONS_PER_MESSAGE = 3;

/** Player text that brings the netrunning narrator in without a run; the Scanner's roll card has to match (#572). */
export const NETRUN_KEYWORDS = /\b(net\b|jack.?in|netrun|node|cyberdeck|deck\b|ice\b|architecture|scan|hack|port\b|daemon|firewall|intrusion)/i;

export type NetrunActionFence = { action: string; payload: Record<string, unknown> };

/** Ids of GM messages whose fences were dispatched, or that were loaded from history (page lifetime). */
export const dispatchedMessageIds = new Set<string>();

/** Mark message ids (e.g. every id `loadHistory` loads) as dispatched, so they never dispatch. */
export function markDispatched(ids: Iterable<string>): void {
  for (const id of ids) dispatchedMessageIds.add(id);
}

export interface ChatDispatchDeps {
  /** Message ids already dispatched (checked and added before any fence runs). */
  dispatched: Set<string>;
  activeCampaignId: string | null;
  /** The live active campaign id, re-read before each NETRUN_ACTION fence; a switch stops the batch. */
  currentCampaignId: () => string | null;
  /** Non-combat MECHANICS namespaces (money, reputation, ...) for the message's campaign; `combat.*` has no handler there. */
  mechanics: (campaignId: string, block: MechanicsBlock) => void;
  /** GM combat through the server routes, for the message's own campaign. */
  runCombat: (campaignId: string, block: MechanicsBlock) => Promise<GmCombatOutcome[]>;
  /** Items the GM hands over (#498), for the message's own campaign; it never rejects. */
  grantItems: (campaignId: string, block: MechanicsBlock) => Promise<GmCombatOutcome[]>;
  /** Reputation the GM awards for a deed (#625), for the message's own campaign; it never rejects. */
  awardReputation: (campaignId: string, block: MechanicsBlock) => Promise<GmCombatOutcome[]>;
  /** What the GM says about Facedowns (#626), for the message's own campaign; it never rejects. */
  changeFacedowns: (campaignId: string, block: MechanicsBlock) => Promise<GmCombatOutcome[]>;
  /** Hazards the GM starts or ends (#537), for the message's own campaign; it never rejects. */
  changeHazards: (campaignId: string, block: MechanicsBlock) => Promise<GmCombatOutcome[]>;
  /** Where the GM says the character is (#636), for the message's own campaign; it never rejects. */
  movePlace: (campaignId: string, block: MechanicsBlock) => Promise<GmCombatOutcome[]>;
  /**
   * The street encounter (#638), for the message's own campaign and session; it never rejects. A bounty comes first of all (#639), everything else last: the roll goes by the place and the
   * hour the same message says. `daysPassed` settles when its days have.
   */
  encounter: (campaignId: string, sessionId: string, act: EncounterAct) => Promise<GmCombatOutcome[]>;
  daysPassed: () => Promise<void>;
  /** What the GM plans for later (#849), for the message's own campaign; it never rejects and says nothing: the player is not to know. */
  planConsequence: (campaignId: string, plan: ConsequencePlan) => Promise<void>;
  /** Adds lines to the message's card; called once each for combat, items, Reputation, Facedowns, hazards, the place and the encounter. */
  onCombatOutcomes: (messageId: string, outcomes: GmCombatOutcome[]) => void;
  netrunAction: (campaignId: string, action: NetrunActionFence) => Promise<void>;
  /** DIVE_LOG / LOOT_LOG writes (best-effort). */
  post: (path: string, body: unknown) => Promise<unknown>;
  createNpc: (campaignId: string, mention: NpcMentionFencePayload) => void;
  /** The remaining fences (NPC_UPDATE, IP_MOMENT, SESSION_BEAT, BEAT_ADVANCE, MISSION, SESSION_OUTCOME, GENERATE_ARCHITECTURE). */
  other: (message: ChatMessage, campaignId: string) => void;
}

/** Dispatch the fences of one committed assistant message, once per id. Resolves when its async work settles. */
export async function dispatchCommittedMessage(last: ChatMessage, deps: ChatDispatchDeps): Promise<void> {
  if (deps.dispatched.has(last.id)) return;
  deps.dispatched.add(last.id);

  const block = mechanicsDispatcher.parseFence(last.content);
  const validBlock = block !== null && isValidMechanicsBlock(block) ? block : null;

  // A message of another campaign (or with no active campaign) dispatches no fence at all; every dep below gets the
  // message's own campaign id.
  const campaignId = last.campaign_id;
  if (!campaignId || campaignId !== deps.activeCampaignId) {
    deps.onCombatOutcomes(last.id, [{ kind: 'refused', text: GM_COMBAT_ERRORS.NO_CAMPAIGN }]);
    return;
  }

  const pending: Promise<unknown>[] = [];
  // The place this message moves to, null without one. A hazard or a Defense can begin a fight, and the rating of the place
  // decides whether the Corporate police come to it (#640), so both wait for it.
  let placed: Promise<unknown> | null = null;
  const restoredMeanwhile = restoredSince();
  const act = readEncounterFence(last.content);
  const plan = readConsequenceFence(last.content);
  if (plan !== null && 'drop' in plan) { // #849: before the days and the heat of this message can bring about what it takes back
    await deps.planConsequence(campaignId, plan);
    if (deps.currentCampaignId() !== campaignId || restoredMeanwhile()) return;
  }
  if (act?.act === 'bounty') { // #639: money comes first, since the days this message lets pass can end the encounter
    deps.onCombatOutcomes(last.id, await deps.encounter(campaignId, last.session_id, act));
    if (deps.currentCampaignId() !== campaignId || restoredMeanwhile()) return;
  }

  if (validBlock !== null) {
    deps.mechanics(campaignId, validBlock);
    if (hasGmCombat(validBlock)) {
      pending.push(deps.runCombat(campaignId, validBlock)
        .then((out) => deps.onCombatOutcomes(last.id, out))
        .catch(() => deps.onCombatOutcomes(last.id, [{ kind: 'refused', text: GM_COMBAT_ERRORS.FAILED }])));
    }
    if (hasGmGrant(validBlock)) {
      pending.push(deps.grantItems(campaignId, validBlock).then((out) => deps.onCombatOutcomes(last.id, out)));
    }
    if (hasGmReputation(validBlock)) {
      pending.push(deps.awardReputation(campaignId, validBlock).then((out) => deps.onCombatOutcomes(last.id, out)));
    }
    if (hasGmFacedown(validBlock)) {
      pending.push(deps.changeFacedowns(campaignId, validBlock).then((out) => deps.onCombatOutcomes(last.id, out)));
    }
    if (hasGmPlace(validBlock)) {
      placed = deps.movePlace(campaignId, validBlock).then((out) => deps.onCombatOutcomes(last.id, out)).catch(() => { /* the rest of the message goes on */ });
      pending.push(placed);
    }
    if (hasGmHazard(validBlock)) {
      pending.push((async () => {
        if (placed) {
          await placed;
          if (deps.currentCampaignId() !== campaignId || restoredMeanwhile()) return;
        }
        deps.onCombatOutcomes(last.id, await deps.changeHazards(campaignId, validBlock));
      })());
    }
  }

  // NETRUN_ACTION fences run sequentially so multi-action GM turns resolve in order
  const netrunActions = parseAllNetrunActionFences(last.content);
  if (netrunActions.length > MAX_NETRUN_ACTIONS_PER_MESSAGE) {
    console.warn('[chatDispatch] extra NETRUN_ACTION fences dropped');
  }
  const actions = netrunActions.slice(0, MAX_NETRUN_ACTIONS_PER_MESSAGE);
  if (actions.length > 0) {
    pending.push((async () => {
      if (placed) await placed;
      for (const action of actions) {
        if (deps.currentCampaignId() !== campaignId || restoredMeanwhile()) break;
        await deps.netrunAction(campaignId, action);
      }
    })().catch(() => { /* best-effort */ }));
  }

  for (const entry of parseAllDiveLogFences(last.content)) {
    pending.push(deps.post(`/api/netrunning/${campaignId}/dive-log`, entry).catch(() => { /* best-effort */ }));
  }
  for (const entry of parseAllLootLogFences(last.content)) {
    pending.push(deps.post(`/api/netrunning/${campaignId}/loot-log`, entry).catch(() => { /* best-effort */ }));
  }
  for (const mention of parseAllNpcMentionFences(last.content)) deps.createNpc(campaignId, mention);

  deps.other(last, campaignId);
  await Promise.all(pending);

  const later = plan !== null && !('drop' in plan) ? plan : null;
  const street = act !== null && act.act !== 'bounty' ? act : null;
  if (later === null && street === null) return;
  await deps.daysPassed();
  if (deps.currentCampaignId() !== campaignId || restoredMeanwhile()) return;
  if (later !== null) { // counted from the day this message ends on
    await deps.planConsequence(campaignId, later);
    if (deps.currentCampaignId() !== campaignId || restoredMeanwhile()) return;
  }
  if (street === null) return;
  deps.onCombatOutcomes(last.id, await deps.encounter(campaignId, last.session_id, street));
}
