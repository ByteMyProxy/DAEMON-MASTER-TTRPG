import type { WizardState } from './wizardState';
import type { CharacterStats, CharacterSkill, CyberpunkCharacter, GearItem } from '@shared/types/character';
import { getSkillCostMultiplier } from './wizardState';
import { CREATION_SKILL_POINTS, creationProblems, skillPointCost } from '@shared/data/creationRules';
import { parseDiceExpression } from './diceUtils';
import { MAX_CHARACTER_MONEY, EQUIPMENT_BUDGET, FASHION_BUDGET, PATRON_CYBERWARE_BUDGET, CREATION_ERRORS } from '@shared/schemas/moneyLimits';
import { isOpenRank, START_RANK } from '@shared/rules/roleRanks';
import { HUMANITY_MIN, loweredEmp } from '@shared/rules/humanity';
import { canonicalCyberwareName } from '@shared/utils/cyberware';
import {
  getWeapons, getArmor, getCyberware, getGear, getNetrunnerPrograms, getFashion, getAmmunition, getWeaponAttachments, getVehicles, getRoleTemplates,
  getEconomy,
} from '@shared/data/GameDataLoader';
import {
  armDecksMissing, resolveCreationPurchases, creationBudget, creationCharge, creationTotals, creationQty, kitMissing, patronInstallMissing, patronSpent,
  UNKNOWN_SHIELD_ERROR, CREATION_AMMO_CATEGORY,
  type CreationLookup,
} from '@shared/data/creationPurchases';
import { guidedMethod, guidedTemplates } from '@shared/data/creationMethods';
import { cleanPatronName } from '@shared/data/patron';
import { isAmmoType } from '@shared/data/ammoUnit';
import { isPerRoomVehicle, VEHICLE_ERRORS } from '@shared/data/vehicles';
import { effectiveBody, maxHp, seriouslyWoundedAt, type BodyEffect } from '@shared/rules/derived';
import { statMinimumsMet } from '@shared/data/bodyEffects';
import { cachedCyberwareLookup, type CyberwareLookup } from '@shared/data/cyberwareInstall';
import { CYBERWARE_PREREQ_ERROR, cyberwarePrereqProblems } from './cyberwareLimbs';
import { chosenKitItems, openKitChoices, savedCyberware, withKit, wizardKit } from './kitState';

export { CYBERWARE_PREREQ_ERROR };

/**
 * #477 C1: the derived cyberware rules over the hydrated snapshot, memoised per `getCyberware()` array (a hydrate
 * replaces it, so a new snapshot rebuilds the lookup; `WizardShell` recomputes compliance on `snapshotVersion`).
 */
export function complianceCyberwareLookup(): CyberwareLookup {
  return cachedCyberwareLookup(getCyberware());
}

export interface ComplianceWarning {
  field: string;
  message: string;
  /** `error` blocks Finish (`blockingErrors`); `info` never blocks. */
  severity: 'error' | 'info';
}

export interface DerivedValues {
  hp: number;
  seriouslyWoundedThreshold: number;
  deathSave: number;
  humanity: number;
}

export const SKILL_POINTS_TOTAL = CREATION_SKILL_POINTS;
export { EQUIPMENT_BUDGET, FASHION_BUDGET, PATRON_CYBERWARE_BUDGET };

/**
 * Creation skill points spent (Complete Package): every Level costs its multiplier, Basic Skills
 * included (no free baseline); the free cultural language (`freeLanguage`, its name) costs nothing up to Level 4.
 */
export function skillCreationCost(skills: CharacterSkill[], freeLanguage: string): number {
  return skillPointCost(skills, getSkillCostMultiplier, freeLanguage);
}

export interface EquipmentBudget {
  /** Paid from the equipment budget, `spill` included. */
  spent: number;
  /** Paid from the fashion budget (at most `FASHION_BUDGET`). */
  fashionSpent: number;
  /** #481: fashion the fashion budget does not cover, paid from the equipment budget; absent when none. */
  spill?: number;
  /** Selections the current catalog does not list: their cost is not counted (the server stores them unpriced). */
  unpriced: number;
  /** #669: a selection is a vehicle priced per room. It is not counted; the server refuses the create. */
  perRoom?: true;
  /** #483, only with a patron: spent of the patron budget, and whether the mandatory install is missing. */
  patronSpent?: number;
  patronInstallMissing?: boolean;
  /** #486: a chosen kit item has no row in the build; the server refuses the create. */
  kitMissing?: true;
  /** #607: a weapon in a quality the catalog has no price for. It is not counted; the server refuses the create. */
  notSold?: true;
  /** #567: a Cyberarm's Cyberdeck option without a deck to go in it. */
  armDeckMissing?: true;
}

