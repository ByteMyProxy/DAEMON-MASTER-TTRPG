import type { BoughtQuality } from '../../shared/data/weaponQuality.js';
import { AWARENESS_ERRORS } from '../../shared/rules/combatAwareness.js';
import { asObject, ownValue } from '../../shared/utils/rawObject.js';
import { KIT_ERRORS } from '../../shared/data/vehicleKit.js';
import { readSaleOrder, SALE_ERRORS, type SaleResult } from '../../shared/rules/selling.js';
import { LUCK_ERRORS, readLuckSpent } from '../../shared/rules/luck.js';
import { sculptOrderProblem, type SculptOrder } from '../../shared/rules/bodysculpt.js';
import { SURGERY_ERRORS, type SurgeryMethod, type SurgeryOrder } from '../../shared/rules/surgery.js';
import type { InstallResult } from '../../shared/types/humanity.js';
import { therapyOrderProblem, type TherapyOrder } from '../../shared/rules/therapy.js';
import type { Side } from '../../shared/data/cyberwareMounts.js';
import { Router, Request, Response, NextFunction } from 'express';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors.js';
import { NIGHT_MARKET_ERRORS, stockOf } from '../../shared/rules/nightMarket.js';
import { SHIELD_ERRORS } from '../../shared/combat/shield.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import { CHIP_ERRORS } from '../../shared/data/skillChip.js';
import { UPGRADE_ERRORS } from '../../shared/data/vehicleUpgrades.js';
import { VEHICLE_WEAPON_ERRORS, type Facing } from '../../shared/data/vehicleWeapons.js';
import { SWITCHES, SWITCH_ERRORS } from '../../shared/data/vehicleEffects.js';
import { FIT_ERRORS } from '../../shared/data/attachments.js';
import { WORN_ERRORS } from '../../shared/data/wornHosts.js';
import { MAGAZINE_ERRORS } from '../../shared/data/magazine.js';
import { DECK_ERRORS, suitInUse, type EquipRun } from '../../shared/netrunning/deck.js';
import { CYBERWEAPON_ERRORS } from '../../shared/data/cyberweapon.js';
import { mirrorSheet } from '../utils/mirrorSheet.js';
import type { BillKind } from '../../shared/rules/livingEvents.js';
import { TRAUMA_TEAM_ERRORS, type TraumaTier } from '../../shared/rules/traumaTeam.js';
import { BILL_ERRORS } from '../../shared/rules/settlement.js';
import { LIVING_ERRORS, type HomeAct } from '../../shared/rules/living.js';
import {
  validateCheckout,
  validateWishlist,
  validateBalancePatch,
  validateEquip,
  validateCyberwareInstall,
  validateCyberwareUninstall,
  validateCyberwareHlRoll,
  validateDeckInstall,
  validateChipSkill,
  validateCoat,
  validateShorted,
  validateHeldItem, validateMotorpool, validateVehicleUpgrade, validateHostOption, validateReload, validateReloadAction, validateMount, validateFamilyGift,
  validateBodysculpt,
  validateHumanityTherapy,
  validateLifestyle, validateHome, validateBill, validatePayFirst, validateCorporation, validateCoverage,
  validateCyberwareDestroy,
  validateCyberwareMedicalGrade,
  formatInventoryValidationErrors,
} from '../../shared/schemas/inventory.js';

const router = Router();

/** #546: a cyberware change; in a campaign a chip or a Cyberarm on a Quick Change Mount takes the Turn's Action in combat. */
async function withItsAction<T>(
  svc: ServiceRequest['services'], characterId: string, inventoryId: string, change: 'install' | 'uninstall', act: () => T,
): Promise<T> {
  const takes = (): boolean => svc.inventoryService.takesAnAction(characterId, inventoryId, change);
  const campaignId = svc.inventoryService.campaignOf(characterId);
  return campaignId !== null && takes() ? svc.netrunningService.changeCyberware(campaignId, characterId, takes, act) : act();
}

/** #557: while the GM plays the character, the player does not act as them; what earns or restores Humanity stays open. */
async function byPlayer(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    await (req as ServiceRequest).services.combatService.checkPlayer(req.params.characterId);
    next();
  } catch (error) { next(error); }
}

/** #594: the NPC of the fight who does the work; null: the character, whom the player has to play. */
async function workerOf(svc: ServiceRequest['services'], characterId: string, campaignId: string | null, combatantId: unknown): Promise<string | null> {
  if (combatantId !== undefined) {
    if (!isValidUUID(combatantId as string)) throw new ValidationError(VEHICLE_WEAPON_ERRORS.INVALID);
    const fight = campaignId === null ? null : svc.encounterService.getActive(campaignId);
    if (!fight) throw new ValidationError(VEHICLE_WEAPON_ERRORS.NO_FIGHT);
    const row = fight.combatants.find((c) => c.id === combatantId);
    if (!row) throw new NotFoundError('Combatant');
    if (row.kind !== 'player') return row.id;
  }
  await svc.combatService.checkPlayer(characterId);
  return null;
}

