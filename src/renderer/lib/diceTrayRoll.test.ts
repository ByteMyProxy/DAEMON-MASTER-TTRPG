// #470 (plan A7): the Dice Tray /roll body and the STAT the chat roll block shows.
import { describe, it, expect } from 'vitest';
import { diceTrayChatStat, diceTrayRollBody } from './diceTrayRoll';

describe('diceTrayRollBody (#470)', () => {
  const base = { stat: 8, skill: 4, dv: 15, terms: [] };

  it('active campaign + a picked STAT: campaign_id and stat_name, no stat', () => {
    expect(diceTrayRollBody({ ...base, campaignId: 'c1', statName: 'REF' })).toEqual({ campaign_id: 'c1', stat_name: 'REF', skill: 4, dv: 15 });
  });

  it('active campaign without a STAT key (role ability): the free roll, never campaign_id with a bare stat', () => {
    expect(diceTrayRollBody({ ...base, campaignId: 'c1', statName: '_role' })).toEqual({ stat: 8, skill: 4, dv: 15 });
    expect(diceTrayRollBody({ ...base, campaignId: 'c1', statName: undefined })).toEqual({ stat: 8, skill: 4, dv: 15 });
  });

  it('no campaign: the old free roll', () => {
    expect(diceTrayRollBody({ ...base, campaignId: null, statName: 'REF' })).toEqual({ stat: 8, skill: 4, dv: 15 });
  });

  it('terms are sent only when present', () => {
    const terms = [{ source: 'manual' as const, label: '[EXAMPLE] Help', value: 1 }];
    expect(diceTrayRollBody({ ...base, campaignId: undefined, statName: undefined, terms }).modifiers).toEqual(terms);
  });
});

describe('diceTrayChatStat (#470)', () => {
  it('the echoed effective stat wins, with its base when it differs', () => {
    expect(diceTrayChatStat({ stat: 4, base_stat: 8 }, 8)).toEqual({ stat: 4, base_stat: 8 });
    expect(diceTrayChatStat({ stat: 8, base_stat: 8 }, 8)).toEqual({ stat: 8 });
    expect(diceTrayChatStat({}, 6)).toEqual({ stat: 6 });
    expect(diceTrayChatStat({ stat: 'x', base_stat: 99 }, 6)).toEqual({ stat: 6 });
  });
});
