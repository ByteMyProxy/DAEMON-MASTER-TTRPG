import { isBoosted, isWreck, ridersOf } from '../../shared/combat/vehicleTarget.js';
import { deathOf } from '../../shared/combat/dying.js';
import { readStasis } from '../../shared/combat/stasis.js';
import { readWorldContext } from '../services/world/worldQueries.js';
import { cyberpsychosisForGM } from '../../shared/rules/cyberpsychosis.js';
import { aboutFans, impactForGM, impactQuery, readImpactBlock } from '../../shared/rules/charismaticImpact.js';
import { threatRatingQuery } from '../../shared/rules/places.js';
import { reputationForGM } from '../../shared/rules/reputation.js';
import { recoveryView } from '../../shared/rules/therapy.js';
import { facedownForGM } from '../../shared/combat/facedown.js';
import { humanityEventsForGM } from '../../shared/rules/trauma.js';
import { groupsForGM } from '../../shared/combat/encounterGroup.js';
import { policeForGM } from '../../shared/combat/corpPolice.js';
import { npcTemplates, statBlocksForGM } from '../../shared/combat/statBlocks.js';
import { blockCatalog } from '../services/blockCatalog.js';
import { servicesForGM } from '../../shared/rules/services.js';
import { sellingForGM } from '../../shared/rules/selling.js';
import { activeRunners, iceQueue, isBurning, isLocked, passwordCloses, unrolledRunners } from '../../shared/netrunning/rules.js';
import { DEFAULT_NET_RATING, type NetrunState } from '../../shared/types/netrun.js';
import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError, NotFoundError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import { ChatService, stripProtocolFences } from '../services/chat/ChatService.js';
import { GM_REPLY_SQL } from '../services/chat/gmReply.js';
import { tableRules } from '../services/campaign/tableRules.js';
import { gmWrites } from '../services/combat/TurnUndoService.js';
import { untilAnswered } from '../utils/turnDice.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';
import { MMR_LAMBDA_DEFAULT } from '../services/rag/RAGSearchService.js';
import type { CyberpunkCharacter } from '../../shared/types/character.js';
import type { MessageFeedback } from '../../shared/types/chat.js';
import type { NpcGMSummary } from '../services/npc/NpcService.js';
import type { BeatChart, BeatType, WorldState } from '../../shared/types/session.js';
import { gmActivityBegin } from '../services/llm/gmActivity.js';
import { BEAT_LIMITS, readStoredChart } from '../../shared/rules/beatChart.js';
import { currentLuck } from '../../shared/rules/luck.js';
import { npcRoleForGM } from '../../shared/data/npcRole.js';
import { rolesForGM } from '../../shared/rules/roleRanks.js';
import { awarenessForGM } from '../../shared/rules/combatAwareness.js';
import { roleAbilityName } from '../../shared/types/character.js';
import { lifepathForGM } from '../../shared/data/lifepath.js';
import { timedPenaltiesForGM } from '../../shared/combat/timedPenalties.js';
import { drugEffects, readDrugged } from '../../shared/combat/doses.js';
import { drugEffectLines, drugEffectsForGM, drugLookup, flashForGM, NPC_DRUG_NOTE, streetDrugEffects } from '../../shared/rules/drugEffects.js';
import { readActiveDrugs } from '../../shared/rules/streetDrugs.js';
import { readExposure } from '../../shared/combat/exposure.js';
import { diceText } from '../../shared/combat/hazards.js';
import { dateOf, dateText } from '../../shared/rules/calendar.js';
import { unpaidForGM } from '../../shared/rules/settlement.js';
import { livingForGM } from '../../shared/rules/living.js';
import { jobsForGM, readingForGM } from '../../shared/rules/missions.js';
import { nightMarketForGM } from '../../shared/rules/nightMarket.js';
import { patronForGM } from '../../shared/data/patron.js';
import { ensurePatronHold } from '../services/character/patronHold.js';
import { accessRangeM } from '../../shared/netrunning/hardware.js';
import { pursuitSummary } from '../../shared/data/pursuit.js';
import { MODIFIER_LIMITS, ROLL_MODIFIER_SOURCES } from '../../shared/dice/modifiers.js';
import { playerWinsOpposed, readOpposedBlock } from '../../shared/dice/opposed.js';
import { ROLL_EXPRESSION_RE } from '../../shared/dice/expression.js';
import { capCodePoints, stripInvisible } from '../../shared/utils/displayText.js';
import { publicErrorMessage } from '../utils/publicError.js';

const router = Router();

const BEAT_TYPE_QUERIES: Record<BeatType, string> = {
  hook:        'hook beat how to start cyberpunk adventure',
  development: 'clue discovery development beat investigation',
  cliffhanger: 'ambush cliffhanger action scene beat',
  climax:      'climax final battle mission success failure',
  resolution:  'resolution aftermath consequences beat chart',
};

// ── Helpers ────────────────────────────────────────────────────────────────

/** Strip HTML tags from a string before injecting into AI prompts (B5). */
function stripHtml(s: string): string {
  return s.replace(/<[^>]*>/g, '');
}

/** #469: GM `[WORLD STATE].combat` limits (invented caps). */
const COMBAT_QUEUE_MAX = 30;
/** #612: for what street drugs do to NPCs. */
const NPC_DRUG_BYTES = 4096;
/** Black ICE rows come on top of those (#562). */
const ICE_QUEUE_MAX = 10;
const COMBAT_NAME_MAX = 100;

/** A combatant name for the GM prompt: invisible, control and line-break characters removed (`stripInvisible`), whitespace collapsed, capped. */
function combatName(name: string): string {
  return capCodePoints(stripInvisible(name).replace(/\s+/g, ' ').trim(), COMBAT_NAME_MAX).trim();
}

/**
 * #469: the turn state the GM reads (fixed keys only): Combat Time while the campaign has an active encounter, with
 * the round, the active combatant's name and up to 30 rolled rows in queue order. Non-fatal: any failure reads as
 * Roleplaying Time.
 */