// ── Balance ──────────────────────────────────────────────────────────────────

// GET /api/inventory/:characterId/balance
router.get('/:characterId/balance', (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    const svc = (req as ServiceRequest).services;
    const balance = svc.inventoryService.getBalance(req.params.characterId);
    res.json({ balance });
  } catch (error) { next(error); }
});

// PATCH /api/inventory/:characterId/balance
router.patch('/:characterId/balance', (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!validateBalancePatch(req.body)) {
      throw new ValidationError(formatInventoryValidationErrors(validateBalancePatch.errors));
    }
    const { amount, description, source } = req.body as { amount: number; description: string; source?: string };
    const auditDescription = source ? `[${source}] ${description}` : description;
    const svc = (req as ServiceRequest).services;
    const newBalance = svc.inventoryService.adjustBalance(req.params.characterId, amount, auditDescription);
    res.json({ balance: newBalance });
  } catch (error) { next(error); }
});

// PUT /api/inventory/:characterId/lifestyle — the Lifestyle paid from the next month on (#616, Core PDF p.378)
router.put('/:characterId/lifestyle', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!validateLifestyle(req.body)) throw new ValidationError(LIVING_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const living = svc.livingService.setLifestyle(req.params.characterId, (req.body as { name: string }).name);
    await mirrorSheet(svc, svc.inventoryService.campaignOf(req.params.characterId));
    res.json({ living });
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/home - rent, buy or move into a home (#617, Core PDF p.154, p.379-381)
router.post('/:characterId/home', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!validateHome(req.body)) throw new ValidationError(LIVING_ERRORS.HOME_INVALID);
    const svc = (req as ServiceRequest).services;
    const { act, name } = req.body as { act: HomeAct; name: string };
    const moved = svc.livingService.moveHome(req.params.characterId, act, name);
    await mirrorSheet(svc, svc.inventoryService.campaignOf(req.params.characterId));
    res.json(moved);
  } catch (error) { next(error); }
});

// PUT /api/inventory/:characterId/corporation - an Exec left or joined a Corporation (#617, Core PDF p.154). The GM's record too.
router.put('/:characterId/corporation', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!validateCorporation(req.body)) throw new ValidationError(LIVING_ERRORS.HOME_INVALID);
    const svc = (req as ServiceRequest).services;
    const living = svc.livingService.setCorporation(req.params.characterId, (req.body as { member: boolean }).member);
    await mirrorSheet(svc, svc.inventoryService.campaignOf(req.params.characterId));
    res.json({ living });
  } catch (error) { next(error); }
});

// PUT /api/inventory/:characterId/trauma-team - buys, changes or ends Trauma Team coverage (#541, Core PDF p.224-225)
router.put('/:characterId/trauma-team', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!validateCoverage(req.body)) throw new ValidationError(TRAUMA_TEAM_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const done = svc.livingService.setCoverage(req.params.characterId, (req.body as { tier: TraumaTier | 'none' }).tier);
    await mirrorSheet(svc, svc.inventoryService.campaignOf(req.params.characterId));
    res.json(done);
  } catch (error) { next(error); }
});

// PUT /api/inventory/:characterId/pay-first - which monthly bill is paid first when the money does not cover both (#618, Core PDF p.378)
router.put('/:characterId/pay-first', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!validatePayFirst(req.body)) throw new ValidationError(LIVING_ERRORS.PAY_FIRST);
    const svc = (req as ServiceRequest).services;
    const living = svc.livingService.setPayFirst(req.params.characterId, (req.body as { what: BillKind }).what);
    await mirrorSheet(svc, svc.inventoryService.campaignOf(req.params.characterId));
    res.json({ living });
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/pay-bill - pays the rent or the Lifestyle of this month late (#618), or the hospital (#623)
router.post('/:characterId/pay-bill', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!validateBill(req.body)) throw new ValidationError(BILL_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    await svc.combatService.checkAlive(req.params.characterId); // the dead owe nothing
    const done = svc.livingService.payLate(req.params.characterId, (req.body as { what: BillKind }).what);
    await mirrorSheet(svc, svc.inventoryService.campaignOf(req.params.characterId));
    res.json(done);
  } catch (error) { next(error); }
});

// ── Inventory ─────────────────────────────────────────────────────────────────

