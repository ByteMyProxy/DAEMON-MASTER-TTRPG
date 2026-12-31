import { describe, it, expect } from 'vitest';
import { stripProtocolFences } from './ChatService.js';

// The former implementation (lazy regexes, in order), kept here as the reference the
// linear scan must match.
const NAMES = [
  'MECHANICS', 'NETRUN_ACTION', 'PLAYER_ROLL', 'ROLL_REQUEST', 'DIVE_LOG', 'LOOT_LOG',
  'NPC_MENTION', 'IP_MOMENT', 'NPC_UPDATE', 'GENERATE_ARCHITECTURE', 'SESSION_OUTCOME', 'SESSION_BEAT', 'BEAT_ADVANCE', 'MISSION',
];
function reference(content: string): string {
  let out = content;
  for (const n of NAMES) out = out.replace(new RegExp(`<!--${n}[\\s\\S]*?${n}-->`, 'g'), ''); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- test reference built from a constant list
  return out.trim();
}

describe('stripProtocolFences (#469 review: linear fence strip)', () => {
  const cases = [
    '',
    '  plain text  ',
    '[EXAMPLE] The fixer nods.<!--MECHANICS {"a":1} MECHANICS--> Then leaves.',
    '<!--ROLL_REQUEST x ROLL_REQUEST--><!--ROLL_REQUEST y ROLL_REQUEST-->after',
    'a<!--MECHANICS open with no close',
    'a<!--MECHANICS one MECHANICS--> b <!--MECHANICS unclosed',
    '<!--MECHANICS-->MECHANICS--> tail',
    '<!--MECHANICSMECHANICS-->x',
    'x<!--PLAYER_ROLL a <!--PLAYER_ROLL b PLAYER_ROLL--> c PLAYER_ROLL--> y',
    '<!--NPC_UPDATE\nmulti\nline\nNPC_UPDATE-->\n<!--SESSION_BEAT s SESSION_BEAT-->end',
    '[EXAMPLE] Dawn breaks.\n<!--BEAT_ADVANCE\n{"to":2}\nBEAT_ADVANCE-->',
    '[EXAMPLE] She talks.\n<!--MISSION\n{"job":"x","told":[1]}\nMISSION-->',
    'MECHANICS--> before any opening <!--MECHANICS z MECHANICS-->',
    '<!--DIVE_LOG d DIVE_LOG--><!--LOOT_LOG l LOOT_LOG--><!--IP_MOMENT i IP_MOMENT-->',
    '<!--GENERATE_ARCHITECTURE g GENERATE_ARCHITECTURE--> <!--SESSION_OUTCOME o SESSION_OUTCOME--> <!--NPC_MENTION m NPC_MENTION--> <!--NETRUN_ACTION n NETRUN_ACTION-->',
  ];

  it.each(cases)('matches the former regex output for %j', (input) => {
    expect(stripProtocolFences(input)).toBe(reference(input));
  });

  it('matches the reference on random fence soup', () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const parts = ['<!--MECHANICS', 'MECHANICS-->', '<!--ROLL_REQUEST', 'ROLL_REQUEST-->', 'text ', '\n', '<!--', '-->'];
    for (let i = 0; i < 300; i++) {
      let s = '';
      const len = rnd(12);
      for (let j = 0; j < len; j++) s += parts[rnd(parts.length)];
      expect(stripProtocolFences(s)).toBe(reference(s));
    }
  });

  it.each(['CONSEQUENCE-->', ''])('no part of a planned consequence is left, closed or not (%j, #849)', (close) => {
    expect(stripProtocolFences(`[EXAMPLE] Rain.\n<!--CONSEQUENCE\n{"name":"SECRET","text":"a --> SECRET","in_days":3}\n${close}`)).toBe('[EXAMPLE] Rain.');
  });

  it('is linear on many unclosed openings', () => {
    const input = '<!--MECHANICS '.repeat(20000);
    const t0 = performance.now();
    expect(stripProtocolFences(input)).toBe(input.trim());
    expect(performance.now() - t0).toBeLessThan(500);
  }, 5000);
});
