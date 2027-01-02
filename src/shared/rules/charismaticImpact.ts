/**
 * Charismatic Impact of a Rockerboy (#504, Core Rulebook PDF p.145, FAQ p.2), pure, shared by server and renderer: rank + 1d10
 * against a DV that goes by the size of the audience, to make somebody a fan or to ask fans for a favor. Never in a fight, and
 * nobody who actively dislikes the character becomes a fan. The DVs are the `impact` rows of the catalog, read when they are
 * needed; who is a fan, and whether a favor is within the rank, is the GM's.
 */
import { AUDIENCES } from '../types/gamedata.js';
import type { Audience, RoleAbilityRow } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { isValidUUID } from '../utils/uuid.js';
import { rankIn } from './roleRanks.js';

export const IMPACT_ROLE = 'Rockerboy';
/** `win`: make them fans; `favor`: ask fans for something. */
export const IMPACT_ACTS = ['win', 'favor'] as const;
export type ImpactAct = typeof IMPACT_ACTS[number];
/** As long as an NPC record's name can be. */
const NAME_MAX = 100;

/** Fixed texts; what was sent is never repeated in them. */
export const IMPACT_ERRORS = {
  INVALID: 'Invalid Charismatic Impact check',
  NOT_THIS_CHECK: 'impact goes with a Charismatic Impact check of a campaign, without interface_ability or opposed',
  ROLE: 'Only a Rockerboy has Charismatic Impact',
  IN_FIGHT: 'Charismatic Impact does not work in a fight',
  NO_DV: 'The DV for this audience is not in the imported rulebooks, and nobody named one',
  NOT_A_FAN: 'They are not marked as a fan, and only fans do favors. Who is a fan is the GM\'s word: mark them in the NPC window',
} as const;

/** What the check is for. One known person only as an audience of one: by id, or by the name the GM used. */
export interface ImpactRequest { act: ImpactAct; audience: Audience; npc_id?: string; npc?: string }
/** What came of it. `fan`: as they are now. `dislikes`: they cannot be won, whatever was rolled. */
export interface ImpactOutcome { act: ImpactAct; audience: Audience; dv: number; npc?: { id: string; name: string; fan: boolean; dislikes?: true } }
/** The part of a roll in the chat: no free text. */
export interface ImpactBlock { act: ImpactAct; audience: Audience; npc_id?: string; dislikes?: true }

export const ACT_TEXT: Record<ImpactAct, string> = { win: 'Win them over', favor: 'Ask for a favor' };
export const AUDIENCE_TEXT: Record<Audience, string> = { single: 'one person', small: 'a small group', huge: 'a huge group' };

/** The label of the roll: what and how many, never a name. */
export const impactLabel = ({ act, audience }: Pick<ImpactRequest, 'act' | 'audience'>): string =>
  `Charismatic Impact: ${act === 'win' ? 'win over' : 'a favor from'} ${AUDIENCE_TEXT[audience]}`;

/** The DV by audience; null unless the catalog has all three: nobody knows then which table it is (#252). */
export function impactDvs(rows: readonly RoleAbilityRow[]): Record<Audience, { dv: number; up_to?: number }> | null {
  const found = AUDIENCES.map((a) => rows.find((r) => r.kind === 'impact' && r.audience === a));
  if (found.some((r) => r === undefined)) return null;
  return Object.fromEntries(found.map((r) => {
    const { audience, dv, up_to } = r as Extract<RoleAbilityRow, { kind: 'impact' }>;
    return [audience, { dv, ...(up_to === undefined ? {} : { up_to }) }];
  })) as Record<Audience, { dv: number; up_to?: number }>;
}

/** Whether somebody actively dislikes the character, as their record says. */
export const dislikes = (npc: { relationship?: unknown }): boolean => npc.relationship === 'hostile' || npc.relationship === 'enemy';

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (v: Record<string, unknown>, k: string): unknown => (Object.hasOwn(v, k) ? v[k] : undefined);
const lower = (v: unknown): unknown => (typeof v === 'string' ? v.trim().toLowerCase() : v);

function nameOf(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 2000) return undefined;
  return capCodePoints(stripInvisible(v).replace(/\s+/g, ' ').trim(), NAME_MAX).trim() || undefined;
}

/** The `impact` of a request: known fields only, else null (the route's fixed 400). */
export function readImpact(raw: unknown): ImpactRequest | null {
  if (!isRec(raw) || Object.keys(raw).some((k) => !['act', 'audience', 'npc_id', 'npc'].includes(k))) return null;
  const act = IMPACT_ACTS.find((a) => a === own(raw, 'act'));
  const audience = AUDIENCES.find((a) => a === own(raw, 'audience'));
  if (!act || !audience) return null;
  const out: ImpactRequest = { act, audience };
  const [id, npc] = [own(raw, 'npc_id'), own(raw, 'npc')];
  if (id === undefined && npc === undefined) return out;
  if (audience !== 'single' || (id !== undefined && npc !== undefined)) return null;
  if (id !== undefined) return isValidUUID(id) ? { ...out, npc_id: id as string } : null;
  const name = nameOf(npc);
  return name === undefined ? null : { ...out, npc: name };
}