// GET /api/inventory/:characterId/items
router.get('/:characterId/items', (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    const svc = (req as ServiceRequest).services;
    const items = svc.inventoryService.getInventory(req.params.characterId);
    res.json({ items });
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/checkout
router.post('/:characterId/checkout', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!validateCheckout(req.body)) {
      throw new ValidationError(formatInventoryValidationErrors(validateCheckout.errors));
    }
    const { items, source, npc_id } = req.body as { items: Array<{ itemKey: string; quantity: number; ammoType?: string; quality?: BoughtQuality; rooms?: number }>; source: 'street' | 'night_market'; npc_id?: string };
    const svc = (req as ServiceRequest).services;
    const { characterId } = req.params;
    if (source === 'night_market') { // #620: the campaign's open market
      const at = svc.inventoryService.campaignOf(characterId);
      const market = at === null ? null : await svc.nightMarketService.get(at);
      if (!market) throw new ConflictError(NIGHT_MARKET_ERRORS.NONE);
      res.status(201).json(svc.inventoryService.checkout(characterId, items, source, stockOf(market)));
      return;
    }
    const campaignId = npc_id === undefined ? null : svc.inventoryService.campaignOf(characterId);
    if (npc_id !== undefined && campaignId === null) throw new NotFoundError('NPC not found');
    const fixer = campaignId === null ? undefined : svc.npcService.get(campaignId, npc_id!);
    const result = svc.inventoryService.checkout(characterId, items, source, svc.inventoryService.marketAccess(characterId, fixer));
    res.status(201).json(result);
  } catch (error) { next(error); }
});

// GET /api/inventory/:characterId/items/:inventoryId/price: what one of it is worth and how many there are, for the sale (#621)
router.get('/:characterId/items/:inventoryId/price', (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    const { inventoryService } = (req as ServiceRequest).services;
    const { quantity } = inventoryService.worthOf(req.params.characterId, req.params.inventoryId);
    const { name, lot, price, broken } = inventoryService.worthOf(req.params.characterId, req.params.inventoryId, 1);
    res.json({ name, quantity, lot, price, broken });
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/sell
router.post('/:characterId/sell', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    const order = readSaleOrder(req.body);
    if (!order) throw new ValidationError(SALE_ERRORS.INVALID);
    const luck = readLuckSpent((req.body as { luck_spent?: unknown }).luck_spent);
    if (luck === null) throw new ValidationError(LUCK_ERRORS.INVALID);
    const { inventoryId, quantity } = order;
    const svc = (req as ServiceRequest).services;
    await svc.combatService.assertNotInRun(req.params.characterId, inventoryId);
    const { characterId } = req.params;
    const campaignId = svc.inventoryService.campaignOf(characterId);
    if (order.route !== 'discard') { // #621
      if (campaignId === null) throw new ValidationError(SALE_ERRORS.NO_CAMPAIGN);
      return res.json(await svc.combatService.sell(campaignId, characterId, order, luck));
    }
    const discard = (): SaleResult => {
      const { name } = svc.inventoryService.worthOf(characterId, inventoryId, quantity);
      const { newBalance } = svc.inventoryService.sellItem(characterId, inventoryId, undefined, quantity);
      return { route: 'discard', base: 0, eb: 0, newBalance, text: `${name} is gone` };
    };
    const suit = svc.inventoryService.isWornSuit(characterId, inventoryId);
    if (campaignId === null || (!suit && !svc.inventoryService.isShieldRow(characterId, inventoryId))) return res.json(discard());
    // #525: throwing a shield away is no way past the Action of dropping it; it takes none itself
    res.json(await svc.netrunningService.ownAction(campaignId, (actionsCount, _scope, { netrun_state: run }) => {
      if (suit && run?.active && suitInUse(run)) throw new ConflictError(DECK_ERRORS.SALE_IN_RUN); // #613: read again under the lock
      if (!suit && actionsCount && svc.inventoryService.shieldTakesAction(characterId, inventoryId, false)) throw new ConflictError(SHIELD_ERRORS.ONE);
      return discard();
    }, '', () => false));
  } catch (error) { next(error); }
});

