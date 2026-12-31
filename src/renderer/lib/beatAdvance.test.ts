// #632: the BEAT_ADVANCE fence of the GM, and that reading fences takes linear time.
import { describe, expect, it } from 'vitest';
import { mechanicsDispatcher, parseAllNpcUpdateFences, parseAllSessionBeatFences, parseBeatAdvanceFence, parseMissionFences, stripMissionFences, stripBeatAdvanceFences, stripNpcUpdateFence, stripSessionBeatFences } from './mechanicsDispatcher';

const fence = (json: string) => `<!--BEAT_ADVANCE\n${json}\nBEAT_ADVANCE-->`;

describe('BEAT_ADVANCE', () => {
  it('says where to, and is not shown', () => {
    const text = `[EXAMPLE] Dawn breaks.\n${fence('{"to":2}')}`;
    expect([parseBeatAdvanceFence(text), stripBeatAdvanceFences(text)]).toEqual([2, '[EXAMPLE] Dawn breaks.']);
  });
  it('only the first one counts', () => expect(parseBeatAdvanceFence(fence('{"to":1}') + fence('{"to":2}'))).toBe(1));
  it.each(['{"to":0}', '{"to":-1}', '{"to":24}', '{"to":1.5}', '{"to":"2"}', '{"to":2,"x":1}', '{"x":2}', '{}', '[2]', 'null', '2', '"to"', '{"to":'])('%s is none', (json) => {
    expect(parseBeatAdvanceFence(fence(json))).toBeNull();
    expect(stripBeatAdvanceFences(fence(json))).toBe('');
  });
  it('a message without one has none', () => expect(parseBeatAdvanceFence('BEAT_ADVANCE {"to":2}')).toBeNull());
});

describe('the fences of a message', () => {
  const openings = ['MECHANICS', 'NPC_UPDATE', 'SESSION_BEAT', 'BEAT_ADVANCE', 'MISSION'].map((name) => `<!--${name}`);
  it('an opening without a close costs no time, however much space or however many openings follow (CWE-1333)', () => {
    const texts = openings.flatMap((open) => [`${open}${' '.repeat(50_000)}x`, `${open} `.repeat(20_000)]);
    const before = performance.now();
    for (const text of texts) {
      expect([mechanicsDispatcher.parseFence(text), parseBeatAdvanceFence(text), parseMissionFences(text)]).toEqual([null, null, []]);
      expect([parseAllNpcUpdateFences(text), parseAllSessionBeatFences(text)]).toEqual([[], []]);
      expect(stripMissionFences(stripBeatAdvanceFences(stripSessionBeatFences(stripNpcUpdateFence(mechanicsDispatcher.stripFence(text)))))).toBe(text.trim());
    }
    expect(performance.now() - before).toBeLessThan(2000);
  });
});
