/**
 * #24: the Mission Board. Pure, server and UI: what a mission may hold (`readMissionAnswer`), what the player sees of it
 * (`missionView`), what the GM reads (`jobsForGM`) and what the story does to it (`applyMissionStep`). The player is never sent
 * what a mission still hides, only how much of it there is. All limits are invented.
 *
 * Objectives, secrets and complications are named by their place, from 1; secrets are counted through all people of the mission.
 * `hidden_info` never changes, and what was told is kept by its text in `revealed_info`, so a number always means the same.
 */
import type { Mission, MissionNPC, MissionObjective, MissionState } from '../types/mission.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { promptBytes } from '../utils/promptBytes.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { isValidUUID } from '../utils/uuid.js';
import { plainText } from './jobs.js';

export const MISSION_LIMITS = { open: 12, underWay: 10, name: 120, text: 300, objectives: 6, npcs: 5, facts: 3, complications: 4, rewards: 4, amount: 10, idea: 1000 } as const;
/** What `revealed_info` holds, as in the world-state schema. */
const TOLD_MAX = 100;
const ENDED_ON_BOARD = 50;

export const MISSION_ERRORS = Object.freeze({
  WRITE: 'The gig could not be written: nothing was put on the board. Try again later',
  BOARD_FULL: `The board holds ${MISSION_LIMITS.open} open gigs: take one or turn one down first`,
  JOBS_FULL: `The character has ${MISSION_LIMITS.underWay} jobs under way: finish one first`,
  STEP: 'This does not fit the job',
  PROGRESS: 'objective must be a number from 1 and status one of: pending, completed, failed',
});

// ---------------------------------------------------------------------------------------------------------------- the model's answer

export type MissionDraft = Omit<Mission, 'id' | 'type' | 'status' | 'created_at' | 'danger' | 'pay' | 'paid'>;

const text = (raw: unknown, max: number): string =>
  typeof raw === 'string' ? capCodePoints(stripInvisible(raw.replace(/\s/g, ' ')).trim(), max).trim() : '';
/** The objects of a list; a text is not read as JSON here. */
const objects = (raw: unknown): object[] => (Array.isArray(raw) ? (raw as unknown[]) : []).flatMap((v) => (typeof v === 'string' ? [] : asObject(v) ?? []));
const facts = (raw: unknown, taken: Set<string>, known: readonly string[] = []): string[] => {
  const found: string[] = [];
  for (const item of Array.isArray(raw) ? (raw as unknown[]) : []) {
    const fact = text(item, MISSION_LIMITS.text);
    if (fact === '' || taken.has(fact) || known.includes(fact) || found.length >= MISSION_LIMITS.facts) continue;
    taken.add(fact);
    found.push(fact);
  }
  return found;
};