/**
 * #473: the catalog row for a selected name, matched like the server's `getItemByKey`: canonical name
 * (`canonicalCyberwareName`: NFKC, trim, lowercase), first row wins. Array `find` only (names never become object keys).
 */
export function findCatalogByName<T extends { name: string }>(rows: readonly T[], name: string): T | undefined {
  const wanted = canonicalCyberwareName(name);
  return rows.find((r) => typeof r.name === 'string' && canonicalCyberwareName(r.name) === wanted);
}

/**
 * One structured gear entry as sent, with its purchase count (`creationQty`). `ammo_type` (a known type only)
 * goes with Ammunition entries only (#474).
 */
function gearPayloadEntry(g: GearItem): GearItem {
  const base: GearItem = {
    name: g.name.trim().slice(0, 200), cost: g.cost, category: g.category.trim().slice(0, 100), quantity: creationQty(g),
  };
  if (g.category !== CREATION_AMMO_CATEGORY || !isAmmoType(g.ammo_type)) return base;
  return { ...base, ammo_type: g.ammo_type };
}

/**
 * The purchase lists the wizard sends (`buildCharacter`), shaped exactly as the server's create payload reads them, the
 * starting kit (#486) included.
 */
export function creationPurchasePayload(
  wizard: WizardState,
): Pick<CyberpunkCharacter, 'weapons' | 'armor' | 'cyberware' | 'gear' | 'fashion' | 'patron'> {
  const state = withKit(wizard);
  const { character } = state;
  const sel = state.armorSelections ?? {};
  const patronName = cleanPatronName(character.patron?.name);
  return {
    patron: character.patron && { kind: character.patron.kind, ...(patronName ? { name: patronName } : {}) },
    weapons: character.weapons,
    cyberware: savedCyberware(character.cyberware),
    // Only the names are priced (the client SP is never read by the server).
    armor: sel.head || sel.body || sel.shield
      ? { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 }, head_name: sel.head, body_name: sel.body, shield_name: sel.shield }
      : undefined,
    gear: [
      ...(character.gear ?? [])
        .filter(g => typeof g === 'string' || g.category !== 'Program')
        .map(g => typeof g === 'string'
          ? g.trim().slice(0, 200)
          : gearPayloadEntry(g)),
      ...(state.programSelections ?? []).map(p => ({ name: p.name.trim().slice(0, 200), cost: p.cost, category: 'Program' }) satisfies GearItem),
    ],
    fashion: (state.fashionItems ?? []).length > 0
      ? state.fashionItems.map(f => ({ name: f.name.trim().slice(0, 200), cost: f.cost }))
      : undefined,
  };
}

/**
 * #473: `getItemByKey` over the hydrated snapshot: `<category>:<name>`, purchasable categories only, canonical name
 * (NFKC, trim, lowercase), first row wins.
 */
export function snapshotCreationLookup(): CreationLookup {
  const lists = new Map<string, readonly Record<string, unknown>[]>([
    ['weapons', getWeapons() as unknown as Record<string, unknown>[]],
    ['armor', getArmor() as unknown as Record<string, unknown>[]],
    ['cyberware', getCyberware() as unknown as Record<string, unknown>[]],
    ['gear', getGear() as unknown as Record<string, unknown>[]],
    ['fashion', getFashion() as unknown as Record<string, unknown>[]],
    ['programs', getNetrunnerPrograms() as unknown as Record<string, unknown>[]],
    ['ammunition', getAmmunition() as unknown as Record<string, unknown>[]],
    ['weapon-attachments', getWeaponAttachments() as unknown as Record<string, unknown>[]],
    ['vehicles', getVehicles() as unknown as Record<string, unknown>[]],
  ]);
  return (key) => {
    const colon = key.indexOf(':');
    if (colon === -1) return undefined;
    const catalogCategory = key.slice(0, colon);
    const rows = lists.get(catalogCategory);
    if (!rows) return undefined;
    const wanted = canonicalCyberwareName(key.slice(colon + 1));
    const item = rows.find((r) => typeof r.name === 'string' && canonicalCyberwareName(r.name) === wanted);
    return item ? { item, catalogCategory } : undefined;
  };
}

