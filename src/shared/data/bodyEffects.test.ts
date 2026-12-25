// #487: BODY implants read from inventory rows, and STAT minimums that an implant helps to meet. Invented rows.
import { describe, it, expect } from 'vitest';
import type { Cyberware } from '../types/gamedata.js';
import { effectiveBody } from '../rules/derived.js';
import { inventoryBodyEffects, statMinimumsMet } from './bodyEffects.js';
import { makeCyberwareLookup } from './cyberwareInstall.js';

const REACHES = 'This changes the HP and Death Save of the wearer.';
const cw = (name: string, description: string, requires?: string): Cyberware =>
  ({ name, type: 'borgware', humanity_loss: '7 (2d6)', cost: 100, availability: 'premium', description, ...(requires ? { requires } : {}) }) as unknown as Cyberware;
const MESH = '[EXAMPLE] Marrow Mesh';
const FRAME = '[EXAMPLE] Frame Nine';
const lookup = makeCyberwareLookup([
  cw(MESH, `Increases BODY by 2. ${REACHES} Multiple installations stack. Cannot raise BODY above 10.`),
  cw(FRAME, `Increases BODY to 12. ${REACHES}`, 'BODY 8'),
  cw('[EXAMPLE] Lamp Eye', 'Glows.'),
]);
let n = 0;
const row = (name: string, over: object = {}) => ({
  id: String(++n), item_name: name, item_key: `cyberware:${name.toLowerCase()}`, item_category: 'cyberware', item_data: '{}', equipped: 1, slot: null, ...over,
});

describe('inventoryBodyEffects', () => {
  const body = (rows: Parameters<typeof inventoryBodyEffects>[0], base = 6) => {
    const e = inventoryBodyEffects(rows, lookup);
    return { hp: effectiveBody(base, e.hp), working: effectiveBody(base, e.working) };
  };
  it('counts installed pieces, each copy', () => {
    expect(body([row(MESH), row(MESH), row('[EXAMPLE] Lamp Eye')])).toEqual({ hp: 10, working: 10 });
    expect(body([row(MESH, { equipped: 0 })])).toEqual({ hp: 6, working: 6 });
    expect(body([row(MESH, { item_category: 'gear' })])).toEqual({ hp: 6, working: 6 });
    expect(body([])).toEqual({ hp: 6, working: 6 });
  });
  it('a destroyed piece counts for HP only (FAQ p.20)', () => {
    expect(body([row(MESH, { item_data: '{"destroyed":true}' })])).toEqual({ hp: 8, working: 6 });
  });
  it('an effect in client-readable item data is not read', () => {
    expect(body([row('[EXAMPLE] Lamp Eye', { item_data: JSON.stringify({ body_effect: { kind: 'set', value: 20 } }) })])).toEqual({ hp: 6, working: 6 });
  });
});

describe('statMinimumsMet', () => {
  it('an implant can raise BODY to what the next one asks, in any order', () => {
    expect(statMinimumsMet([FRAME, MESH], { BODY: 6 }, lookup)).toEqual([true, true]);
    expect(statMinimumsMet([FRAME], { BODY: 6 }, lookup)).toEqual([false]);
    expect(statMinimumsMet([FRAME, MESH], { BODY: 5 }, lookup)).toEqual([false, true]);
  });
  it('two frames never vouch for each other', () => {
    expect(statMinimumsMet([FRAME, FRAME], { BODY: 6 }, lookup)).toEqual([false, false]);
  });
  it('an unknown STAT meets no minimum; a name without rules has none', () => {
    expect(statMinimumsMet([FRAME, 'Unknown'], {}, lookup)).toEqual([false, true]);
  });
});
