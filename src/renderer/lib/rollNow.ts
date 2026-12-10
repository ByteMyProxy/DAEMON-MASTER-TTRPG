/**
 * Roll Now (#468): plan a client-side roll from a parsed GM ROLL_REQUEST (pure; ChatPanel rolls it). A 1d10 request
 * naming a stat or skill the character has becomes a skill check with the GM's sanitized terms; anything else is a
 * raw-dice roll, which ignores modifiers (damage dice take no pool modifiers). Roll Now stays client-side until #471.
 */
import type { RollRequestBlock } from '@shared/types/chat';
import type { RollModifier } from '@shared/dice/modifiers';
import type { CyberpunkCharacter } from '@shared/types/character';

export type RollNowPlan =
  | { kind: 'skill'; label: string; stat: number; skill: number; modifiers: RollModifier[]; dv?: number }
  | { kind: 'raw'; label: string; count: number; sides: 6 | 10; dv?: number };

type CharacterLike = Pick<CyberpunkCharacter, 'stats' | 'skills'> | null | undefined;

/** S2: own keys only, non-finite -> 0. `stat` is already a CPR_STATS key (parseRollRequestFence). */
function statValue(char: CharacterLike, stat: string | undefined): number {
  const stats = char?.stats as Record<string, unknown> | undefined;
  if (!stat || !stats || typeof stats !== 'object' || !Object.hasOwn(stats, stat)) return 0;
  const v = stats[stat];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function skillValue(char: CharacterLike, skill: string | undefined): number {
  if (!skill || !Array.isArray(char?.skills)) return 0;
  const want = skill.toLowerCase();
  const entry = char.skills.find(s => typeof s?.name === 'string' && s.name.toLowerCase() === want);
  const v = entry?.level;
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export function planRollNow(request: RollRequestBlock, char: CharacterLike): RollNowPlan {
  const diceMatch = typeof request.dice === 'string' ? request.dice.match(/^(\d+)d(\d+)$/) : null;
  const count = diceMatch ? Math.min(10, Math.max(1, parseInt(diceMatch[1], 10))) : 1;
  const rawSides = diceMatch ? parseInt(diceMatch[2], 10) : 10;
  const sides: 6 | 10 = rawSides === 6 ? 6 : 10;

  if (count === 1 && sides === 10 && (request.stat || request.skill)) {
    const stat = statValue(char, request.stat);
    const skill = skillValue(char, request.skill);
    if (stat > 0 || skill > 0) {
      return { kind: 'skill', label: request.label, stat, skill, modifiers: [...(request.modifiers ?? [])], dv: request.dv };
    }
  }
  return { kind: 'raw', label: request.label, count, sides, dv: request.dv };
}