// PATCH /api/inventory/:characterId/items/:inventoryId — equip/unequip
router.patch('/:characterId/items/:inventoryId', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateEquip(req.body)) {
      throw new ValidationError(formatInventoryValidationErrors(validateEquip.errors));
    }
    const { equipped, slot } = req.body as { equipped: boolean; slot?: 'head' | 'body' | 'set' | 'shield' | Side };
    const svc = (req as ServiceRequest).services;
    const { characterId, inventoryId } = req.params;
    const equip = (actionsCount = false, run?: EquipRun) => svc.inventoryService.setEquipped(characterId, inventoryId, equipped, slot, actionsCount, run);
    const onTheGround = () => svc.inventoryService.isOnTheGround(characterId, inventoryId);
    const campaignId = svc.inventoryService.campaignOf(characterId);
    // #521: picking something up is an Action (Core PDF p.127)
    const pickUp = () => equipped && onTheGround();
    // #525: and so is taking a shield in hand or dropping it
    const shield = svc.inventoryService.isShieldRow(characterId, inventoryId);
    // #609 (Core PDF p.348): and putting a glove on or taking it off
    const glove = () => svc.inventoryService.gloveTakesAction(characterId, inventoryId, equipped);
    // #613: while a suit is worn, what is changed about armor is asked of the run too; it takes no Action
    const suited = svc.inventoryService.mayTakeSuitOff(characterId, inventoryId);
    if (campaignId === null || (!shield && !pickUp() && !glove() && !suited)) return res.json(equip());
    const log = glove() ? `GLOVE: ${equipped ? 'put on' : 'taken off'}` : pickUp() ? 'PICK UP: an item from the ground' : equipped ? 'SHIELD: taken in hand' : 'SHIELD: dropped';
    res.json(await svc.netrunningService.ownAction(campaignId, (counts, _scope, { netrun_state: run }) => equip(counts, run?.active ? run : undefined), log, () => glove() || pickUp() || (shield && svc.inventoryService.shieldTakesAction(characterId, inventoryId, equipped))));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/cyberware/:inventoryId/install — the only write path for install state (#288)
router.post('/:characterId/cyberware/:inventoryId/install', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateCyberwareInstall(req.body)) {
      throw new ValidationError(formatInventoryValidationErrors(validateCyberwareInstall.errors));
    }
    // #558: `method` with the surgeon's numbers, for cyberware whose installation was not in its price
    const { side, host, method, tech, skill_level } = req.body as { side?: Side; host?: string; method?: SurgeryMethod; tech?: number; skill_level?: number };
    const order: SurgeryOrder | undefined = method && { method, tech, skill_level };
    const svc = (req as ServiceRequest).services;
    const { characterId, inventoryId } = req.params;
    const injuries = await svc.combatService.injuriesOf(characterId);
    await svc.combatService.assertNoSurgeryInRun(characterId);
    const campaignId = svc.inventoryService.campaignOf(characterId);
    if (campaignId !== null && !svc.inventoryService.takesAnAction(characterId, inventoryId, 'install')) {
      res.json(await svc.combatService.installCyberware(campaignId, characterId, inventoryId, { side, host, order }));
      return;
    }
    // In a campaign this way is for an Action only: a surgeon's order never goes along, so a piece that turned into surgery meanwhile is refused
    if (campaignId !== null && order) throw new ValidationError(SURGERY_ERRORS.NOT_NEEDED);
    const { campaignId: _campaign, ...result } = await withItsAction(svc, characterId, inventoryId, 'install', () =>
      svc.inventoryService.installCyberware(characterId, inventoryId, side, host, injuries, order));
    await mirrorSheet(svc, campaignId);
    res.json({ ...result, hours: 0 } satisfies InstallResult); // an Action, or no campaign to keep time
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/cyberware/:inventoryId/hl-roll — server-held Humanity Loss roll before install (#292)
router.post('/:characterId/cyberware/:inventoryId/hl-roll', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateCyberwareHlRoll(req.body)) {
      throw new ValidationError(formatInventoryValidationErrors(validateCyberwareHlRoll.errors));
    }
    const { side, host } = req.body as { side?: Side; host?: string };
    const svc = (req as ServiceRequest).services;
    const injuries = await svc.combatService.injuriesOf(req.params.characterId);
    res.json(svc.inventoryService.rollHumanityLossForInstall(req.params.characterId, req.params.inventoryId, side, host, injuries));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/cyberware/:inventoryId/chip-skill — the Skill a Skill Chip was made for, chosen once (#550)
router.post('/:characterId/cyberware/:inventoryId/chip-skill', (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateChipSkill(req.body)) throw new ValidationError(CHIP_ERRORS.INVALID);
    const { skill } = req.body as { skill: string };
    res.json({ item: (req as ServiceRequest).services.inventoryService.nameSkillChip(req.params.characterId, req.params.inventoryId, skill) });
  } catch (error) { next(error); }
});

/** #552, #553: the owned item goes into the implant (`hold`) or comes out of it (`release`): a round with an Action, all else outside a fight and a run. */
for (const change of ['hold', 'release'] as const) {
  router.post(`/:characterId/cyberware/:inventoryId/${change}`, byPlayer, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { characterId, inventoryId } = req.params;
      if (!isValidUUID(characterId)) throw new ValidationError('Invalid character ID format');
      if (!isValidUUID(inventoryId)) throw new ValidationError('Invalid inventory item ID format');
      const { item_id } = (req.body ?? {}) as { item_id: string };
      if (!validateHeldItem(req.body) || !isValidUUID(item_id)) throw new ValidationError(CYBERWEAPON_ERRORS.INVALID);
      const { combatService, inventoryService, netrunningService } = (req as ServiceRequest).services;
      const act = () => inventoryService[change === 'hold' ? 'holdItem' : 'releaseItem'](characterId, inventoryId, item_id);
      const campaignId = inventoryService.campaignOf(characterId);
      if (inventoryService.isLoadable(characterId, inventoryId)) {
        res.json(campaignId === null ? act() : await netrunningService.ownAction(campaignId, act, 'RELOAD: a cyberweapon'));
        return;
      }
      // Last await before the write: a fight or run that starts meanwhile is seen.
      await combatService.assertNoFightOrRun(characterId);
      res.json(act());
    } catch (error) { next(error); }
  });
}