function turnSummary(
  svc: ServiceRequest['services'], campaignId: string, run: Pick<NetrunState, 'floors' | 'programs' | 'netrunners'>, character: CyberpunkCharacter | null,
): Record<string, unknown> {
  try {
    const view = svc.encounterService.getActive(campaignId);
    if (view === null) return { time: 'Roleplaying Time' };
    const byId = new Map(view.combatants.map((c) => [c.id, c]));
    const active = view.active_combatant_id !== null ? byId.get(view.active_combatant_id) : undefined;
    const queue: Array<{ name: string; initiative: number | null; defeated: boolean; players_own_black_ice?: true; defense?: true }> = [];
    // #562: Black ICE the runner has met is on top of the queue
    const rolled = view.combatants.flatMap((c) => c.initiative ?? []);
    for (const ice of view.round === null ? [] : iceQueue(run, rolled.length > 0 ? Math.max(...rolled) : null, unrolledRunners(run.netrunners, view.combatants)).slice(0, ICE_QUEUE_MAX)) {
      queue.push({ name: combatName(ice.name), initiative: ice.initiative, defeated: false, ...(ice.own ? { players_own_black_ice: true as const } : {}) });
    }
    for (const id of view.order.slice(0, COMBAT_QUEUE_MAX)) {
      const c = byId.get(id);
      if (c) queue.push({ name: combatName(c.name), initiative: c.initiative, defeated: c.defeated, ...(c.defense_spot === null ? {} : { defense: true as const }) });
    }
    // #523: also before Initiative, when there is no queue
    const kept = view.combatants.filter((c) => c.must_take_cover && !c.defeated).slice(0, COMBAT_QUEUE_MAX).map((c) => combatName(c.name));
    // #525: the player's shield comes from the inventory, an NPC's from its row
    const shielded = view.combatants.filter((c) => !c.defeated && svc.combatService.canInterpose(campaignId, { character } as WorldState, c)).slice(0, COMBAT_QUEUE_MAX).map((c) => combatName(c.name));
    // #526
    const named = (list: typeof view.combatants) => list.filter((c) => !c.defeated).slice(0, COMBAT_QUEUE_MAX).map((c) => combatName(c.name));
    const [prone, out, stuck] = [named(view.combatants.filter((c) => c.prone)), named(view.combatants.filter((c) => c.unconscious)), named(view.combatants.filter((c) => !c.can_move && !c.driving))];
    const driving = view.combatants.filter((c) => c.driving).slice(0, COMBAT_QUEUE_MAX).map((c) => ({ name: combatName(c.name), vehicle: combatName(c.driving!.name), move: c.driving!.move })); // #589
    // #590: what stands in the fight without a Turn, by its SDP, and who is in it
    const vehicles = view.combatants.filter((c) => c.vehicle && c.hp && !c.defeated).slice(0, COMBAT_QUEUE_MAX).map((c) => ({
      name: combatName(c.name), sdp: `${c.hp!.current}/${c.hp!.max}`, ...(c.armor.body.max > 0 ? { sp: c.armor.body.current } : {}), ...(isWreck(c) ? { destroyed: true as const } : { moving: c.vehicle!.moving === true }), ...(c.vehicle!.cloaked ? { cloaked: true as const } : {}), ...(isBoosted(c.vehicle, view.round, view.active_combatant_id) ? { boosted_by_nos: true as const } : {}),
      inside: named(ridersOf(c.id, view.combatants).filter((r) => !r.outside)),
      ...((on) => (on.length > 0 ? { on_top: on } : {}))(named(ridersOf(c.id, view.combatants).filter((r) => r.outside))), // #591
      ...((panes) => (panes.length > 0 ? { behind_bulletproof_glass: panes, glass_note: 'Attacks the app rolls meet the glass first; damage you report got past it' } : {}))(
        ridersOf(c.id, view.combatants).filter((r) => r.glass && !r.defeated).slice(0, COMBAT_QUEUE_MAX).map((r) => ({ name: combatName(r.name), glass_hp: r.glass!.left }))), // #593
    }));
    const asleep = named(view.combatants.filter((c) => c.asleep));
    const emp = view.combatants.filter((c) => c.outage && !c.defeated).slice(0, COMBAT_QUEUE_MAX).map((c) => ({ name: combatName(c.name), [c.kind === 'player' ? 'pieces_for_you_to_pick' : 'pieces_out_of_order']: c.outage!.reduce((n, o) => n + o.pieces, 0) }));
    const dead = view.combatants.filter((c) => c.dead).slice(0, COMBAT_QUEUE_MAX).map((c) => combatName(c.name));
    // #773: who burns, and what it costs them each Turn
    const burning = view.combatants.filter((c) => c.burning !== null && !c.defeated).slice(0, COMBAT_QUEUE_MAX).map((c) => ({ name: combatName(c.name), hp_each_turn: c.burning }));
    // #537: the other hazards, by the names the GM ends them with
    const hazards = view.combatants.filter((c) => !c.defeated && (c.hot_zone !== null || c.breath || c.electric)).slice(0, COMBAT_QUEUE_MAX).map((c) => ({
      name: combatName(c.name), ...(c.hot_zone === null ? {} : { radiation: { hp_each_turn: c.hot_zone } }), ...(c.electric ? { electrocution: { damage_each_turn: c.electric } } : {}),
      ...(c.breath ? { [c.breath.vacuum ? 'vacuum' : 'drowning']: c.breath.rounds_left > 0 ? { rounds_of_breath_left: c.breath.rounds_left } : { out_of_breath: true } } : {}),
    }));
    // #539: NPCs only; the character's stand with the character
    const drugged = view.combatants.filter((c) => !c.defeated && drugEffects({ drugged: c.drugged }).length > 0).slice(0, COMBAT_QUEUE_MAX).map((c) => ({ name: combatName(c.name), effects: drugEffects({ drugged: c.drugged }) }));
    // #611: on their own, since the GM's `dose.end` does not end them
    const streetDrugs = view.combatants.filter((c) => !c.defeated && c.street_drugs.length > 0).slice(0, COMBAT_QUEUE_MAX).map((c) => ({ name: combatName(c.name), on: c.street_drugs.map((d) => d.name) }));
    // #612: what that does to an NPC; only as much of it as fits
    const gear = svc.gameDataService.getAll();
    let room = NPC_DRUG_BYTES;
    const affected = streetDrugs.map((entry) => {
      if (room <= 0) return entry;
      const what = streetDrugEffects({ street_drugs: entry.on.map((name) => ({ name, hours_left: 1 })) }, drugLookup(gear.gear as { name: string; description?: unknown }[]), () => (gear.skills as { name: string }[]).map((s) => s.name));
      const flashing_out = flashForGM(what, entry.name);
      const more = { effects: drugEffectLines(what).slice(0, 6), ...(flashing_out ? { flashing_out } : {}) };
      room -= Buffer.byteLength(JSON.stringify(more));
      return more.effects.length > 0 && room >= 0 ? { ...entry, ...more } : entry;
    });
    // #540: the character's stands with the character
    const stasis = view.combatants.filter((c) => c.kind === 'npc' && !c.defeated && c.stasis).slice(0, COMBAT_QUEUE_MAX).map((c) => ({ name: combatName(c.name), device: c.stasis!.name, device_hp: c.stasis!.hp }));
    const grapples = view.combatants.flatMap((c) => (c.grapple?.role === 'attacker' ? [{
      attacker: combatName(c.name), defender: combatName(byId.get(c.grapple.other)?.name ?? ''), ...(c.grapple.human_shield ? { human_shield: true as const } : {}),
    }] : []));
    const nameOf = (ids: readonly string[]) => ids.slice(0, COMBAT_QUEUE_MAX).flatMap((id) => (byId.has(id) ? [combatName(byId.get(id)!.name)] : []));
    // #635: who came together from an encounter entry, and how they differ from their stat block
    const groups = groupsForGM(svc.encounterService.npcGroups(campaignId), (id) => { const c = byId.get(id); return c && combatName(c.name); });
    const ambush = view.ambush && { // #528
      ambushers: nameOf(view.ambush.ambushers), victims: nameOf(view.ambush.victims), outcome: view.ambush.alarm ? 'alarm' : 'unnoticed',
      ...(view.ambush.held.length > 0 ? { still_to_attack: nameOf(view.ambush.held) } : {}), ...(view.ambush.killed.length > 0 ? { killed_at_once: nameOf(view.ambush.killed) } : {}),
    };
    const police = policeForGM(svc.encounterService.corpPolice(campaignId)); // #640
    return {
      time: 'Combat Time',
      round: view.round,
      active_combatant: active ? combatName(active.name) : null,
      queue,
      ...(groups.length > 0 ? { groups } : {}),
      ...(view.enemy_turn && active ? { enemy_turn: { who: combatName(active.name), step: view.enemy_turn.step } } : {}), // #787
      ...(view.trauma_team ? { trauma_team: view.trauma_team.rounds_left === null ? 'here' : { arrives_in_rounds: view.trauma_team.rounds_left } } : {}), // #542
      ...(police ? { corporate_police: police } : {}),
      ...(ambush ? { ambush } : {}),
      ...(kept.length > 0 ? { must_take_cover: kept } : {}),
      ...(shielded.length > 0 ? { behind_shield: shielded } : {}),
      ...(grapples.length > 0 ? { grapples } : {}),
      ...(burning.length > 0 ? { on_fire: burning } : {}),
      ...(hazards.length > 0 ? { hazards } : {}),
      ...(drugged.length > 0 ? { drugged } : {}),
      ...(streetDrugs.length > 0 ? { on_street_drugs: affected, on_street_drugs_note: NPC_DRUG_NOTE } : {}),
      ...(stasis.length > 0 ? { in_stasis: stasis } : {}),
      ...(prone.length > 0 ? { prone } : {}),
      ...(out.length > 0 ? { unconscious: out } : {}),
      ...(asleep.length > 0 ? { asleep_until_hurt_or_touched: asleep } : {}), // #600
      ...(emp.length > 0 ? { emp } : {}), // #601
      ...(dead.length > 0 ? { dead } : {}), // #531
      ...(stuck.length > 0 ? { cannot_move: stuck } : {}),
      ...(driving.length > 0 ? { driving } : {}),
      ...(vehicles.length > 0 ? { vehicles } : {}),
      ...(view.blast ? { blast_to_place: { by: combatName(view.blast.attacker), weapon: combatName(view.blast.weapon) } } : {}), // #524
    };
  } catch {
    return { time: 'Roleplaying Time' };
  }
}