/**
 * Wizard spend, computed with the server seed's own rules (#473): `resolveCreationPurchases` + `creationTotals` over
 * the snapshot, on the payload `buildCharacter` sends, so the wizard's money equals the seeded balance. Client costs
 * are never read. A selection the catalog lacks counts toward `unpriced` and spends 0; a shield the catalog lacks
 * (the server refuses the create) is counted unpriced too. Rows the server skips (a shield in a head/body slot, an
 * armor row with no wearable slot, an oversize row) are neither charged nor counted. #669: `resolveCreationPurchases`
 * throws on a per-room vehicle, so the lookup hides that row here (a render must not throw) and `perRoom` reports it.
 */
export function computeEquipmentBudget(state: WizardState): EquipmentBudget {
  const snapshotLookup = snapshotCreationLookup();
  const perRoomNames = new Set<string>();
  const lookup: CreationLookup = (key) => {
    const hit = snapshotLookup(key);
    if (!hit || !isPerRoomVehicle(hit)) return hit;
    perRoomNames.add(canonicalCyberwareName(key.slice(key.indexOf(':') + 1)));
    return undefined;
  };
  const payload = creationPurchasePayload(state);
  let unpriced = 0;
  const shieldName = payload.armor?.shield_name;
  if (payload.armor && shieldName && !lookup(`armor:${shieldName}`)) {
    payload.armor = { ...payload.armor, shield_name: undefined };
    unpriced += 1;
  }
  const kit = chosenKitItems(state);
  const purchases = resolveCreationPurchases(payload as CyberpunkCharacter, lookup, undefined, kit, { economy: getEconomy() });
  for (const p of purchases) {
    if (p.catalogItem === null && !p.kitQuantity && !perRoomNames.has(canonicalCyberwareName(p.name))) unpriced += 1;
  }
  const charge = creationCharge(creationTotals(purchases), wizardMoney(state));
  return {
    spent: charge.equipment, fashionSpent: charge.fashion, unpriced,
    ...(charge.spill > 0 ? { spill: charge.spill } : {}),
    ...(payload.patron ? { patronSpent: patronSpent(purchases), patronInstallMissing: patronInstallMissing(purchases) } : {}),
    ...(perRoomNames.size > 0 ? { perRoom: true as const } : {}),
    ...(armDecksMissing(purchases) > 0 ? { armDeckMissing: true as const } : {}),
    ...(purchases.some((p) => p.notSold) ? { notSold: true as const } : {}),
    ...(kitMissing(purchases, kit) ? { kitMissing: true as const } : {}),
  };
}

/** The money of the character's creation method: the two budgets, or a guided character's extra cash (#486). */
export function wizardMoney(state: WizardState): { equipment: number; fashion: number } {
  return creationBudget(state.character.creation_method);
}

/** #481: what is left for fashion and fashionware: the fashion budget, then the equipment budget (Core PDF p.43). */
export function fashionMoneyLeft(state: WizardState, budget: EquipmentBudget): number {
  const money = wizardMoney(state);
  return money.fashion - budget.fashionSpent + money.equipment - budget.spent;
}

export const ARM_DECK_TEXT = 'The Cyberdeck option of a Cyberarm needs a cyberdeck to go in it: add one, or remove the option';

export const KIT_MISSING_TEXT = 'The catalog has no complete starting kit for this role. Re-extract the Core Rulebook in Sourcebooks, or use the Complete Package';

/** #483: what is left of the patron budget; 0 without a patron. */
export function patronMoneyLeft(budget: EquipmentBudget): number {
  return budget.patronSpent === undefined ? 0 : PATRON_CYBERWARE_BUDGET - budget.patronSpent;
}

/**
 * Money to save. Edit mode (#658) with a finite saved money: that money, clamped to [0, MAX_CHARACTER_MONEY]; an edit
 * never buys or sells, and the server keeps its own value anyway.
 * Create mode (or an edited character without saved money): the method's equipment money (2550 or 500) less `spent`; when some selections are unpriced (counted
 * as 0) it is capped at the money already in state, so an unpriced cost is never refunded (#251).
 */
export function startingMoney(state: WizardState, budget: EquipmentBudget): number {
  const saved = state.character.money;
  if (state.editing && typeof saved === 'number' && Number.isFinite(saved)) {
    return Math.min(MAX_CHARACTER_MONEY, Math.max(0, saved));
  }
  const { equipment } = wizardMoney(state);
  const remaining = Math.max(0, equipment - budget.spent);
  if (budget.unpriced === 0) return remaining;
  const current = state.character.money;
  const held = typeof current === 'number' && Number.isFinite(current) ? Math.max(0, current) : equipment;
  return Math.min(remaining, held);
}