/** A mission out of what the model wrote: own keys only, everything rebuilt and cut. Null without a name or an objective. */
export function readMissionAnswer(answer: unknown, newId: () => string): MissionDraft | null {
  const source = typeof answer === 'string' ? null : asObject(answer);
  const name = text(ownValue(source, 'name'), MISSION_LIMITS.name);
  // The first objective is what the Fixer tells: always known
  const objectives = objects(ownValue(source, 'objectives'))
    .map((o) => ({ description: text(ownValue(o, 'description'), MISSION_LIMITS.text), revealed: ownValue(o, 'revealed') === true }))
    .filter((o) => o.description !== '').slice(0, MISSION_LIMITS.objectives)
    .map((o, i): MissionObjective => ({ id: newId(), description: o.description, status: 'pending', revealed: i === 0 || o.revealed }));
  if (name === '' || objectives.length === 0) return null;
  const secrets = new Set<string>();
  const npcs = objects(ownValue(source, 'npcs')).flatMap((o): MissionNPC[] => {
    const who = text(ownValue(o, 'name'), MISSION_LIMITS.name);
    if (who === '') return [];
    const known_info = facts(ownValue(o, 'known_info'), new Set());
    // A secret stands once in the mission, and not next to the same known fact
    return [{ name: who, role: text(ownValue(o, 'role'), MISSION_LIMITS.name), known_info, hidden_info: facts(ownValue(o, 'hidden_info'), secrets, known_info) }];
  }).slice(0, MISSION_LIMITS.npcs);
  return {
    name, fixer: text(ownValue(source, 'fixer'), MISSION_LIMITS.name) || 'Unknown Fixer', objectives, npcs,
    complications: objects(ownValue(source, 'complications')).flatMap((o) => {
      const [description, chance] = [text(ownValue(o, 'description'), MISSION_LIMITS.text), ownValue(o, 'probability')];
      return description === '' ? [] : [{ description, probability: typeof chance === 'number' && chance >= 0 && chance <= 1 ? chance : 0.3, triggered: false }];
    }).slice(0, MISSION_LIMITS.complications),
    // Money comes from the danger of the job alone (#622)
    rewards: objects(ownValue(source, 'rewards')).flatMap((o) => {
      const [description, amount] = [text(ownValue(o, 'description'), MISSION_LIMITS.text), ownValue(o, 'amount')];
      if (ownValue(o, 'type') !== 'item' || description === '') return [];
      return [{ type: 'item', amount: typeof amount === 'number' && amount >= 1 ? Math.min(Math.trunc(amount), MISSION_LIMITS.amount) : 1, description }];
    }).slice(0, MISSION_LIMITS.rewards),
    revealed_info: [],
  };
}

// ---------------------------------------------------------------------------------------------------------------- what the player sees

export interface ObjectiveView { n: number; text: string; status: MissionObjective['status'] }
export interface PersonView { name: string; role: string; known: string[]; unknown: number }
export interface MissionView extends Pick<Mission, 'id' | 'name' | 'type' | 'status' | 'fixer' | 'danger' | 'pay' | 'paid' | 'created_at'> {
  objectives: ObjectiveView[];
  objectives_unknown: number;
  people: PersonView[];
  complications: string[];
  rewards: string[];
}
/** Each list has the newest first. */
export interface MissionBoard { open: MissionView[]; under_way: MissionView[]; ended: MissionView[] }

/** Whether the player knows objective `i` (from 0). The Fixer says what the job is, so the first one always is. */
export const isKnown = ({ objectives }: Pick<Mission, 'objectives'>, i: number): boolean => i === 0 || objectives[i]?.revealed === true;

/** Items only: a mission from before #622 can hold money here, which its settlement pays. */
const rewardsOf = (m: Mission): string[] => m.rewards.filter((r) => r.type === 'item').map((r) => `${r.amount > 1 ? `${r.amount} x ` : ''}${plainText(r.description)}`);
/** What this person has told and what they still know. Compared as stored, before decoding. */
function split(m: Mission, npc: MissionNPC): { told: string[]; left: string[] } {
  const told = (secret: string) => m.revealed_info.includes(secret);
  return { told: [...npc.known_info, ...npc.hidden_info.filter(told)], left: npc.hidden_info.filter((s) => !told(s)) };
}

export function missionView(m: Mission): MissionView {
  const objectives = m.objectives.flatMap((o, i) => (isKnown(m, i) ? [{ n: i + 1, text: plainText(o.description), status: o.status }] : []));
  return {
    id: m.id, name: plainText(m.name), type: m.type, status: m.status, fixer: plainText(m.fixer), created_at: m.created_at,
    ...(m.danger ? { danger: m.danger } : {}), ...(m.pay !== undefined ? { pay: m.pay } : {}), ...(m.paid !== undefined ? { paid: m.paid } : {}),
    objectives, objectives_unknown: m.objectives.length - objectives.length,
    // The people come with the job
    people: m.status === 'available' ? [] : m.npcs.map((npc) => {
      const { told, left } = split(m, npc);
      return { name: plainText(npc.name), role: plainText(npc.role), known: told.map(plainText), unknown: left.length };
    }),
    complications: m.complications.filter((c) => c.triggered).map((c) => plainText(c.description)),
    rewards: rewardsOf(m),
  };
}

