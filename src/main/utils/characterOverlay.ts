import { clearHumanity, copyHumanity } from '../../shared/rules/cyberpsychosis.js';
import { carriedDamage, HP_MAX_LIMIT, shiftHp } from '../../shared/rules/derived.js';
import { copyLuck } from '../../shared/rules/luck.js';
import { asObject, ownValue } from '../../shared/utils/rawObject.js';
import { copyRecovery } from '../../shared/rules/therapy.js';
import { copyLiving } from '../../shared/rules/living.js';
import { copyRoleRanks } from '../../shared/rules/roleRanks.js';
import { copyAwareness } from '../../shared/rules/combatAwareness.js';
import { copySheetFields } from '../../shared/data/sheetNotes.js';
import type { CyberpunkCharacter } from '../../shared/types/character.js';

/**
 * Overlay the fields `characters.data` is authoritative for onto a world-state character (mutated and returned).
 * IpService writes ip/skills/role_ability_rank there; #292 install/therapy write humanity there. A valid Humanity
 * (finite, [-100, 100]) is set; anything else (absent, wrong type, out of range, unreadable data) removes the key so
 * a stale world-state value never wins (absent = EMP x 10). Current Luck
 * (#488, absent = full) and the player-kept sheet areas (#487) follow the same rule; the maximum HP and Death Save reach
 * the world state through `mirrorCharacterSheet`, which every reader uses.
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
    copyRoleRanks(data, wsCharacter); // #501
    copyAwareness(data, wsCharacter); // #505
    if (data.cultural_origin !== undefined) wsCharacter.cultural_origin = data.cultural_origin; // #489: goes with the skill's name
    copySheetFields(data, wsCharacter, true);
    copyRecovery(data, wsCharacter, true); // #556
    copyLiving(data, wsCharacter, true); // #616
    if (data.family_gift === true) wsCharacter.family_gift = true; else delete wsCharacter.family_gift; // #594
  }
  if (!data || !copyLuck(data, wsCharacter)) delete wsCharacter.current_luck;
  mirrorHumanity(data, wsCharacter);
  return wsCharacter;
}

/** The stored Humanity, and who plays the character (#557), onto the world-state character (mutated); without a valid one both keys go (absent = EMP x 10). */
export function mirrorHumanity(data: object | null, wsCharacter: CyberpunkCharacter): void {
  if (!copyHumanity(data, wsCharacter)) clearHumanity(wsCharacter);
}

const whole = (v: unknown, min: number, max: number): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null;

/** Maximum HP, Death Save, sheet areas (#487) and current Luck (#488) from `characters.data` onto the world-state character (mutated). */
export function mirrorVitals(data: object, wsCharacter: CyberpunkCharacter): void {
  const max = whole(ownValue(asObject(ownValue(data, 'hp')), 'max'), 1, HP_MAX_LIMIT);
  if (max !== null && wsCharacter.hp?.max !== max) wsCharacter.hp = shiftHp(wsCharacter.hp, max);
  const save = whole(ownValue(data, 'death_save'), 1, 20);
  if (save !== null) wsCharacter.death_save = save;
  if (!copyLuck(data, wsCharacter)) delete wsCharacter.current_luck;
  copySheetFields(data, wsCharacter, true);
  copyRecovery(data, wsCharacter, true);
  copyLiving(data, wsCharacter, true);
  copyRoleRanks(data, wsCharacter);
}

/**
 * The other way round, for a snapshot restore: HP, Death Save, current Luck and sheet areas of the restored world-state character
 * onto the `characters.data` record (mutated). `exact` also clears the areas the snapshot lacks; a restored maximum HP
 * always takes the snapshot's override (or none) with it, so the two never disagree. `exactLiving` does the same for the home and
 * the Lifestyle (#616), which older snapshots do not know. Untrusted input.
 */
export function restoreVitals(wsCharacter: object, record: Record<string, unknown>, exact: boolean, exactLiving: boolean): void {
  const hp = asObject(ownValue(wsCharacter, 'hp'));
  const max = whole(ownValue(hp, 'max'), 1, HP_MAX_LIMIT);
  const current = whole(ownValue(hp, 'current'), -10, HP_MAX_LIMIT);
  if (max !== null && current !== null) {
    const carried = carriedDamage(hp);
    record.hp = { current: Math.min(current, max), max, ...(carried > 0 ? { carried_damage: carried } : {}) };
    delete record.hp_max_override;
  }
  const save = whole(ownValue(wsCharacter, 'death_save'), 1, 20);
  if (save !== null) record.death_save = save;
  copyLuck(wsCharacter, record); // an older snapshot has none: the stored Luck stays
  // Snapshots from before #490 have no structured lifepath; it is history, so a restore never clears it.
  const lifepath = record.lifepath_record;
  copySheetFields(wsCharacter, record, exact);
  copyRecovery(wsCharacter, record, exact);
  copyLiving(wsCharacter, record, exactLiving);
  if (lifepath !== undefined && record.lifepath_record === undefined) record.lifepath_record = lifepath;
}