/** Shown beside `getDerivedValues` in edit mode, where installed cyberware and the GM's maximum are not in the build. */
export const EDIT_DERIVED_NOTE = 'From the STATs alone. Installed cyberware and a GM override are applied when you save.';

/**
 * The values shown while building (#487). `effects`: the BODY implants of the build (`creationBodyEffects`). The server
 * computes the stored ones itself.
 */
export function getDerivedValues(stats: Partial<CharacterStats>, effects: readonly BodyEffect[] = []): DerivedValues {
  const body = stats.BODY ?? 2;
  const will = stats.WILL ?? 2;
  const emp = stats.EMP ?? 2;

  const raised = effectiveBody(body, effects);
  const hp = maxHp(raised, will);
  const seriouslyWoundedThreshold = seriouslyWoundedAt(hp);
  const deathSave = raised;
  const humanity = emp * 10;

  return { hp, seriouslyWoundedThreshold, deathSave, humanity };
}

/**
 * The BODY effects of the chosen cyberware whose STAT minimums are met, as the server will install it. Edit mode has
 * none: that list is what was bought at creation, not what is installed now.
 */
export function creationBodyEffects(state: WizardState): BodyEffect[] {
  if (state.editing) return [];
  const lookup = complianceCyberwareLookup();
  const names = (state.character.cyberware ?? []).map((c) => (typeof c === 'string' ? c : c.name));
  const met = statMinimumsMet(names, state.character.stats, lookup);
  return names.flatMap((n, i) => (met[i] ? lookup(n)?.body_effect ?? [] : []));
}

/** EMP after the Humanity Loss of the chosen cyberware (Core PDF p.81, p.118), for the skill totals. */
export function creationEmp(character: WizardState['character']): number {
  const base = character.stats?.EMP ?? 2;
  const loss = (character.cyberware ?? []).reduce((sum, c) => sum + (typeof c === 'string' ? 0 : c.humanity_cost ?? 0), 0);
  // #471: the one EMP rule; Humanity below the floor is clamped so the result stays 0
  return loweredEmp(base, Math.max(HUMANITY_MIN, base * 10 - loss));
}