/** The `impact` of a GM's ROLL_REQUEST: an unusable name is left out; without act and audience there is none. The GM knows no ids. */
export function readGmImpact(raw: unknown): ImpactRequest | null {
  if (!isRec(raw)) return null;
  const act = IMPACT_ACTS.find((a) => a === lower(own(raw, 'act')));
  const audience = AUDIENCES.find((a) => a === lower(own(raw, 'audience')));
  if (!act || !audience) return null;
  const npc = audience === 'single' ? nameOf(own(raw, 'npc')) : undefined;
  return { act, audience, ...(npc === undefined ? {} : { npc }) };
}

/** The `impact` of a roll in the chat, rebuilt from what a browser or a stored message says; null when it is none. */
export function readImpactBlock(raw: unknown): ImpactBlock | null {
  if (!isRec(raw)) return null;
  const act = IMPACT_ACTS.find((a) => a === own(raw, 'act'));
  const audience = AUDIENCES.find((a) => a === own(raw, 'audience'));
  if (!act || !audience) return null;
  const id = own(raw, 'npc_id');
  return {
    act, audience,
    ...(audience === 'single' && isValidUUID(id) ? { npc_id: id as string } : {}),
    ...(act === 'win' && own(raw, 'dislikes') === true ? { dislikes: true as const } : {}),
  };
}

/** For the GM, only of somebody who is a Rockerboy too: the rank, the DVs and how the app does it. */
export function impactForGM(character: object, rows: readonly RoleAbilityRow[]): { rank: number; dv_by_audience?: Record<string, number>; rules: string } | undefined {
  const rank = rankIn(character, IMPACT_ROLE);
  if (rank === null) return undefined;
  const dvs = impactDvs(rows);
  return {
    rank,
    ...(dvs ? { dv_by_audience: Object.fromEntries(AUDIENCES.map((a) => [a, dvs[a].dv])) } : {}),
    rules: 'Outside a fight the character can make people fans, and ask fans for favors; only fans do them. You decide who already is a fan: '
      + 'set "fan":true or "fan":false for them in an NPC_UPDATE (somebody new: in the NPC_MENTION); "fan":true in npcs says who is one. Ask for the check with a '
      + 'ROLL_REQUEST: "skill":"Charismatic Impact", no "stat"'
      + (dvs ? ', no "dv" (the app takes it from the audience)' : ', with the "dv" from the rulebook')
      + ', and "impact":{"act":"win" or "favor","audience":"single" or "small" or "huge","npc":"<name>"}; "npc" only for one person with a '
      + 'name. Nobody who actively dislikes the character (hostile, enemy) becomes a fan. What fans do for the character goes by the rank: see '
      + 'the Charismatic Impact ranks in the rulebook text. A favor beyond the rank fails without a roll. Fans who were won do their best for a '
      + 'favor; after a failed one the same favor cannot be asked of them for a week. In a PLAYER_ROLL or [roll] "impact" says what the check '
      + 'was; the app has marked whoever was won as a fan, and "dislikes":true means they cannot be won, whatever the total.',
  };
}

/** Finds the table of the ranks (p.145) in the rulebook. */
export const impactQuery = (rank: number): string => `Charismatic Impact rank ${rank}: what a single fan, a small group and a huge group of fans do for a Rockerboy, venues you can play`;
const ABOUT_FANS_RE = /\b(?:fans?|fandom|favou?rs?|crowds?|audiences?|gigs?|concerts?|perform(?:s|ing|ance)?|autographs?|charismatic impact)\b/i;
/** Whether a message may need it: it is about fans, or it names one. */
export function aboutFans(message: string, fans: readonly string[]): boolean {
  const text = message.slice(0, 2000);
  const folded = text.toLowerCase();
  return ABOUT_FANS_RE.test(text) || fans.some((name) => name.trim().length > 1 && folded.includes(name.trim().toLowerCase()));
}

/** What came of the check, for the player. */
export function impactResult({ act, dislikes: cannot }: Pick<ImpactBlock, 'act' | 'dislikes'>, success: boolean, name?: string): string {
  const who = name ?? 'They';
  const verb = (one: string, many: string): string => (name === undefined ? many : one);
  if (act === 'win') {
    if (cannot) return `${who} ${verb('dislikes', 'dislike')} the character and cannot be won over.`;
    return success ? `${who} ${verb('is a fan', 'are fans')} now.` : `${who} ${verb('is', 'are')} not won over.`;
  }
  return success ? `${who} ${verb('does', 'do')} their best for the favor.` : `${who} ${verb('does', 'do')} not do it, and cannot be asked for the same favor for a week.`;
}
