import { describe, it, expect } from 'vitest';
import { overlayAuthoritativeCharacterFields } from './characterOverlay.js';
import type { CyberpunkCharacter } from '../../shared/types/character.js';

describe('overlayAuthoritativeCharacterFields', () => {
  it('an origin named after the campaign started reaches the campaign copy with its skill (#489)', () => {
    const copy = { name: 'V', skills: [{ name: 'Language (Based on Cultural Origin)', level: 4, stat: 'INT' }] } as unknown as CyberpunkCharacter;
    const data = { cultural_origin: { language: 'Examplese' }, skills: [{ name: 'Language (Examplese)', level: 4, stat: 'INT' }] };
    expect(overlayAuthoritativeCharacterFields(copy, JSON.stringify(data))).toMatchObject(data);
  });

  it('a row without an origin leaves the copy as it is', () => {
    const copy = { name: 'V', cultural_origin: { language: 'Examplese' } } as unknown as CyberpunkCharacter;
    expect(overlayAuthoritativeCharacterFields(copy, '{}').cultural_origin).toEqual({ language: 'Examplese' });
  });
});