export function missionBoard({ available_gigs, active_missions, completed }: MissionState): MissionBoard {
  return {
    open: available_gigs.map(missionView).reverse(),
    under_way: active_missions.map(missionView).reverse(),
    ended: completed.slice(-ENDED_ON_BOARD).map((m) => ({ ...missionView(m), people: [], complications: [] })).reverse(),
  };
}

// ---------------------------------------------------------------------------------------------------------------- what the story does

const STEP_LISTS = ['known', 'done', 'failed', 'told', 'happened'] as const;
/** Numbers from 1: objectives that became `known`, are `done` or `failed`, secrets that were `told`, complications that `happened`. */
export type MissionStep = Record<(typeof STEP_LISTS)[number], number[]>;
const STEP_MAX = 20;
const NUMBER_MAX = 1000;

/** `{"job","known"?,"done"?,"failed"?,"told"?,"happened"?}`; null when anything else is in it or it says nothing. */
export function readMissionStep(raw: object): { job: string; step: MissionStep } | null {
  if (Object.keys(raw).some((key) => key !== 'job' && !STEP_LISTS.some((k) => k === key))) return null;
  const job = ownValue(raw, 'job');
  if (typeof job !== 'string' || !isValidUUID(job)) return null;
  const step: MissionStep = { known: [], done: [], failed: [], told: [], happened: [] };
  for (const key of STEP_LISTS) {
    const list = ownValue(raw, key);
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length > STEP_MAX || !(list as unknown[]).every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= NUMBER_MAX)) return null;
    step[key] = [...new Set(list as number[])];
  }
  return STEP_LISTS.some((key) => step[key].length > 0) ? { job, step } : null;
}

/** Changes the mission, all of it or nothing. `done` and `failed` make an objective known; the newest statement counts. */
export function applyMissionStep(m: Mission, { known, done, failed, told, happened }: MissionStep): { changed: boolean } | { error: string } {
  const secrets = m.npcs.flatMap((npc) => npc.hidden_info);
  const within = (numbers: number[], list: readonly unknown[]) => numbers.every((n) => n <= list.length);
  const fresh = [...new Set(told.map((n) => secrets[n - 1]))].filter((s) => !m.revealed_info.includes(s));
  if (![known, done, failed].every((list) => within(list, m.objectives)) || !within(told, secrets) || !within(happened, m.complications)
    || done.some((n) => failed.includes(n)) || (fresh.length > 0 && m.revealed_info.length + fresh.length > TOLD_MAX)) return { error: MISSION_ERRORS.STEP };

  let changed = fresh.length > 0;
  m.revealed_info.push(...fresh);
  const objective = (n: number, status?: MissionObjective['status']) => {
    const o = m.objectives[n - 1];
    if (!isKnown(m, n - 1)) { o.revealed = true; changed = true; }
    if (status && o.status !== status) { o.status = status; o.revealed = true; changed = true; }
  };
  known.forEach((n) => objective(n));
  done.forEach((n) => objective(n, 'completed'));
  failed.forEach((n) => objective(n, 'failed'));
  for (const n of happened) {
    if (!m.complications[n - 1].triggered) { m.complications[n - 1].triggered = true; changed = true; }
  }
  return { changed };
}

// ---------------------------------------------------------------------------------------------------------------- what the GM reads

/** How many finished jobs the GM is told about, so that none is paid again. */
const ENDED_FOR_GM = 10;
/** Bytes in the prompt: what every job has, whatever it costs (its texts get shorter), and what more there is while it lasts. */
const GM_BYTES = { always: 16_000, details: 12_000 } as const;
const GM_TEXT = { objective: 150, detail: 200 } as const;

export interface JobForGM extends Pick<Mission, 'id' | 'name' | 'type' | 'fixer' | 'danger' | 'pay'> {
  objectives: { n: number; text: string; status: MissionObjective['status']; known: boolean }[];
  people?: { name: string; role: string; told: string[]; secrets: { n: number; text: string }[] }[];
  complications?: { n: number; text: string; happened: boolean }[];
  rewards?: string[];
}
export interface JobsForGM { jobs: JobForGM[]; ended: { name: string; success: boolean; paid: number }[] }