export function checkCompliance(state: WizardState): ComplianceWarning[] {
  const warnings: ComplianceWarning[] = [];
  const { character } = state;
  const stats = character.stats;

  // The server refuses a nameless character, and `buildCharacter` would save a missing role as Solo.
  if (!character.name?.trim()) warnings.push({ field: 'name', message: 'Name is required', severity: 'error' });
  if (!character.role) warnings.push({ field: 'role', message: 'Pick a role', severity: 'error' });

  // a-d) #480: the creation limits (STATs, skills, starting rank), the same check as the server. A new character only:
  // editing a saved one keeps the advancement rules.
  if (!state.editing) {
    const templates = getRoleTemplates();
    for (const p of creationProblems(character, getSkillCostMultiplier, (role) => guidedTemplates(templates, role))) warnings.push({ ...p, severity: 'error' });
    const rank = character.role_ability_rank;
    if (isOpenRank(rank) && rank > START_RANK) {
      warnings.push({ field: 'role_ability_rank', message: `Role Ability starts at rank ${rank} instead of ${START_RANK}: only with your GM's permission`, severity: 'info' });
    }
  }

  // e) Humanity (the maximum HP is the server's own, #487)
  if (stats) {
    const empHumanity = (stats.EMP ?? 2) * 10;
    let cyberwareCost = 0;
    const cyberwareList = character.cyberware ?? [];
    for (const entry of cyberwareList) {
      if (typeof entry !== 'string') {
        cyberwareCost += entry.humanity_cost ?? 0;
      }
    }
    const expectedHumanity = empHumanity - cyberwareCost;
    if (character.humanity !== undefined && character.humanity !== expectedHumanity) {
      warnings.push({
        field: 'humanity',
        message: `Humanity manually set to ${character.humanity} (calculated: ${Math.round(expectedHumanity)})`,
        severity: 'info',
      });
    }
  }

  // #658: the checks below are about purchases, which edit mode cannot change.
  if (state.editing) return warnings;

  // g) Equipment budget (computed from selected items). #473: a hard limit at creation (the server refuses the build,
  // p.105/p.106), so an error that blocks Finish.
  const budget = computeEquipmentBudget(state);
  const money = wizardMoney(state);
  const guided = guidedMethod(character.creation_method) !== undefined;
  if (budget.spent > money.equipment) {
    const excess = budget.spent - money.equipment;
    warnings.push({
      field: 'equipmentBudget',
      message: `${guided ? 'Extra cash' : 'Equipment budget'} exceeded by ${excess}eb`,
      severity: 'error',
    });
  }

  // g1) #486: a guided character takes the whole kit of the role, one choice per pick-one entry (the server checks it too).
  if (guided && character.role) {
    const open = openKitChoices(state);
    if (!wizardKit(state) || budget.kitMissing) warnings.push({ field: 'kit', message: KIT_MISSING_TEXT, severity: 'error' });
    else if (open > 0) warnings.push({ field: 'kit', message: `${CREATION_ERRORS.KIT} (${open} left)`, severity: 'error' });
  }

  // g2) #483: the server refuses a patron without the mandatory install.
  if (budget.notSold) warnings.push({ field: 'equipmentBudget', message: CREATION_ERRORS.QUALITY, severity: 'error' });
  if (budget.patronInstallMissing) warnings.push({ field: 'patron', message: CREATION_ERRORS.PATRON, severity: 'error' });

  // h) Fashion paid from the equipment budget (#481): allowed, so a note only.
  if (budget.spill && !guided) {
    warnings.push({
      field: 'fashionSpill',
      message: `${budget.spill}eb of fashion is over the fashion budget and paid from the equipment budget`,
      severity: 'info',
    });
  }

  // h2) A shield the catalog lacks: the server refuses that create (UNKNOWN_SHIELD_ERROR, 400), so it blocks Finish.
  const shieldName = state.armorSelections?.shield;
  if (shieldName && !snapshotCreationLookup()(`armor:${shieldName}`)) {
    warnings.push({ field: 'shield', message: UNKNOWN_SHIELD_ERROR, severity: 'error' });
  }

  // h2b) #669: a vehicle priced per room: the server refuses that create with the same text.
  if (budget.perRoom) warnings.push({ field: 'vehiclePurchase', message: VEHICLE_ERRORS.CREATION, severity: 'error' });

  // h3) #477: unmet cyberware prerequisites (STAT minimums, other cyberware), a natural limb with more than one piece,
  // and a cyberlimb whose options cost more than its slots. Fixed text, one entry per problem.
  const prereqProblems = cyberwarePrereqProblems(state, complianceCyberwareLookup());
  for (let i = 0; i < prereqProblems; i += 1) {
    warnings.push({ field: 'cyberware', message: CYBERWARE_PREREQ_ERROR, severity: 'error' });
  }

  // #550: a chip whose Skill is still open does nothing; it can also be chosen on the sheet later.
  const chipRules = complianceCyberwareLookup();
  const openChips = (character.cyberware ?? []).filter((c) =>
    typeof c !== 'string' && c.chip_skill === undefined && chipRules(c.name)?.chip_level !== undefined).length;
  if (openChips > 0) {
    warnings.push({
      field: 'cyberware', severity: 'info',
      message: `${openChips} Skill Chip${openChips === 1 ? ' has' : 's have'} no Skill yet and ${openChips === 1 ? 'does' : 'do'} nothing until you choose it here or on the sheet`,
    });
  }

  // h4) #567: a cyberdeck in a Cyberarm needs the deck itself (Core PDF p.365).
  if (budget.armDeckMissing) warnings.push({ field: 'cyberware', message: ARM_DECK_TEXT, severity: 'error' });

  // i) Selections the current catalog does not list (count only: names are catalog/user text).
  // Info only, so an empty or partial catalog never blocks Finish.
  if (budget.unpriced > 0) {
    const n = budget.unpriced;
    warnings.push({
      field: 'catalogPricing',
      message: `${n} selected item${n === 1 ? ' is' : 's are'} not in the current catalog; ${n === 1 ? 'its cost is' : 'their costs are'} not counted in the budget`,
      severity: 'info',
    });
  }

  return warnings;
}

/** Text colour of a compliance message: errors red, info cyan. */
export function severityTextClass(severity: ComplianceWarning['severity']): string {
  return severity === 'error' ? 'text-danger' : 'text-neon-cyan';
}

/** The problems that block Finish (creation limits #480, purchases #473). */
export function blockingErrors(warnings: readonly ComplianceWarning[]): ComplianceWarning[] {
  return warnings.filter((w) => w.severity === 'error');
}

export function getAffordabilityVariant(cost: number, remaining: number): 'default' | 'warning' | 'danger' {
  if (cost > remaining) return 'danger';           // can't afford — always red
  if (cost >= remaining * 0.75) return 'warning';  // affordable but uses ≥75% of what's left
  return 'default';
}