function validateCampaignId(id: string): void {
  if (!isValidUUID(id)) throw new ValidationError('Invalid campaign ID format');
}

async function validateSession(
  svc: ServiceRequest['services'],
  campaignId: string,
  sessionId: unknown,
): Promise<string> {
  if (typeof sessionId !== 'string' || !sessionId) {
    throw new ValidationError('session_id is required');
  }
  if (!isValidUUID(sessionId)) throw new ValidationError('Invalid session ID format');
  const session = await svc.sessionManager.getSession(sessionId);
  // Another campaign's session is not found either: its history must never take this campaign's messages.
  if (!session || session.campaign_id !== campaignId) throw new NotFoundError('Session');
  return sessionId;
}

// ── POST /api/chat/:campaignId/message  (SSE streaming) ────────────────────

/** Roll-term sources only the server derives; a client-sent term with one is relabelled `gm`. */
const SERVER_DERIVED_SOURCES: ReadonlySet<string> = new Set(['wound', 'quality', 'aimed', 'luck', 'cyberware', 'gear', 'grapple', 'fear', 'injury', 'drug', 'role']);

router.post('/:campaignId/message', async (req: Request, res: Response, next: NextFunction) => {
  // #332: the background region-assist queue yields to GM chat while this request runs and for a quiet period after.
  const endGm = gmActivityBegin();
  res.once('close', endGm);
  // ── Pre-flush zone: all validation + prep (errors go through next()) ───────
  // The handler answers text/event-stream frames, each JSON.stringify'd, with X-Content-Type-Options nosniff set
  // globally (server.ts); nothing is rendered as HTML, so reflected XSS does not apply (#477 security review).
  const svc = (req as ServiceRequest).services; // nosemgrep: ajinabraham.njsscan.xss.xss_node.express_xss
  let campaignId = '';
  let sessionId = '';
  let content = '';
  let systemPrompt = '';
  let ragContext = '';

  try {
    validateCampaignId(req.params.campaignId);
    campaignId = req.params.campaignId;

    const body = req.body as Record<string, unknown>;
    sessionId = await validateSession(svc, campaignId, body.session_id);
    content = ChatService.validateContent(body.content);
    // Allowlisted window types — prevents unbounded map and prompt-injection via crafted keys
    const ALLOWED_CONTEXT_KEYS = new Set([
      'combat', 'character', 'inventory', 'netrunning', 'session', 'roll', 'reputation', 'world', 'missions',
    ]);

    function isContextMap(v: unknown): v is Record<string, Record<string, unknown>> {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
      return Object.values(v as object).every(
        (entry) => entry !== null && typeof entry === 'object' && !Array.isArray(entry),
      );
    }

    let gmContextSlice: Record<string, Record<string, unknown>> = {};
    let openMission: string | undefined; // #24: what the player reads on the Mission Board, by id
    if (isContextMap(body.gm_context)) {
      const filtered = Object.fromEntries(
        Object.entries(body.gm_context).filter(([k]) => ALLOWED_CONTEXT_KEYS.has(k)),
      );
      // Cap total serialized size to prevent system prompt stuffing
      const { roll, world, missions, ...windows } = filtered;
      if (JSON.stringify(windows).length <= 4096) gmContextSlice = windows;
      // #493: open windows never push the roll out; without it the GM would make up the outcome
      if (roll !== undefined && JSON.stringify(roll).length <= 4096) gmContextSlice = { ...gmContextSlice, roll };
      // #25: built from the stored entry and bounded there, so it never pushes a window out either
      const reading = world === undefined ? null : readWorldContext(svc.db, world);
      if (reading) gmContextSlice = { ...gmContextSlice, world: reading };
      if (missions && Object.hasOwn(missions, 'reading') && typeof missions.reading === 'string' && isValidUUID(missions.reading)) openMission = missions.reading.toLowerCase();
    }

    // Server-side roll context sanitization — player-controlled field that flows into GM system prompt.
    // Validates shape, constrains values, and reconstructs from known keys only.
    if (gmContextSlice['roll']) {
      const r = gmContextSlice['roll'] as Record<string, unknown>;
      const LABEL_RE = /^[a-zA-Z0-9 :+\-(),.!?'\u2014\u2013\[\]]{1,80}$/; // includes em/en dash and brackets used in roll labels
      // #493: a label the prompt does not take (a slash, an accent) costs the roll its name, never its result
      const label = typeof r['label'] === 'string' && LABEL_RE.test(r['label']) ? r['label'] : 'Check';
      // #471 (S1): the one emitter grammar (skill check, raw dice, percentile); free text never reaches the prompt
      const exprOk = typeof r['expression'] === 'string' && ROLL_EXPRESSION_RE.test(r['expression'] as string);
      const numsOk = ['d10', 'total', 'stat', 'skill', 'modifier'].every(
        (k) => typeof r[k] === 'number' && Number.isFinite(r[k] as number),
      );
      const boolsOk = typeof r['crit'] === 'boolean' && typeof r['fumble'] === 'boolean';
      const dvOk = r['dv'] === undefined || (typeof r['dv'] === 'number' && Number.isFinite(r['dv'] as number));
      const hitOk = r['hit'] === undefined || typeof r['hit'] === 'boolean';
      const explOk = r['explodingD10'] === undefined || (typeof r['explodingD10'] === 'number' && Number.isFinite(r['explodingD10'] as number));
      const penOk = r['penaltyD10'] === undefined || (typeof r['penaltyD10'] === 'number' && Number.isFinite(r['penaltyD10'] as number));

      if (!exprOk || !numsOk || !boolsOk || !dvOk || !hitOk || !explOk || !penOk) {
        delete gmContextSlice['roll'];
      } else {
        // Reconstruct from known keys only — prevents unknown keys reaching the LLM
        gmContextSlice['roll'] = {
          label, expression: r['expression'],
          d10: r['d10'], total: r['total'], stat: r['stat'], skill: r['skill'], modifier: r['modifier'],
          crit: r['crit'], fumble: r['fumble'],
          ...(r['dv'] !== undefined && { dv: r['dv'] }),
          ...(r['hit'] !== undefined && { hit: r['hit'] }),
          ...(r['explodingD10'] !== undefined && { explodingD10: r['explodingD10'] }),
          ...(r['penaltyD10'] !== undefined && { penaltyD10: r['penaltyD10'] }),
        };
        // #493: the opponent's roll rebuilt from its own numbers; who won follows from the two totals, never from the client
        // (an unusable opponent leaves the result out)
        if (Object.hasOwn(r, 'opposed') && r['opposed'] !== undefined) {
          const opposed = readOpposedBlock(r['opposed']);
          const roll = gmContextSlice['roll'] as Record<string, unknown>;
          delete roll['dv'];
          delete roll['hit'];
          if (opposed !== null) {
            roll['hit'] = playerWinsOpposed(opposed.side, r['total'] as number, opposed.total);
            roll['opposed'] = opposed;
          }
        }
        // #504: what a Charismatic Impact check was for; the person by their record in this campaign, never by a name from the client
        const impact = readImpactBlock(Object.hasOwn(r, 'impact') ? r['impact'] : undefined);
        if (impact !== null) {
          const { npc_id, ...check } = impact;
          const person = npc_id === undefined ? undefined : svc.npcService.list(campaignId).find((n) => n.id === npc_id);
          (gmContextSlice['roll'] as Record<string, unknown>)['impact'] = { ...check, ...(person ? { npc: person.name, fan: person.fan } : {}) };
        }
        // #468 (S1): named terms rebuilt entry by entry (<= MODIFIER_LIMITS.appliedCount, since a server-built applied
        // list adds provider terms to the 12 request terms; LABEL_RE, integer -10..10, a known source); a bad entry is
        // dropped, never the roll. A name the prompt does not take becomes `Modifier` (#764).
        // `expression` stays numeric (labels never enter it).
        const rawTerms = Object.hasOwn(r, 'modifiers') ? r['modifiers'] : undefined;
        if (Array.isArray(rawTerms)) {
          const terms: { source: string; label: string; value: number }[] = [];
          for (const t of rawTerms.slice(0, MODIFIER_LIMITS.appliedCount)) {
            if (typeof t !== 'object' || t === null || Array.isArray(t)) continue;
            const e = t as Record<string, unknown>;
            const named = Object.hasOwn(e, 'label') ? e['label'] : undefined;
            const value = Object.hasOwn(e, 'value') ? e['value'] : undefined;
            const source = ROLL_MODIFIER_SOURCES.find((s) => Object.hasOwn(e, 'source') && s === e['source']);
            if (typeof named !== 'string' || source === undefined) continue;
            // #764: such a name costs the term its name, never its value
            const plain = named.replace(/[®™©℠]/gu, '');
            const label = LABEL_RE.test(plain) ? plain : 'Modifier';
            if (typeof value !== 'number' || !Number.isInteger(value)
              || value < MODIFIER_LIMITS.value[0] || value > MODIFIER_LIMITS.value[1]) continue;
            // #470/#471: server-derived sources (wound, quality, aimed, luck) are never taken from the client;
            // such a term is client-reported (gm). `program` stays: the app's netrunning rolls carry it.
            terms.push({ source: SERVER_DERIVED_SOURCES.has(source) ? 'gm' : source, label, value });
          }
          gmContextSlice['roll'].modifiers = terms;
        }
      }
    }

    untilAnswered(res, gmWrites(campaignId)); // #789: no undo between this message and its answer
    svc.chatService.persistMessage(campaignId, sessionId, 'player', content);

    const history = svc.chatService.getHistory(campaignId, sessionId);

    // Resolve beat_chart early so beat-type RAG query can run in parallel with player-message query.
    let beatChart: BeatChart | null = null;
    try {
      const session = await svc.sessionManager.getSession(sessionId);
      const stored = readStoredChart(session?.beat_chart); // a chart that breaks the rules is no chart (#632)
      if (stored) {
        const text = (value: string, max: number) => capCodePoints(stripHtml(value), max);
        beatChart = {
          ...stored,
          beats: stored.beats.map((b) => ({ ...b, subtype: text(b.subtype, BEAT_LIMITS.subtype), summary: text(b.summary, BEAT_LIMITS.summary) })),
        };
      }
    } catch {
      // non-fatal
    }

    // For long messages, distill a focused RAG query via LLM rather than truncating.
    // Short messages (≤1000 chars) go straight through — no extra latency.
    let ragQuery = content;
    if (content.length > 1000) {
      const { text } = await svc.llmClient.complete(
        'You extract concise search queries from TTRPG player messages. Return ONLY a search query of 50-150 words capturing the key rules, lore, or game-state topics in the message. No explanation, no preamble.',
        content,
      ).catch(() => ({ text: content.slice(0, 1000) }));
      ragQuery = text.trim().slice(0, 1000);
    }

    const currentBeat = beatChart?.beats[beatChart.current_index];
    const beatTypeQuery = currentBeat ? BEAT_TYPE_QUERIES[currentBeat.type] : null;
    const playerRagMaxLen = beatTypeQuery ? 2000 : 4000;

    const place = await svc.placeService.current(campaignId).catch(() => null); // #636
    const street = await svc.streetEncounterService.forGM(campaignId).catch(() => null); // #638

    const character = await svc.campaignManager.exportCharacter(campaignId);
    // #504: what fans do at this rank, when the message may be about them
    const impact = character ? impactForGM(character, svc.gameDataService.getRoleAbilities()) : undefined;
    const fansQuery = impact && aboutFans(content, svc.npcService.list(campaignId).filter((n) => n.fan).map((n) => n.name)) ? impactQuery(impact.rank) : null;
    /** A search of its own for one topic; an answer without a chunk is only an empty frame. */
    const lookUp = (query: string | null): Promise<string> => (query === null ? Promise.resolve('')
      : svc.ragSearch.getGMContext({ query, mmr_lambda: MMR_LAMBDA_DEFAULT }, 2000).then((found) => (found.includes('<chunk') ? found : '')).catch(() => ''));

    const [playerRagContext, beatRagContext, ratingContext, fansContext] = await Promise.all([
      svc.ragSearch.getGMContext({ query: ragQuery, mmr_lambda: MMR_LAMBDA_DEFAULT }, playerRagMaxLen, { mapLegends: true }),
      beatTypeQuery
        ? svc.ragSearch.getGMContext({ query: beatTypeQuery, mmr_lambda: MMR_LAMBDA_DEFAULT }, 2000).catch(() => '')
        : Promise.resolve(''),
      lookUp(place?.threat_rating ? threatRatingQuery(place.threat_rating) : null), // What the book says of the rating of this place
      lookUp(fansQuery),
    ]);
    ragContext = [playerRagContext, beatRagContext, ratingContext, fansContext].filter(Boolean).join('\n');
    const skillBonuses = svc.combatService.skillBonuses(campaignId);
    const skillChips = svc.combatService.chipGear(campaignId).chips;
    const speedware = await svc.combatService.getSpeedware(campaignId).catch(() => null);
    const inventoryCharId = svc.campaignManager.getCampaignCharacterId(campaignId);
    const inventory = inventoryCharId ? svc.inventoryService.getInventory(inventoryCharId) : [];
    // Inject live balance from character_money table so the GM always sees the current
    // eurobuck value after any prior mutations this session have been applied.
    const liveBalance = inventoryCharId ? svc.inventoryService.getBalance(inventoryCharId) : null;
    // Reputation/heat is ambient world state — always included server-side so the GM
    // is aware regardless of which UI windows the player has open.
    const reputation = await svc.reputationService.getReputation(campaignId).catch(() => null);
    const netrunState = await svc.netrunningService.getNetrunStatus(campaignId).catch(() => null);
    const defenses = await svc.netrunningService.getDefenses(campaignId, true).catch(() => []);
    const rawArchList = await svc.netrunningService.listArchitecturesWithMeta(campaignId).catch(() => []);
    const architectureList = rawArchList.map((a) => ({
      ...a,
      difficulty: a.difficulty ?? DEFAULT_NET_RATING,
      ...(a.display        ? { display:        stripHtml(a.display)        } : {}),
      ...(a.associated_npc ? { associated_npc: stripHtml(a.associated_npc) } : {}),
      ...(a.location       ? { location:       stripHtml(a.location)       } : {}),
    }));
    // Compact projection: strip AI flavor text and cap encounter_log to prevent prompt bloat.
    // available_programs injected here only during active dives — saves ~2800 tokens on non-netrun turns.
    const netrunCompact = netrunState?.active ? await (async () => {
      // O1: Filter catalog to only programs/ICE relevant to THIS run.
      // Player programs: what's loaded on their cyberdeck.
      // Architecture ICE: what's present on the floors of this architecture.
      // Sending the full ~35-entry catalog every turn was ~2,000 wasted tokens.
      const rawPrograms = svc.gameDataService.getPrograms() as Array<Record<string, unknown>>;
      const playerProgramNames = new Set(netrunState.programs.map((p) => p.name));
      const archIceNames = new Set(netrunState.floors.flatMap((f) => f.ice.map((i) => i.name)));
      const enemies = activeRunners(netrunState.netrunners);
      const enemyProgramNames = new Set(enemies.flatMap((r) => r.programs.map((p) => p.name)));
      const available_programs = rawPrograms
        .filter((p) => [playerProgramNames, enemyProgramNames, archIceNames].some((names) => names.has(p.name as string)))
        .map((p) => ({
          name: p.name,
          type: p.type,
          class: p.class,
          ...(p.stats ? { stats: p.stats } : {}),
          effect: p.effect,
        }));

      // Dive history from prior visits — injected unconditionally to break the 20-msg history limit
      const archHistory = netrunState.architecture_name
        ? await svc.netrunningService.getDiveHistory(campaignId, netrunState.architecture_name)
            .catch(() => null)
        : null;

      const pursuitMore = pursuitSummary(netrunState.floors).more;
      const floorDvs = netrunState.floors.map((f) => svc.netrunningService.floorDvOf(netrunState, f));
      return {
      available_programs,
      active: netrunState.active,
      current_floor: netrunState.current_floor,
      floor_count: netrunState.floor_count,
      terminal_floor_levels: netrunState.terminal_floor_levels,
      turn_number: netrunState.turn_number,
      interface_rank: netrunState.interface_rank,
      net_actions_remaining: netrunState.net_actions_remaining,
      net_actions_per_turn: netrunState.net_actions_per_turn,
      ...(netrunState.turn_action ? { turn_action: netrunState.turn_action } : {}),
      ...(netrunState.blind_in_meatspace ? { blind_in_meatspace: true } : {}),
      ...(netrunState.slide_failed_this_turn ? { slide_used: true } : {}),
      brain_damage: netrunState.brain_damage,
      pursuing_ice: netrunState.pursuing_ice,
      // #395: every pursuer acts; the GM sees the first 20 names (pursuing_ice) and the count of the rest
      ...(pursuitMore > 0 ? { pursuing_ice_more: pursuitMore } : {}),
      status_effects: netrunState.status_effects,
      programs: netrunState.programs.map(({ id, name, type, status, rez, used_this_round, used_this_run, lies_on, sent }) => ({
        id, name, type, status, rez, ...(used_this_round ? { used_this_round: true } : {}), ...(used_this_run ? { used_this_run: true } : {}),
        ...(lies_on !== undefined ? { lies_in_wait_on: lies_on } : {}), ...(sent ? { hunts: sent.target } : {}),
      })),
      ...(enemies.length > 0 ? { netrunners: enemies.map(({ id, name, interface: rank, hp, programs, hardware, status_effects = [], timed_penalties }) => ({
        id, name, interface: rank, hp, programs: programs.map((p) => ({ name: p.name, status: p.status, ...(p.rez ? { rez: p.rez } : {}) })),
        // #580
        ...(hardware?.length ? { hardware } : {}),
        ...(status_effects.some((e) => e.type === 'cyberdeck_fire') ? { on_fire: true } : {}),
        ...(isLocked({ status_effects, turn_number: netrunState.turn_number }) ? { held: true } : {}),
        ...(timed_penalties?.length ? { lowered: timedPenaltiesForGM(timed_penalties) } : {}),
      })) } : {}),
      ...(netrunState.hardware?.length ? { hardware: netrunState.hardware.map((h) => h.name) } : {}),
      ...(netrunState.saved_programs?.length ? { saved_programs: netrunState.saved_programs.map((p) => p.name) } : {}),
      access_range_m: accessRangeM(netrunState.hardware, (name) => svc.gameDataService.getProgramByName(name)),
      difficulty: netrunState.difficulty ?? DEFAULT_NET_RATING,
      scouted_floors: netrunState.scouted_floors,
      ...(netrunState.cloak_dv === undefined ? {} : { cloak_dv: netrunState.cloak_dv }),
      ...(netrunState.virus ? { virus: netrunState.virus } : {}),
      ...(netrunState.viruses?.length ? { viruses: netrunState.viruses.map(({ id, changes, dv }) => ({ id, changes, dv })) } : {}),
      floors: netrunState.floors.map(({ level, floor_type, ice, demon, files, controls, defenses, data, value, identified, control, operated, broken }, i) => ({
        level, floor_type,
        // #573: the GM knows the DVs, the player does not
        ...(floorDvs[i] === undefined ? {} : { dv: floorDvs[i] }),
        ...(floor_type === 'password' ? { opened: !passwordCloses(netrunState.floors[i]) } : {}),
        // id lets the GM target one of several same-name nodes and read id-keyed status_effects sources (#369)
        ice: ice.map(({ id, name, type, status, rez, per, spd, atk, def, pursuing }) => ({
          id, name, type, status, rez, per, spd, atk, def, ...(pursuing ? { pursuing: true } : {}),
        })),
        ...(demon ? { demon: { id: demon.id, name: demon.name, status: demon.status, rez: demon.rez, interface: demon.interface, net_actions: demon.net_actions, combat_number: demon.combat_number, waits_for: demon.waits_for } } : {}),
        ...(files?.length ? { files: files } : {}),
        ...(controls?.length ? { controls: controls } : {}),
        ...(defenses?.length ? { defenses } : {}), // #581: their state is in `defenses` of the world state once they are in play
        // #574: what the GM needs to tell of a File and a Control Node
        ...(data ? { data } : {}), ...(value ? { value } : {}), ...(identified ? { identified } : {}),
        ...(netrunState.current_loot_log?.some((l) => l.floor === level) ? { loot_logged: true } : {}),
        ...(control ? { control } : {}), ...(operated ? { operated } : {}), ...(broken ? { broken } : {}),
      })),
      encounter_log: netrunState.encounter_log.slice(-20),
      ...(archHistory ? { dive_history: archHistory } : {}),
      };
    })() : deathOf(character) === null && isBurning(netrunState, inventoryCharId)
      ? { active: false, status_effects: netrunState!.status_effects.filter((e) => e.type === 'cyberdeck_fire') } // #569
      : null;
    // #568: what happened in a run that ended since the GM last spoke, once
    // (in any session: a new one brings nothing up again; from the message they answered, so nothing is missed while they write).
    // The time of that answer first, in its own step: a campaign can have thousands of messages.
    const lastSpoke = (svc.db.getDatabase().prepare(`
      SELECT COALESCE((SELECT MAX(p.created_at) FROM messages p WHERE p.campaign_id = @id AND p.role = 'player' AND p.created_at <= a.at), a.at) AS at
      FROM (SELECT MAX(created_at) AS at FROM messages WHERE campaign_id = @id AND role = 'assistant' AND ${GM_REPLY_SQL}) a`).get({ id: campaignId }) as { at: string | null }).at ?? undefined;
    const netrunEnded = netrunState && !netrunState.active && lastSpoke
      ? await svc.netrunningService.endedSince(campaignId, netrunState, lastSpoke).catch(() => null)
      : null;
    const repairs = svc.combatService.repairsForGM(campaignId); // #495
    // #622, #24: the whole job, what the player does not know yet included; the one they have open first when space is short
    const { jobs, ended: jobsEnded, openGig } = await svc.missionService.getMissionStatus(campaignId)
      .then((state) => ({ ...jobsForGM(state, openMission), openGig: readingForGM(state, openMission) })).catch(() => ({ jobs: [], ended: [], openGig: null }));
    if (openGig) gmContextSlice = { ...gmContextSlice, missions: openGig };
    const nightMarket = await svc.nightMarketService.get(campaignId).catch(() => null); // #620
    const { therapy, treatments, trauma, bodysculpting, harvest, hospital, falls, crashes, vehicleNews, doses } = await svc.combatService.treatmentsForGM(campaignId, lastSpoke) // #556, #557: each once
      .catch(() => ({ therapy: undefined, treatments: undefined, trauma: undefined, bodysculpting: undefined, harvest: undefined, hospital: undefined, falls: undefined, crashes: undefined, vehicleNews: undefined, doses: undefined }));
    const facedown = facedownForGM(svc.encounterService.facedowns.read(campaignId), lastSpoke); // #626
    const humanityEvents = inventoryCharId ? humanityEventsForGM(svc.gameDataService.getMedicalServices()) : undefined;
    const serviceList = inventoryCharId ? servicesForGM(svc.gameDataService.getEconomy()) : undefined; // #623
    const selling = inventoryCharId ? sellingForGM(svc.gameDataService.getEconomy()) : undefined; // #621
    // NPC context injection — inject compact summaries for AI GM awareness
    let npcContext: NpcGMSummary[] = [];
    try {
      npcContext = svc.npcService.listForGMContext(campaignId);
    } catch {
      // Non-fatal — GM proceeds without NPC context if query fails
    }

    // Active NPC detection — elevate mentioned NPCs to full context
    interface ActiveNpcContext {
      name: string;
      relationship: string;
      attitude_score: number;
      organization?: string;
      position?: string;
      role_ability?: ReturnType<typeof npcRoleForGM>;
      personality_traits?: string[];
      backstory?: string;
      notes?: string;
      favors_owed?: number;
      recent_interactions?: string[];
      pending_pipeline?: string[];
      fan?: true;
    }

    let activeNpcContexts: ActiveNpcContext[] = [];
    try {
      const playerMessage = (req.body as { content?: string }).content ?? '';
      const msgSlice = playerMessage.slice(0, 2000);
      if (msgSlice.trim() && npcContext.length > 0) {
        // list() is synchronous — no await
        const allNpcs = svc.npcService.list(campaignId);
        const mentioned = allNpcs.filter((npc) => {
          const escaped = npc.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return new RegExp(`\\b${escaped}\\b`, 'i').test(msgSlice); // nosemgrep: detect-non-literal-regexp -- server-side SQLite data, fully escaped, maxLength:100 schema-enforced
        });
        if (mentioned.length > 0) {
          activeNpcContexts = mentioned.map((npc) => {
            // listInteractions() is synchronous — no await
            const interactions = svc.npcService
              .listInteractions(campaignId, npc.id)
              .slice(0, 5)
              .map((i) => i.summary);
            // Pull unresolved intel attributed to this NPC so the GM knows what deals are open
            const pendingIntel = svc.intelService
              .listForNpc(campaignId, npc.id)
              .map((i) => i.description);
            // backstory and notes are sanitized at write time by NpcService.create() (Step 1a)
            return {
              name: npc.name,
              relationship: npc.relationship,
              attitude_score: npc.attitude_score,
              ...(npc.organization        && { organization: npc.organization }),
              ...(npc.position            && { position: npc.position }),
              ...(npc.role                && { role_ability: npcRoleForGM(npc) }),
              ...(npc.personality_traits?.length && { personality_traits: npc.personality_traits }),
              ...(npc.backstory           && { backstory: npc.backstory.slice(0, 400) }),
              ...(npc.notes               && { notes: npc.notes.slice(0, 300) }),
              ...(npc.fan                 && { fan: true as const }),
              ...(npc.favors_owed !== 0   && { favors_owed: npc.favors_owed }),
              ...(interactions.length     && { recent_interactions: interactions }),
              ...(pendingIntel.length     && { pending_pipeline: pendingIntel }),
            };
          });
        }
      }
    } catch {
      // Non-fatal — chat proceeds without active NPC enrichment
    }

    // #634: a stock opponent only when the message is about one
    const statBlocks = statBlocksForGM(content, npcTemplates(blockCatalog(svc.gameDataService)));

    // O2: GM-relevant inventory fields only (see projectInventoryForGM).
    const rides = new Map((inventoryCharId ? svc.inventoryService.getVehicles(inventoryCharId) : []).map((v) => [v.inventory_id, v]));
    const inventoryCompact = projectInventoryForGM(inventory, cachedCyberwareLookup(svc.gameDataService.getCyberware()), svc.inventoryService.magazineSizes(inventory), (row) => svc.inventoryService.exoticLines(row), (row) => svc.inventoryService.batteryLeft(row), svc.inventoryService.attachmentItem,
      inventoryCharId ? svc.combatService.framesOf(campaignId, { netrun_state: netrunState ?? undefined }) : [], (row) => rides.get(row.id) ?? null); // #610, #588

    // Inject session IP moments so the GM has a full-session arc for SESSION_OUTCOME assessment,
    // regardless of the 20-message context window.
    let sessionMoments: Array<{ playstyle: string; tier: number; note: string }> = [];
    if (sessionId) {
      try {
        sessionMoments = svc.ipService.getMoments(campaignId, sessionId)
          .map(m => ({ playstyle: m.playstyle, tier: m.tier, note: m.note }));
      } catch {
        // non-fatal
      }
    }

    // Inject session beats so the GM has the full narrative arc for SESSION_OUTCOME and
    // to avoid re-emitting beats already logged this session.
    let sessionBeats: Array<{ type: string; description: string; outcome?: string }> = [];
    if (sessionId) {
      try {
        sessionBeats = svc.sessionBeatService.getBeats(campaignId, sessionId)
          .map(b => ({
            type: b.type,
            description: b.description,
            ...(b.outcome ? { outcome: b.outcome } : {}),
          }));
      } catch {
        // non-fatal
      }
    }

    const death = deathOf(character);
    const exposed = death === null ? readExposure(character?.exposed) : null; // #538
    const stasis = death === null ? readStasis(character?.stasis) : null; // #540
    const drugs = death === null ? drugEffects({ drugged: readDrugged(character?.drugged) }) : [];
    const street_drugs = death === null ? readActiveDrugs(character?.street_drugs) : []; // #611
    const worldStateJson = JSON.stringify({
      campaign_id: campaignId,
      session_id: sessionId,
      date: dateText(dateOf(svc.campaignManager.gameTime(campaignId))), // #618
      ...(place ? { place } : {}), // #636
      ...(street ? { street_encounter: street } : {}), // #638
      ...(await svc.consequenceService.forGM(campaignId, lastSpoke).catch(() => undefined)), // #849
      // #479: role_ability_name is always set last, so a stored value never reaches the GM (undefined: no key)
      character: character && {
        ...character,
        ...(liveBalance !== null ? { money: liveBalance } : {}),
        role_ability_name: roleAbilityName(character.role),
        ...rolesForGM(character), // #501, #503: every Role, and what the GM can ask a check of
        role_ranks: undefined,
        charismatic_impact: impact, // #504
        combat_awareness: inventoryCharId ? awarenessForGM(character, svc.gameDataService.getRoleAbilities()) : undefined, // #505: as it counts now
        // #317: the list as bought at creation; with a character row [WORLD STATE].inventory says what is in the body and works
        // #522: likewise a weapon's rounds, which are in its `magazine` there
        ...(inventoryCharId ? {
          cyberware: undefined, weapons: !Array.isArray(character.weapons) ? undefined : character.weapons.map((w) => (typeof w === 'string' ? w : { ...w, ammo: undefined })),
        } : {}),
        // #487: bookkeeping for a changed maximum, not HP the GM can use
        hp: character.hp && { ...character.hp, carried_damage: undefined },
        // #488: what is left of the Luck Pool, always computed (undefined: no key)
        current_luck: currentLuck(character) ?? undefined,
        // #483: rebuilt the same way (undefined: no key)
        patron: patronForGM(character.patron, inventoryCharId ? ensurePatronHold(svc.db.getDatabase(), inventoryCharId) : null), // #641: with what the patron has over them
        // #490: short grouped lines instead of the stored entries (undefined: no key)
        lifepath_record: lifepathForGM(character.lifepath_record),
        // #531: of what the character died (undefined: no key)
        dead: death ?? undefined,
        unconscious: death === null && character.unconscious !== undefined ? 'for a minute' : undefined,
        // #570: rebuilt the same way (undefined: no key)
        timed_penalties: timedPenaltiesForGM(character.timed_penalties),
        // #538: rebuilt the same way (undefined: no key)
        exposed: exposed ? { hp_each_day: diceText(exposed) } : undefined,
        drugged: drugs.length > 0 ? drugs : undefined, // #539
        street_drugs: street_drugs.length > 0 ? street_drugs.map(({ name, hours_left }) => ({ name, hours_left })) : undefined,
        drug_effects: death === null ? drugEffectsForGM(svc.combatService.drugsNow({ character }), character.name ?? 'The character') : undefined, // #612
        stasis: stasis ? { device: stasis.name, device_hp: stasis.hp, ...(stasis.hours === undefined ? {} : { hours_left: stasis.hours }) } : undefined, // #540
        // #556: the drugs the character got clean of within a year (undefined: no key)
        addiction_recovery: recoveryView(character.addiction_recovery),
        // #557: how far the cyberpsychosis has gone, and who plays the character (undefined: no key)
        gm_controlled: undefined,
        // #616: the paid Lifestyle and the home, with what the catalog says about them (undefined: no key)
        living: livingForGM(character.living, svc.gameDataService.getEconomy(), lastSpoke, death === null),
        unpaid_this_month: death !== null ? undefined : unpaidForGM(character.living, dateOf(svc.campaignManager.gameTime(campaignId)), svc.gameDataService.getEconomy()), // #618
        cyberpsychosis: cyberpsychosisForGM(character, inventoryCharId !== null),
        // #548: what the character's Speedware does now (undefined: no key)
        speedware: speedware ?? undefined,
        // #549: what the cyberware adds to Skills (undefined: no key)
        skill_bonuses: skillBonuses.length > 0 ? skillBonuses : undefined,
        // #550: the Skills on Skill Chips (undefined: no key)
        skill_chips: skillChips.length > 0 ? skillChips : undefined,
        // #584: when a trap's ends, without the id of the fight
        ...(Array.isArray(character.critical_injuries) ? {
          critical_injuries: character.critical_injuries.map((i) => (i?.until ? { ...i, until: `until Round ${i.until.round}` } : i)),
        } : {}),
      },
      inventory: inventoryCompact,
      // #625: the level with its deed and the newest awards; the whole log is for the sheet
      reputation: reputation && { ...reputationForGM(reputation), faction_modifiers: reputation.faction_modifiers, corpo_heat: reputation.corpo_heat },
      ...(facedown                     ? { facedown }                         : {}), // #626
      ...(npcContext.length > 0        ? { npcs: npcContext }               : {}),
      ...(activeNpcContexts.length > 0 ? { active_npcs: activeNpcContexts } : {}),
      ...(architectureList.length > 0  ? { net_architectures: architectureList } : {}),
      ...(netrunCompact                 ? { netrun_state: netrunCompact }    : {}),
      ...(netrunEnded                   ? { netrun_ended: netrunEnded }      : {}),
      ...(defenses.length > 0           ? { defenses }                       : {}),
      ...(repairs.length > 0            ? { repairs }                        : {}),
      ...(therapy                       ? { therapy }                        : {}),
      ...(treatments                    ? { treatments }                     : {}),
      ...(falls                         ? { falls }                          : {}), // #538
      ...(crashes                       ? { vehicle_crashes: crashes }       : {}), // #591
      ...(vehicleNews                   ? { vehicle_security: vehicleNews }  : {}), // #593
      ...(doses                         ? { doses }                          : {}), // #539
      ...(trauma                        ? { trauma }                         : {}),
      ...(bodysculpting                 ? { bodysculpting }                  : {}),
      ...(harvest                       ? { harvest }                        : {}),
      ...(hospital                      ? { hospital }                       : {}),
      ...(serviceList                   ? { services: serviceList }          : {}),
      ...(statBlocks                    ? { stat_blocks: statBlocks }        : {}), // #634
      ...(selling                       ? { selling }                        : {}),
      ...(jobs.length > 0               ? { jobs }                           : {}),
      ...(jobsEnded.length > 0          ? { jobs_ended: jobsEnded }          : {}),
      ...(nightMarket                   ? { night_market: nightMarketForGM(nightMarket) } : {}),
      ...(humanityEvents                ? { humanity_events: humanityEvents } : {}),
      ...(sessionMoments.length > 0    ? { session_moments: sessionMoments } : {}),
      ...(sessionBeats.length > 0      ? { session_beats: sessionBeats }    : {}),
      ...(beatChart                    ? { beat_chart: beatChart }           : {}),
      combat: turnSummary(svc, campaignId, netrunState?.active ? netrunState : { floors: [], programs: [] }, character),
    });

    systemPrompt = await svc.chatService.buildSystemPrompt(
      history,
      gmContextSlice,
      ragContext,
      worldStateJson,
      tableRules(svc.db, campaignId), // #643
    );
  } catch (error) {
    return next(error);
  }

  // ── SSE zone: headers committed — errors must be written as SSE events ─────
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  let activeStream: ReturnType<typeof svc.llmClient.completeStream> | null = null;
  req.on('close', () => { activeStream?.abort(); });

  try {
    const fullChunks: string[] = [];
    const startMs = Date.now();

    activeStream = svc.llmClient.completeStream(systemPrompt, content, (text) => {
      fullChunks.push(text);
      res.write(`data: ${JSON.stringify({ type: 'chunk', text })}\n\n`);
    });

    const { inputTokens, outputTokens } = await activeStream.promise;

    const fullContent = fullChunks.join('');
    const latency_ms = Date.now() - startMs;

    const ragChunks = (ragContext.match(/<chunk[^>]*>([\s\S]*?)<\/chunk>/g) ?? []).map((c) => ({
      source_id: (c.match(/source="([^"]*)"/) ?? [])[1] ?? '',
      chunk_id: '',
      content: c.replace(/<[^>]+>/g, '').trim(),
      score: parseFloat((c.match(/relevance="([^"]*)"/) ?? [])[1] ?? '0'),
    }));

    const assistantMsg = svc.chatService.persistMessage(
      campaignId,
      sessionId,
      'assistant',
      fullContent,
      {
        retrieval: { query: content, chunks: ragChunks },
        tokens: { prompt: inputTokens, completion: outputTokens },
        latency_ms,
      },
    );

    res.write(`data: ${JSON.stringify({ type: 'done', messageId: assistantMsg.id })}\n\n`);
    res.end();

    // Non-blocking: auto-name session on first complete exchange (2 messages = one player + one GM)
    const msgCount = svc.chatService.getHistory(campaignId, sessionId).length;
    if (msgCount === 2) {
      void svc.llmClient.complete(
        `Generate a brief, evocative title (3-7 words) for this Cyberpunk Red TTRPG session. Return only the title, no explanations.\n${tableRules(svc.db, campaignId)}`,
        `First exchange:\n\nPlayer: ${stripProtocolFences(content)}\n\nGM: ${stripProtocolFences(fullContent)}\n\nGenerate only the title.`
      ).then(({ text }) => svc.sessionManager.autoNameSession(sessionId, text.trim().slice(0, 100)))
        .catch(() => { /* non-critical */ });
    }
  } catch (streamErr) {
    // #477 security review: never stream raw exception text to the client (CLAUDE.md sanitised errors); AppError text
    // is ours, anything else is the fixed fallback. The full error goes to the server log only.
    console.error('[chat] stream failed:', streamErr instanceof Error ? streamErr.name : typeof streamErr);
    const message = publicErrorMessage(streamErr, 'Stream failed');
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ type: 'error', message })}\n\n`);
      res.end();
    }
  }
});

// ── GET /api/chat/:campaignId/messages ────────────────────────────────────

router.get('/:campaignId/messages', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    validateCampaignId(req.params.campaignId);

    const sessionId = req.query['session_id'];
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new ValidationError('session_id query param is required');
    }
    if (!isValidUUID(sessionId)) throw new ValidationError('Invalid session ID format');

    const messages = svc.chatService.getHistory(req.params.campaignId, sessionId, undefined, true);
    res.json({ messages });
  } catch (error) {
    next(error);
  }
});

// ── GET /api/chat/:campaignId/export-training-data ────────────────────────

router.get('/:campaignId/export-training-data', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    validateCampaignId(req.params.campaignId);

    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Content-Disposition', `attachment; filename="training-${req.params.campaignId}.jsonl"`);

    for await (const line of svc.chatService.exportTrainingData(req.params.campaignId)) {
      res.write(line);
    }
    res.end();
  } catch (error) {
    next(error);
  }
});

/** The fields the client may change, each with its own type (a fixed 400 otherwise). */
function readFeedback(body: unknown): Partial<MessageFeedback> {
  const valid: Record<keyof MessageFeedback, (v: unknown) => boolean> = {
    regenerated: (v) => typeof v === 'boolean',
    follow_up_length: (v) => Number.isSafeInteger(v) && (v as number) >= 0,
    explicit_rating: (v) => v === null || v === 1 || v === -1,
  };
  if (typeof body !== 'object' || body === null || Array.isArray(body)
    || !Object.entries(body).every(([k, v]) => Object.hasOwn(valid, k) && valid[k as keyof MessageFeedback](v))) {
    throw new ValidationError('Invalid feedback');
  }
  return body;
}

// ── PATCH /api/chat/:campaignId/messages/:id/feedback ────────────────────

router.patch('/:campaignId/messages/:id/feedback', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    validateCampaignId(req.params.campaignId);

    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid message ID format');

    if (!svc.chatService.updateFeedback(req.params.campaignId, req.params.id, readFeedback(req.body))) throw new NotFoundError('Message');
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

export default router;
