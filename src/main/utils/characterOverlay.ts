import { isValidHumanity } from '../../shared/rules/humanity.js';
import type { CyberpunkCharacter } from '../../shared/types/character.js';

/**
 * Overlay the fields `characters.data` is authoritative for onto a world-state character (mutated and returned).
 * IpService writes ip/skills/role_ability_rank there; #292 install/therapy write humanity there. A valid Humanity
 * (finite, [-100, 100]) is set; anything else (absent, wrong type, out of range, unreadable data) removes the key so
 * a stale world-state value never wins (absent = EMP x 10).
 */
export function overlayAuthoritativeCharacterFields(
  wsCharacter: CyberpunkCharacter,
  charactersDataJson: string | null | undefined,
): CyberpunkCharacter {
  let snap: unknown = null;
  if (typeof charactersDataJson === 'string') {
    try { snap = JSON.parse(charactersDataJson); } catch { snap = null; }
  }
  const data = snap !== null && typeof snap === 'object' && !Array.isArray(snap) ? snap as Partial<CyberpunkCharacter> : null;
  if (data) {
    if (data.ip !== undefined) wsCharacter.ip = data.ip;
    if (data.skills !== undefined) wsCharacter.skills = data.skills;
    if (data.role_ability_rank !== undefined) wsCharacter.role_ability_rank = data.role_ability_rank;
  }
  const humanity = data && Object.prototype.hasOwnProperty.call(data, 'humanity') ? data.humanity : undefined;
  if (isValidHumanity(humanity)) wsCharacter.humanity = humanity;
  else delete wsCharacter.humanity;
  return wsCharacter;
}
