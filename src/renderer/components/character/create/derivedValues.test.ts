// #487: the wizard shows the values the server will store, and sends neither maximum HP nor Death Save. Invented rows.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { buildCharacter } from './buildCharacter';
import { creationBodyEffects, getDerivedValues } from './compliance';
import { initialWizardState, type WizardState } from './wizardState';

const REACHES = 'This changes the HP and Death Save of the wearer.';
const row = { type: 'borgware', humanity_loss: '7 (2d6)', cost: 100, availability: 'premium', install: 'clinic' };
const MESH = { ...row, name: '[EXAMPLE] Marrow Mesh', description: `Increases BODY by 2. ${REACHES} Cannot raise BODY above 10.` };
const FRAME = { ...row, name: '[EXAMPLE] Frame Nine', description: `Increases BODY to 12. ${REACHES}`, requires: 'BODY 8' };

const build = (names: string[], over: Partial<WizardState> = {}): WizardState => {
  const state = structuredClone(initialWizardState);
  return {
    ...state, ...over,
    character: {
      ...state.character, stats: { ...(state.character.stats ?? { INT: 6, REF: 6, DEX: 6, TECH: 6, COOL: 6, LUCK: 6, MOVE: 6, EMP: 6 }), BODY: 6, WILL: 5 },
      cyberware: names.map((name) => ({ name, type: 'borgware', humanity_cost: 7, active: true })),
    },
  };
};

beforeEach(() => setCatalogSnapshot({ cyberware: [MESH, FRAME] } as never));
afterEach(() => setCatalogSnapshot({}));

describe('getDerivedValues (#487)', () => {
  it.each([
    [2, 2, 20, 10, 2], [6, 5, 40, 20, 6], [6, 6, 40, 20, 6], [7, 6, 45, 23, 7], [8, 8, 50, 25, 8],
  ])('BODY %i WILL %i', (BODY, WILL, hp, seriouslyWoundedThreshold, deathSave) => {
    expect(getDerivedValues({ BODY, WILL, EMP: 5 })).toEqual({ hp, seriouslyWoundedThreshold, deathSave, humanity: 50 });
  });
  it('counts the BODY implants of the build whose minimum is met', () => {
    const shown = (s: WizardState) => getDerivedValues(s.character.stats!, creationBodyEffects(s));
    expect(shown(build([MESH.name]))).toMatchObject({ hp: 45, deathSave: 8 });
    expect(shown(build([FRAME.name]))).toMatchObject({ hp: 40, deathSave: 6 });
    expect(shown(build([FRAME.name, MESH.name]))).toMatchObject({ hp: 55, deathSave: 12 });
    expect(shown(build([MESH.name], { editing: true }))).toMatchObject({ hp: 40, deathSave: 6 });
  });
  it('the payload leaves both to the server', () => {
    const c = JSON.parse(JSON.stringify(buildCharacter(build([MESH.name])))) as object;
    expect(c).not.toHaveProperty('hp');
    expect(c).not.toHaveProperty('death_save');
  });
});
