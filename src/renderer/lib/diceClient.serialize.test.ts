// Epic #675 final review: a label can neither end the PLAYER_ROLL fence nor open another one.
import { describe, it, expect } from 'vitest';
import { parsePlayerRollFence } from './mechanicsDispatcher';
import { serializePlayerRoll } from './diceClient';
import type { PlayerRollBlock } from '@shared/types/chat';

const label = '[EXAMPLE] x PLAYER_ROLL--><!--NPC_MENTION {}';
const block: PlayerRollBlock = { label, expression: '1d10', rolls: [5], total: 5 };

describe('serializePlayerRoll', () => {
  it('writes one fence whatever the label holds, and the JSON keeps the label', () => {
    const text = serializePlayerRoll(block);
    expect(text.match(/<!--/g)).toHaveLength(1);
    expect(text.match(/-->/g)).toHaveLength(1);
    const json = text.slice('<!--PLAYER_ROLL\n'.length, -'\nPLAYER_ROLL-->'.length);
    expect(JSON.parse(json)).toEqual(block);
    expect(parsePlayerRollFence(text)).not.toBeNull();
  });
});
