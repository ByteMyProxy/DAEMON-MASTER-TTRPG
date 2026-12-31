/**
 * #631: the model writes the Beat Chart of a session (Core PDF p.396-408). What it answers is checked by the one rule
 * every chart is checked by, plus the number of beats asked for; a wrong answer is asked for again once.
 */
import type { DatabaseService } from '../database/sqlite.js';
import type { LLMClient } from '../llm/LLMClient.js';
import type { RAGSearchService } from '../rag/RAGSearchService.js';
import type { BeatChart, BeatEntry } from '../../../shared/types/session.js';
import type { Mission } from '../../../shared/types/mission.js';
import { plainText } from '../../../shared/rules/jobs.js';
import { isKnown } from '../../../shared/rules/missions.js';
import { BEAT_CHART_ERRORS, BEAT_TYPES, CLIMAX_KINDS, HOOK_KINDS, RESOLUTION_KINDS, beatsFor, validateBeatChart } from '../../../shared/rules/beatChart.js';
import { capCodePoints, stripInvisible } from '../../../shared/utils/displayText.js';
import { asObject, ownValue } from '../../../shared/utils/rawObject.js';
import { tableRules } from '../campaign/tableRules.js';

export interface BeatChartDeps {
  db: DatabaseService;
  llm: Pick<LLMClient, 'complete' | 'parseJSON'>;
  rag: Pick<RAGSearchService, 'getGMContext'>;
}

const RAG_QUERY = 'beat chart hook development cliffhanger climax resolution adventure structure';
const RAG_MAX_LENGTH = 2000;
const ASKS = 2;
/** What the model is asked to keep to, shorter than what a chart may hold. */
const TEXT_MAX = { subtype: 100, summary: 200 } as const;

const systemPrompt = (count: number, ragContext: string, table: string): string => `You are a Cyberpunk Red GM assistant. Generate a Beat Chart for this session.
Return a JSON array of beat objects. Each beat must have:
- type: one of ${BEAT_TYPES.map((type) => `"${type}"`).join(' | ')}
- kind: string, only on the hook, the climax and the resolution
- subtype: string (short scene label, max ${TEXT_MAX.subtype} chars)
- summary: string (one sentence, max ${TEXT_MAX.summary} chars)
- completed: false

Rules:
1. Exactly ${count} beats in total
2. The first beat is the only "hook"
3. The last two beats are the only "climax" and then the only "resolution"
4. The beats between them alternate "development" and "cliffhanger", never two of the same in a row; either may come first
5. kind of the hook, exactly as written: ${HOOK_KINDS.join(' | ')}. Its type stays "hook" whatever its kind
6. kind of the climax, exactly as written: ${CLIMAX_KINDS.join(' | ')}
7. kind of the resolution, exactly as written: ${RESOLUTION_KINDS.join(' | ')}

Advice, as far as the number of beats allows it:
- The hook gets the characters moving at once. Coronet Blue (they wake without their memory, and everybody else knows who they are), False Accusation (untrue; they can only fight long odds or run) and Kidnapped (they or a friend, by somebody unknown and far stronger) may stand alone; every other kind leads into the plot
- In a Murder the murderer is already out of reach when the scene opens: never plan a chase for them there
- Play a Cliffhanger is best a confrontation, an ambush or a fist fight, Play a Development a secret meeting, a mistaken identity, a romance or a betrayal; both bring in the opposition or allies
- After a loud Hook full of action a development works best, after a quiet or puzzling one a cliffhanger
- Lead into a climax of action with a development, into a climax of the mind with a cliffhanger
- The resolution shows what comes of the climax, and may turn its result around

Return ONLY the JSON array, no markdown fences.${ragContext ? `\n\n<rulebook_context>${ragContext}</rulebook_context>` : ''}

${table}`;

const cleanText = (value: unknown, max: number): unknown =>
  typeof value === 'string' ? capCodePoints(stripInvisible(value.replace(/\s/g, ' ')).trim(), max).trim() : value;

/** The answer with its texts on one line and nothing completed yet; anything that is no list of objects stays for the check to refuse. */
function normalise(answer: unknown): unknown {
  if (!Array.isArray(answer)) return answer;
  return (answer as unknown[]).map((raw) => {
    const beat = typeof raw === 'string' ? null : asObject(raw);
    if (!beat) return raw;
    return {
      type: ownValue(beat, 'type'),
      kind: ownValue(beat, 'kind'),
      subtype: cleanText(ownValue(beat, 'subtype'), TEXT_MAX.subtype),
      summary: cleanText(ownValue(beat, 'summary'), TEXT_MAX.summary),
      completed: false,
    };
  });
}

function readAnswer(llm: BeatChartDeps['llm'], text: string, count: number): { beats: BeatEntry[] } | { error: string } {
  let answer: unknown;
  try { answer = llm.parseJSON(text); } catch { return { error: BEAT_CHART_ERRORS.UNREADABLE }; }
  if (Array.isArray(answer) && answer.length !== count) return { error: `The Beat Chart must have exactly ${count} beats` };
  return validateBeatChart(normalise(answer));
}

