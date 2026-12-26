// #272 test helper: an [EXAMPLE] NPC of the campaign's active encounter attacks the player row. One NPC per encounter is
// reused (its STAT/skill patched per call) so long attack loops stay under the 30-combatant cap. Invented data only.
import { atDv } from '../../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { CombatService } from '../CombatService.js';
import { isUnarmed } from '../../../../shared/combat/closeCombat.js';
import type { AttackKind } from '../../../../shared/combat/rules.js';
import type { RngFn } from '../../../../shared/dice/index.js';
import type { CombatResult, CombatantView, EncounterView } from '../../../../shared/types/combat.js';

export const EXAMPLE_NPC = '[EXAMPLE] Attacker';

const SKILL_FOR: Record<AttackKind, string> = {
  ranged: 'Handgun', thrown: 'Athletics', melee: 'Melee Weapon', brawling: 'Brawling', martial_arts: 'Martial Arts',
};

/** #519: an attack with a pistol from where the synthetic range table has this DV. */
export const atRange = (dv: number) => ({ distance: atDv(dv), weaponType: 'Pistol' });

/** A BODY in the band of the wanted dice (#520, Core PDF p.177). */
const BODY_FOR: Readonly<Record<string, number>> = { '1d6': 4, '2d6': 6, '3d6': 8, '4d6': 11 };

export interface NpcAttack {
  /** Of an unarmed attack: it decides the BODY the NPC gets. */
  weaponDamage: string;
  dv?: number;
  location?: 'head' | 'body';
}

/** The campaign's active encounter, started (player row named 'V') when there is none. */
export function activeEncounter(service: CombatService, campaignId: string): EncounterView {
  return service.encounters.getActive(campaignId) ?? service.encounters.start(campaignId, 'V').encounter;
}

export function playerRow(view: EncounterView): CombatantView {
  const player = view.combatants.find((c) => c.kind === 'player');
  if (!player) throw new Error('encounter has no player row');
  return player;
}

/** The reused attacker NPC with REF and DEX = `stat` and the kind's attack skill = `skill`. */
export function exampleNpc(service: CombatService, campaignId: string, stat: number, skill: number, kind: AttackKind, body?: number): CombatantView {
  const view = activeEncounter(service, campaignId);
  const patch = { stats: { REF: stat, DEX: stat, ...(body === undefined ? {} : { BODY: body }) }, skills: { [SKILL_FOR[kind]]: skill } };
  const existing = view.combatants.find((c) => c.kind === 'npc' && c.name === EXAMPLE_NPC);
  return existing
    ? service.encounters.patch(campaignId, existing.id, patch)
    : service.encounters.addNpc(campaignId, { name: EXAMPLE_NPC, ...patch });
}

export async function npcAttacksPlayer(
  service: CombatService,
  campaignId: string,
  attacker: { stat: number; skill: number; kind?: AttackKind },
  attack: NpcAttack,
  rng?: RngFn,
): Promise<CombatResult> {
  const kind = attacker.kind ?? 'ranged';
  const view = activeEncounter(service, campaignId);
  const unarmed = isUnarmed(kind);
  const npc = exampleNpc(service, campaignId, attacker.stat, attacker.skill, kind, unarmed ? BODY_FOR[attack.weaponDamage] : undefined);
  return service.resolveAttack(campaignId, {
    encounterId: view.id,
    attackerId: npc.id,
    targetId: playerRow(view).id,
    ...(unarmed ? {} : { weaponDamage: attack.weaponDamage }),
    weaponSkill: kind === 'ranged' ? SKILL_FOR.ranged : undefined,
    ...(kind === 'ranged' ? atRange(attack.dv ?? 13) : {}),
    location: attack.location ?? 'body',
    attackKind: kind,
    dodge: false,
  }, rng);
}