function shorten(raw: string, chars: number, bytes?: number): string {
  const short = capCodePoints(plainText(raw), chars);
  if (bytes === undefined) return short;
  let [out, used] = ['', 0];
  for (const c of short) {
    used += promptBytes(c) - 2;
    if (used > bytes) break;
    out += c;
  }
  return out;
}

/**
 * The jobs under way and the newest ones the app has settled. Every job is named with its id and its objectives; the people, the
 * complications and the rewards go in while there is space, first those of the job the player has open, then of the newest one.
 */
export function jobsForGM({ active_missions: all, completed }: MissionState, openJobId?: string): JobsForGM {
  // An older state may hold more jobs than one can take now: the newest, and the one that is open
  const surplus = all.length - MISSION_LIMITS.underWay;
  const active_missions = surplus <= 0 ? all : all.filter((m, i) => i >= surplus || m.id === openJobId);
  const share = Math.floor(GM_BYTES.always / Math.max(1, active_missions.reduce((sum, m) => sum + 2 + m.objectives.length, 0)));
  const jobs = active_missions.map((m): JobForGM => ({
    id: m.id, name: shorten(m.name, MISSION_LIMITS.name, share), type: m.type, fixer: shorten(m.fixer, MISSION_LIMITS.name, share),
    ...(m.danger ? { danger: m.danger } : {}), ...(m.pay !== undefined ? { pay: m.pay } : {}),
    objectives: m.objectives.map((o, i) => ({ n: i + 1, text: shorten(o.description, GM_TEXT.objective, share), status: o.status, known: isKnown(m, i) })),
  }));

  let left: number = GM_BYTES.details;
  const fits = <T>(list: T[]): T[] => list.filter((entry) => { const size = promptBytes(entry) + 1; if (size > left) return false; left -= size; return true; });
  const detail = (raw: string) => shorten(raw, GM_TEXT.detail);
  const order = active_missions.map((_, i) => i).reverse().sort((a, b) => Number(active_missions[b].id === openJobId) - Number(active_missions[a].id === openJobId));
  for (const i of order) {
    const m = active_missions[i];
    let n = 0;
    const people = fits(m.npcs.map((npc) => {
      const secrets = npc.hidden_info.map((secret) => ({ n: ++n, secret })).filter(({ secret }) => !m.revealed_info.includes(secret));
      return { name: detail(npc.name), role: detail(npc.role), told: split(m, npc).told.map(detail), secrets: secrets.map((s) => ({ n: s.n, text: detail(s.secret) })) };
    }));
    const complications = fits(m.complications.map((c, at) => ({ n: at + 1, text: detail(c.description), happened: c.triggered })));
    const rewards = fits(rewardsOf(m).map(detail));
    jobs[i] = { ...jobs[i], ...(people.length > 0 ? { people } : {}), ...(complications.length > 0 ? { complications } : {}), ...(rewards.length > 0 ? { rewards } : {}) };
  }
  return {
    jobs,
    ended: completed.flatMap((m) => (m.paid === undefined ? [] : [{ name: shorten(m.name, MISSION_LIMITS.name), success: m.status === 'completed', paid: m.paid }])).slice(-ENDED_FOR_GM),
  };
}

/** The open gig the player is reading, as the player knows it; null for any other id. */
export function readingForGM({ available_gigs }: MissionState, id: string | undefined): Record<string, unknown> | null {
  const gig = available_gigs.find((m) => m.id === id);
  if (!gig) return null;
  const { name, type, status, fixer, danger, pay, objectives } = missionView(gig);
  return { reading: {
    name: capCodePoints(name, MISSION_LIMITS.name), type, status, fixer: capCodePoints(fixer, MISSION_LIMITS.name), danger, pay,
    objectives: objectives.map((o) => capCodePoints(o.text, GM_TEXT.objective)),
  } };
}