/**
 * A new chart for `hours` of play about `story` (untrusted text, so it goes into the user part). Rejects when the call
 * itself fails, which is not tried again here, and when the second answer breaks a rule too.
 */
export async function generateBeatChart({ db, llm, rag }: BeatChartDeps, campaignId: string, hours: number, story: string): Promise<BeatChart> {
  const count = beatsFor(hours);
  const ragContext = await rag.getGMContext({ query: RAG_QUERY }, RAG_MAX_LENGTH).catch(() => '');
  let refused = '';
  for (let ask = 0; ask < ASKS; ask++) {
    // Built again for every ask: a line or veil the player adds meanwhile counts (#643)
    const { text } = await llm.complete(systemPrompt(count, ragContext, tableRules(db, campaignId)), story + refused);
    const result = readAnswer(llm, text, count);
    if ('beats' in result) return { beats: result.beats, current_index: 0, session_start_iso: new Date().toISOString() };
    refused = `\n\nYour last answer was refused: ${result.error}. Write the whole Beat Chart again.`;
  }
  throw new Error(BEAT_CHART_ERRORS.GENERATE);
}

/** The chart of a session as it is stored. */
function storedText(db: DatabaseService, sessionId: string): string | null {
  const row = db.getDatabase().prepare('SELECT beat_chart FROM sessions WHERE id = ?').get(sessionId) as { beat_chart: string | null } | undefined;
  return row?.beat_chart ?? null;
}

/** Stores the chart, unless the session has ended or its chart was changed while the model wrote. */
function storeGeneratedChart(
  db: DatabaseService,
  { campaignId, sessionId, before, chart }: { campaignId: string; sessionId: string; before: string | null; chart: BeatChart }
): boolean {
  return db.getDatabase()
    .prepare('UPDATE sessions SET beat_chart = ? WHERE id = ? AND campaign_id = ? AND ended_at IS NULL AND beat_chart IS ?')
    .run(JSON.stringify(chart), sessionId, campaignId, before).changes === 1;
}

/**
 * Asks for a chart and stores it for the session. Null when the session has ended or its chart was changed while the model
 * wrote; with `onlyIfNone`, when it has any chart by then.
 */
export async function generateSessionChart(
  deps: BeatChartDeps,
  { campaignId, sessionId, hours, story, onlyIfNone = false }: { campaignId: string; sessionId: string; hours: number; story: string; onlyIfNone?: boolean }
): Promise<BeatChart | null> {
  const before = onlyIfNone ? null : storedText(deps.db, sessionId);
  const chart = await generateBeatChart(deps, campaignId, hours, story);
  return storeGeneratedChart(deps.db, { campaignId, sessionId, before, chart }) ? chart : null;
}

/** How much of the campaign a chart without a mission is told about (ours). */
const STORY_MAX = { missions: 3, objectives: 5, text: 300, name: 100 } as const;

/**
 * What a session is about when no mission is being written for it (#632): the player's idea, the missions under way and who
 * is played. The player reads the chart, so an objective that is not known yet stays out. Of several missions (oldest first, as
 * stored) the newest are told, `first` (the one just taken) before them.
 */
export function sessionStory({ idea, missions, character, first }: {
  idea: string;
  missions: readonly Pick<Mission, 'id' | 'name' | 'type' | 'objectives'>[];
  character: { name?: unknown; role?: unknown } | null;
  first?: string;
}): string {
  const line = (value: unknown, max: number) => String(cleanText(typeof value === 'string' ? value : '', max));
  // Older missions are stored HTML-encoded
  const decoded = (value: unknown, max: number) => line(typeof value === 'string' ? plainText(value) : '', max);
  const lines: string[] = [];
  if (idea.trim()) lines.push(`What the player wants of this session: ${line(idea, idea.length)}`);
  const [name, role] = [line(character?.name, STORY_MAX.name), line(character?.role, STORY_MAX.name)];
  if (name) lines.push(`The player's character: ${name}${role ? ` (${role})` : ''}`);
  const newest = [...missions].reverse().sort((a, b) => Number(b.id === first) - Number(a.id === first));
  for (const mission of newest.slice(0, STORY_MAX.missions)) {
    const known = mission.objectives.filter((_, i) => isKnown(mission, i)).slice(0, STORY_MAX.objectives).map((o) => decoded(o.description, STORY_MAX.text));
    lines.push(`Mission under way: ${decoded(mission.name, STORY_MAX.name)} (${line(mission.type, STORY_MAX.name)})${known.length > 0 ? `. Objectives: ${known.join('; ')}` : ''}`);
  }
  return lines.length > 0 ? lines.join('\n') : 'Nothing is planned yet: start something new.';
}