/** #604: an attachment goes onto a weapon or comes off it, outside a fight and a run. */
for (const change of ['attach', 'detach'] as const) {
  router.post(`/:characterId/weapons/:inventoryId/${change}`, byPlayer, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { characterId, inventoryId } = req.params;
      if (!isValidUUID(characterId)) throw new ValidationError('Invalid character ID format');
      if (!isValidUUID(inventoryId)) throw new ValidationError('Invalid inventory item ID format');
      const { item_id } = (req.body ?? {}) as { item_id: string };
      if (!validateHeldItem(req.body) || !isValidUUID(item_id)) throw new ValidationError(FIT_ERRORS.INVALID);
      res.json(await (req as ServiceRequest).services.combatService.changeAttachment(characterId, change, inventoryId, item_id));
    } catch (error) { next(error); }
  });
}

// POST /api/inventory/:characterId/vehicles/:inventoryId/upgrade - an upgrade goes onto a vehicle for good (#592, Core PDF p.164-166)
router.post('/:characterId/vehicles/:inventoryId/upgrade', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { characterId, inventoryId } = req.params;
    if (!isValidUUID(characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateVehicleUpgrade(req.body)) throw new ValidationError(UPGRADE_ERRORS.INVALID);
    const from = req.body as ({ item_id: string } | { family: string }) & { facing?: Facing };
    if ('item_id' in from && !isValidUUID(from.item_id)) throw new ValidationError(UPGRADE_ERRORS.INVALID);
    const { combatService, inventoryService } = (req as ServiceRequest).services;
    res.json(await combatService.workOnVehicles(characterId, () => inventoryService.upgradeVehicle(characterId, inventoryId, from)));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/vehicles/:inventoryId/mount - a weapon onto the swivelling mount or off it, an Action (#594, Core PDF p.165)
router.post('/:characterId/vehicles/:inventoryId/mount', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { characterId, inventoryId } = req.params;
    if (!isValidUUID(characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    const { mount_id, weapon_id, combatant_id } = (req.body ?? {}) as { mount_id: string; weapon_id: string | null; combatant_id?: string };
    if (!validateMount(req.body) || !isValidUUID(mount_id) || (weapon_id !== null && !isValidUUID(weapon_id))) throw new ValidationError(VEHICLE_WEAPON_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const campaignId = svc.inventoryService.campaignOf(characterId);
    const worker = await workerOf(svc, characterId, campaignId, combatant_id);
    const gun = { item: inventoryId, seat: 'passenger' } as const;
    const act = () => svc.inventoryService.mountWeapon(characterId, inventoryId, mount_id, weapon_id, worker !== null);
    if (campaignId === null) { res.json(act()); return; }
    if (worker !== null) { res.json(await svc.combatService.workAs(campaignId, worker, () => gun, act)); return; }
    res.json(await svc.netrunningService.ownAction(campaignId, () => {
      svc.combatService.assertCanWork(campaignId, gun);
      return act();
    }, 'MOUNT: a weapon on a vehicle'));
  } catch (error) { next(error); }
});

// PUT /api/inventory/:characterId/combat-awareness {split} - how a Solo splits the points of Combat Awareness (#505, Core PDF p.147): free outside a
// fight and before Initiative, an Action once it is rolled, and in a run without a fight, where the app counts Turns too
router.put('/:characterId/combat-awareness', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { characterId } = req.params;
    if (!isValidUUID(characterId)) throw new ValidationError('Invalid character ID format');
    const body = asObject(req.body);
    const split = ownValue(body, 'split');
    if (!body || Object.keys(body).length !== 1 || split === null || typeof split !== 'object') throw new ValidationError(AWARENESS_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const campaignId = svc.inventoryService.campaignOf(characterId);
    const act = () => ({ combat_awareness: svc.characterManager.setAwareness(characterId, campaignId, split, svc.gameDataService.getRoleAbilities()) });
    if (campaignId === null) { res.json(act()); return; }
    res.json(await svc.netrunningService.ownAction(campaignId, (_counts, _scope, state) => {
      svc.combatService.assertPlayerControls(characterId, state);
      return act();
    }, 'COMBAT AWARENESS: split anew', (state) => {
      const fight = svc.encounterService.getActive(campaignId);
      return fight ? fight.round !== null : state.netrun_state?.active === true;
    }));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/vehicles/:inventoryId/gift - the weapon a Nomad's Family gives with the first mount (#594, Core PDF p.165)
router.post('/:characterId/vehicles/:inventoryId/gift', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { characterId, inventoryId } = req.params;
    if (!isValidUUID(characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateFamilyGift(req.body)) throw new ValidationError(VEHICLE_WEAPON_ERRORS.INVALID);
    const { combatService, inventoryService } = (req as ServiceRequest).services;
    res.json(await combatService.workOnVehicles(characterId, () => inventoryService.takeFamilyGift(characterId, inventoryId, (req.body as { weapon: string }).weapon)));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/vehicles/:inventoryId/strips - spare spike strips go into the vehicle, an Action in a fight (#595, Core PDF p.166)
router.post('/:characterId/vehicles/:inventoryId/strips', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { characterId, inventoryId } = req.params;
    if (!isValidUUID(characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (Object.keys((req.body ?? {}) as object).length > 0) throw new ValidationError(KIT_ERRORS.INVALID);
    const { combatService, inventoryService, netrunningService } = (req as ServiceRequest).services;
    const campaignId = inventoryService.campaignOf(characterId);
    if (campaignId === null) { res.json(inventoryService.reloadSpikes(characterId, inventoryId)); return; }
    res.json(await netrunningService.ownAction(campaignId, () => combatService.reloadSpikes(campaignId, characterId, inventoryId), 'RELOAD: spike strips of a vehicle'));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/vehicles/:inventoryId/switch - ejector seats or the cloak on or off (#593, Core PDF p.165)
router.post('/:characterId/vehicles/:inventoryId/switch', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { characterId, inventoryId } = req.params;
    if (!isValidUUID(characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    const { what, on, ...rest } = (req.body ?? {}) as Record<string, unknown>;
    const which = SWITCHES.find((s) => s === what);
    if (!which || typeof on !== 'boolean' || Object.keys(rest).length > 0) throw new ValidationError(SWITCH_ERRORS.INVALID);
    const { combatService } = (req as ServiceRequest).services;
    if (on) await combatService.checkPlayer(characterId); // off is never refused
    res.json(await combatService.switchVehicle(characterId, inventoryId, which, on));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/motorpool - a Nomad's vehicle from the Family Motorpool (#592, Core PDF p.162-163)
router.post('/:characterId/motorpool', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { characterId } = req.params;
    if (!isValidUUID(characterId)) throw new ValidationError('Invalid character ID format');
    if (!validateMotorpool(req.body)) throw new ValidationError(UPGRADE_ERRORS.INVALID);
    const { combatService, inventoryService } = (req as ServiceRequest).services;
    res.json(await combatService.workOnVehicles(characterId, () => inventoryService.drawFamilyVehicle(characterId, (req.body as { vehicle: string }).vehicle)));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/worn/:hostId/option — cyberware into a glove or glasses, or out of them (#609, Core PDF p.348, p.355)
router.post('/:characterId/worn/:hostId/option', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { characterId, hostId } = req.params;
    if (!isValidUUID(characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(hostId)) throw new ValidationError('Invalid inventory item ID format');
    const { item_id, on } = (req.body ?? {}) as { item_id: string; on: boolean };
    if (!validateHostOption(req.body) || !isValidUUID(item_id)) throw new ValidationError(WORN_ERRORS.INVALID);
    res.json(await (req as ServiceRequest).services.combatService.hostOption(characterId, hostId, item_id, on));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/weapons/:inventoryId/reload — the Reload Action (#522, Core PDF p.170-171); `item_id` null empties the magazine
router.post('/:characterId/weapons/:inventoryId/reload', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { characterId, inventoryId } = req.params;
    if (!isValidUUID(characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    const { item_id, combatant_id } = (req.body ?? {}) as { item_id: string | null; combatant_id?: string };
    if (!validateReloadAction(req.body) || (item_id !== null && !isValidUUID(item_id))) throw new ValidationError(MAGAZINE_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const { combatService, inventoryService, netrunningService } = svc;
    const campaignId = inventoryService.campaignOf(characterId);
    const worker = await workerOf(svc, characterId, campaignId, combatant_id);
    const act = (scope: string | null = null) => inventoryService.reloadWeapon(characterId, inventoryId, item_id, scope);
    if (campaignId === null) { res.json(act()); return; }
    const place = () => inventoryService.vehicleWeaponOf(characterId, inventoryId); // #594
    if (worker !== null) { res.json(await combatService.workAs(campaignId, worker, place, act)); return; }
    res.json(await netrunningService.ownAction(campaignId, (_counts, scope) => {
      combatService.assertCanWork(campaignId, place());
      return act(scope);
    }, 'RELOAD: a weapon'));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/weapons/:inventoryId/coat — a vial goes on a Light Melee Weapon, an Action (#600, Core PDF p.356); `item_id` null: it has worn off
router.post('/:characterId/weapons/:inventoryId/coat', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { characterId, inventoryId } = req.params;
    if (!isValidUUID(characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    const { item_id } = (req.body ?? {}) as { item_id: string | null };
    if (!validateReload(req.body) || (item_id !== null && !isValidUUID(item_id))) throw new ValidationError(CYBERWEAPON_ERRORS.INVALID);
    const { inventoryService, netrunningService } = (req as ServiceRequest).services;
    const act = () => inventoryService.coatWeapon(characterId, inventoryId, item_id);
    const campaignId = item_id === null ? null : inventoryService.campaignOf(characterId);
    res.json(campaignId === null ? act() : await netrunningService.ownAction(campaignId, act, 'COAT: a blade'));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/weapons/:inventoryId/key — its biometric key is set to the character, or to nobody; no Action (#602)
router.post('/:characterId/weapons/:inventoryId/key', byPlayer, (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateCoat(req.body)) throw new ValidationError(CYBERWEAPON_ERRORS.INVALID);
    res.json((req as ServiceRequest).services.inventoryService.setBiometricKey(req.params.characterId, req.params.inventoryId, (req.body as { on: boolean }).on));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/cyberware/:inventoryId/coat — the vial goes onto the fangs, no Action (#552)
router.post('/:characterId/cyberware/:inventoryId/coat', byPlayer, (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateCoat(req.body)) throw new ValidationError(CYBERWEAPON_ERRORS.INVALID);
    const { on } = req.body as { on: boolean };
    res.json((req as ServiceRequest).services.inventoryService.setCoat(req.params.characterId, req.params.inventoryId, on));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/programs/:inventoryId/install — on a cyberdeck; takes an hour (#567)
router.post('/:characterId/programs/:inventoryId/install', byPlayer, (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateDeckInstall(req.body)) throw new ValidationError(formatInventoryValidationErrors(validateDeckInstall.errors));
    const { deckId } = req.body as { deckId: string };
    if (!isValidUUID(deckId)) throw new ValidationError('Invalid cyberdeck ID format');
    res.json((req as ServiceRequest).services.inventoryService.installProgram(req.params.characterId, req.params.inventoryId, deckId));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/programs/:inventoryId/uninstall — off its cyberdeck; takes an hour (#567)
router.post('/:characterId/programs/:inventoryId/uninstall', byPlayer, (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    res.json((req as ServiceRequest).services.inventoryService.uninstallProgram(req.params.characterId, req.params.inventoryId));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/humanity/therapy — therapy at a clinic or by another Medtech (#292, #556, Core PDF p.230-231)
router.post('/:characterId/humanity/therapy', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!validateHumanityTherapy(req.body)) {
      throw new ValidationError(formatInventoryValidationErrors(validateHumanityTherapy.errors));
    }
    const problem = therapyOrderProblem(req.body);
    if (problem) throw new ValidationError(problem);
    const order = req.body as TherapyOrder;
    const { inventoryService, combatService } = (req as ServiceRequest).services;
    const campaignId = inventoryService.campaignOf(req.params.characterId);
    res.json(campaignId === null
      ? inventoryService.prepareTherapy(req.params.characterId, order)() // nothing keeps time outside a campaign
      : await combatService.therapy(campaignId, req.params.characterId, order));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/bodysculpt — a new look, bought or by another Medtech (#557, Core PDF p.227-228)
router.post('/:characterId/bodysculpt', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!validateBodysculpt(req.body)) throw new ValidationError(formatInventoryValidationErrors(validateBodysculpt.errors));
    const problem = sculptOrderProblem(req.body);
    if (problem) throw new ValidationError(problem);
    const order = req.body as SculptOrder;
    const { inventoryService, combatService } = (req as ServiceRequest).services;
    const campaignId = inventoryService.campaignOf(req.params.characterId);
    res.json(campaignId === null
      ? inventoryService.prepareBodysculpt(req.params.characterId, order)() // nothing keeps time outside a campaign
      : await combatService.bodysculpt(campaignId, req.params.characterId, order));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/cyberware/:inventoryId/uninstall — uninstalls dependent options too (#288)
router.post('/:characterId/cyberware/:inventoryId/uninstall', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateCyberwareUninstall(req.body)) {
      throw new ValidationError(formatInventoryValidationErrors(validateCyberwareUninstall.errors));
    }
    const svc = (req as ServiceRequest).services;
    await svc.combatService.assertNoSurgeryInRun(req.params.characterId);
    const result = await withItsAction(svc, req.params.characterId, req.params.inventoryId, 'uninstall', () =>
      svc.inventoryService.uninstallCyberware(req.params.characterId, req.params.inventoryId));
    await mirrorSheet(svc, svc.inventoryService.campaignOf(req.params.characterId));
    res.json(result);
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/cyberware/:inventoryId/destroy — mark destroyed (#293)
router.post('/:characterId/cyberware/:inventoryId/destroy', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateCyberwareDestroy(req.body)) {
      throw new ValidationError(formatInventoryValidationErrors(validateCyberwareDestroy.errors));
    }
    const svc = (req as ServiceRequest).services;
    const result = svc.inventoryService.markCyberwareDestroyed(req.params.characterId, req.params.inventoryId);
    await mirrorSheet(svc, svc.inventoryService.campaignOf(req.params.characterId));
    res.json(result);
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/cyberware/:inventoryId/shorted — out of order for a minute after an EMP, or working again (#555)
router.post('/:characterId/cyberware/:inventoryId/shorted', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateShorted(req.body)) throw new ValidationError(formatInventoryValidationErrors(validateShorted.errors));
    const { on } = req.body as { on: boolean };
    res.json(await (req as ServiceRequest).services.combatService.setShorted(req.params.characterId, req.params.inventoryId, on));
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/cyberware/:inventoryId/medical-grade — 50eb medical-grade replacement (#293, Core p.893)
router.post('/:characterId/cyberware/:inventoryId/medical-grade', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.inventoryId)) throw new ValidationError('Invalid inventory item ID format');
    if (!validateCyberwareMedicalGrade(req.body)) {
      throw new ValidationError(formatInventoryValidationErrors(validateCyberwareMedicalGrade.errors));
    }
    const svc = (req as ServiceRequest).services;
    await svc.combatService.assertNoSurgeryInRun(req.params.characterId);
    const result = svc.inventoryService.replaceWithMedicalGrade(req.params.characterId, req.params.inventoryId);
    await mirrorSheet(svc, svc.inventoryService.campaignOf(req.params.characterId));
    res.json(result);
  } catch (error) { next(error); }
});

// GET /api/inventory/:characterId/transactions
router.get('/:characterId/transactions', (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    const svc = (req as ServiceRequest).services;
    const transactions = svc.inventoryService.getTransactions(req.params.characterId);
    res.json({ transactions });
  } catch (error) { next(error); }
});

// ── Wishlist ──────────────────────────────────────────────────────────────────

// GET /api/inventory/:characterId/wishlist
router.get('/:characterId/wishlist', (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    const svc = (req as ServiceRequest).services;
    const wishlist = svc.inventoryService.getWishlist(req.params.characterId);
    res.json({ wishlist });
  } catch (error) { next(error); }
});

// POST /api/inventory/:characterId/wishlist
router.post('/:characterId/wishlist', (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!validateWishlist(req.body)) {
      throw new ValidationError(formatInventoryValidationErrors(validateWishlist.errors));
    }
    const { itemKey } = req.body as { itemKey: string };
    const svc = (req as ServiceRequest).services;
    const item = svc.inventoryService.addWishlistItem(req.params.characterId, itemKey);
    res.status(201).json(item);
  } catch (error) { next(error); }
});

// DELETE /api/inventory/:characterId/wishlist/:id
router.delete('/:characterId/wishlist/:id', (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.characterId)) throw new ValidationError('Invalid character ID format');
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid wishlist item ID format');
    const svc = (req as ServiceRequest).services;
    svc.inventoryService.removeWishlistItem(req.params.characterId, req.params.id);
    res.status(204).send();
  } catch (error) { next(error); }
});

export default router;
