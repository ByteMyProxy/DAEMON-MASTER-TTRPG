import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError, NotFoundError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import { rollPool, checkAgainstDV } from '../../shared/dice/index.js';

const router = Router();

// Validation constants
const MAX_REASON_LENGTH = 500;
const MAX_FACTION_LENGTH = 100;
const FACTION_NAME_REGEX = /^[a-zA-Z0-9 \-']+$/;
const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Validation helpers
function validateCampaignId(id: unknown): string {
  if (!id || typeof id !== 'string') throw new ValidationError('campaign_id required');
  if (!isValidUUID(id)) throw new ValidationError('Invalid campaign_id format');
  return id;
}

function validateStat(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 10) {
    throw new ValidationError(`${name} must be a number between 1 and 10`);
  }
  return value;
}

function validatePositiveNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new ValidationError(`${name} must be a positive number`);
  }
  return value;
}

function validateNonNegativeNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ValidationError(`${name} must be a non-negative number`);
  }
  return value;
}

function validateString(value: unknown, name: string, maxLength: number = MAX_REASON_LENGTH): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new ValidationError(`${name} must be a string of 1-${maxLength} characters`);
  }
  return value;
}

function validateFactionName(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_FACTION_LENGTH) {
    throw new ValidationError('Faction name must be 1-100 characters');
  }
  if (PROTOTYPE_POLLUTION_KEYS.has(value)) throw new ValidationError('Invalid faction name');
  if (!FACTION_NAME_REGEX.test(value)) throw new ValidationError('Faction name contains invalid characters');
  return value;
}

function validateLocation(value: unknown): 'head' | 'body' {
  if (value !== undefined && value !== 'head' && value !== 'body') {
    throw new ValidationError('location must be "head" or "body"');
  }
  return (value as 'head' | 'body') || 'body';
}

// 1. POST /roll - Dice roll
router.post('/roll', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { stat, skill, modifier, dv } = req.body as Record<string, unknown>;

    const validStat = validateStat(stat, 'stat');
    const validSkill = validateStat(skill, 'skill');
    const validDv = validatePositiveNumber(dv, 'dv');

    let validModifier = 0;
    if (modifier !== undefined) {
      if (typeof modifier !== 'number' || !Number.isFinite(modifier)) {
        throw new ValidationError('modifier must be a number');
      }
      if (modifier < -20 || modifier > 20) {
        throw new ValidationError('modifier must be between -20 and 20');
      }
      validModifier = modifier;
    }

    const poolResult = rollPool(validStat, validSkill, validModifier);
    const success = checkAgainstDV(poolResult.total, validDv);

    res.json({ ...poolResult, success });
  } catch (error) {
    next(error);
  }
});

// 2. POST /attack - Resolve attack
router.post('/attack', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, attacker_stat, attacker_skill, weapon_damage, dv, location } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validStat = validateStat(attacker_stat, 'attacker_stat');
    const validSkill = validateStat(attacker_skill, 'attacker_skill');
    const validDv = validatePositiveNumber(dv, 'dv');
    const validLocation = validateLocation(location);

    if (typeof weapon_damage !== 'string' || !/^\d+d\d+$/.test(weapon_damage)) {
      throw new ValidationError('weapon_damage must be in format XdY (e.g., "3d6")');
    }
    const dmgParts = weapon_damage.match(/^(\d+)d(\d+)$/);
    if (dmgParts && (parseInt(dmgParts[1], 10) > 20 || parseInt(dmgParts[2], 10) > 12)) {
      throw new ValidationError('Dice count must be 1-20 and sides must be 2-12');
    }

    const result = await svc.combatService.resolveAttack(
      validCampaignId, validStat, validSkill, weapon_damage, validDv, validLocation
    );

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 3. POST /damage - Apply direct damage
router.post('/damage', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, amount, location } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validAmount = validateNonNegativeNumber(amount, 'amount');
    const validLocation = validateLocation(location);

    const result = await svc.combatService.applyDamage(validCampaignId, validAmount, validLocation);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 4. POST /heal - Heal
router.post('/heal', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, amount } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validAmount = validatePositiveNumber(amount, 'amount');

    const result = await svc.combatService.heal(validCampaignId, validAmount);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 5. POST /treat-injury - Treat injury
router.post('/treat-injury', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, injury_name, medtech_skill } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validInjuryName = validateString(injury_name, 'injury_name', MAX_REASON_LENGTH);
    const validMedtechSkill = validateStat(medtech_skill, 'medtech_skill');

    const result = await svc.combatService.treatInjury(validCampaignId, validInjuryName, validMedtechSkill);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 6. POST /repair-armor - Repair armor
router.post('/repair-armor', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, location, amount } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validLocation = validateLocation(location);

    let validAmount = 1;
    if (amount !== undefined) {
      validAmount = validatePositiveNumber(amount, 'amount');
    }

    const result = await svc.combatService.repairArmor(validCampaignId, validLocation, validAmount);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 7. POST /death-save - Death save
router.post('/death-save', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);

    const result = await svc.combatService.deathSave(validCampaignId);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 8. GET /combat-status/:campaignId - Combat status
router.get('/combat-status/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;

    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const result = await svc.combatService.getStatus(req.params.campaignId);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 8b. GET /characters - All character summaries across campaigns
// IMPORTANT: This parameterless route MUST be registered BEFORE /character/:campaignId
// to prevent Express from matching "characters" as a :campaignId parameter.
const MAX_CHARACTER_LIST = 50;
router.get('/characters', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaigns = await svc.campaignManager.list();
    const characters = [];
    let iterations = 0;
    for (const c of campaigns) {
      if (++iterations > MAX_CHARACTER_LIST) break;
      try {
        const summary = await svc.combatService.getCharacterSummary(c.id);
        if (summary) {
          characters.push({
            campaign_id: c.id,
            campaign_name: c.name,
            campaign_tone: c.tone,
            ...summary,
          });
        }
      } catch (err) {
        if (err instanceof NotFoundError) continue;
        console.error(`[characters] Failed to read campaign ${c.id}: ${err instanceof Error ? err.message : 'Unknown error'}`);
      }
    }
    res.set('Cache-Control', 'no-store');
    res.json(characters);
  } catch (error) { next(error); }
});

// 8c. GET /character/:campaignId - Full character for one campaign
router.get('/character/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }
    const campaignId = req.params.campaignId;
    const data = await svc.combatService.getCharacterData(campaignId);

    // Lazy migration: pre-fix campaigns have a character but no campaign_character_id.
    // Transparently create the campaign copy on first load so inventory is isolated.
    let campaignCharacterId = data.campaign_character_id;
    if (data.character && !campaignCharacterId && data.library_character_id) {
      try {
        const db = svc.db.getDatabase();
        const now = new Date().toISOString();
        const newId = (await import('uuid')).v4();
        db.prepare(
          `INSERT INTO characters (id, name, role, data, origin, campaign_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`
        ).run(newId, data.character.name, data.character.role, JSON.stringify(data.character), campaignId, now, now);
        svc.inventoryService.cloneInventory(data.library_character_id, newId);
        await svc.campaignManager.assignCampaignCharacterId(campaignId, newId);
        campaignCharacterId = newId;
      } catch (lazyErr: unknown) {
        // UNIQUE constraint: concurrent request beat us — re-read and use existing id.
        // Also fires when a previous attempt created the row but failed before writing
        // campaign_character_id to world-state.json (e.g. cloneInventory threw).
        // Either way: read the existing row and persist its ID to world-state.json now.
        if (lazyErr instanceof Error && lazyErr.message.includes('SQLITE_CONSTRAINT_UNIQUE')) {
          const existing = svc.db.getDatabase()
            .prepare('SELECT id FROM characters WHERE campaign_id = ?')
            .get(campaignId) as { id: string } | undefined;
          if (existing) {
            campaignCharacterId = existing.id;
            // Persist to world-state.json so future loads skip lazy-migrate entirely
            try {
              await svc.campaignManager.assignCampaignCharacterId(campaignId, existing.id);
            } catch (persistErr) {
              console.warn(`[lazy-migrate] Failed to persist campaign_character_id for campaign ${campaignId}:`, persistErr instanceof Error ? persistErr.message : String(persistErr));
            }
          }
        } else {
          console.warn(`[lazy-migrate] Failed for campaign ${campaignId}:`, lazyErr instanceof Error ? lazyErr.message : String(lazyErr));
        }
      }
    }

    res.set('Cache-Control', 'no-store');
    res.json({
      character: data.character,
      reputation: data.reputation,
      corpo_heat: data.corpo_heat,
      library_character_id: data.library_character_id,
      campaign_character_id: campaignCharacterId,
    });
  } catch (error) { next(error); }
});

// 9. POST /reputation - Modify reputation
router.post('/reputation', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, amount, reason } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      throw new ValidationError('amount must be a finite number');
    }
    const validReason = validateString(reason, 'reason', MAX_REASON_LENGTH);

    const result = await svc.reputationService.modifyReputation(validCampaignId, amount, validReason);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 10. POST /faction-rep - Modify faction rep
router.post('/faction-rep', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, faction, amount, reason } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validFaction = validateFactionName(faction);
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      throw new ValidationError('amount must be a finite number');
    }
    const validReason = validateString(reason, 'reason', MAX_REASON_LENGTH);

    const result = await svc.reputationService.modifyFactionRep(validCampaignId, validFaction, amount, validReason);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 11. POST /heat - Add corpo heat
router.post('/heat', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, amount, source } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validAmount = validatePositiveNumber(amount, 'amount');
    const validSource = validateString(source, 'source', MAX_REASON_LENGTH);

    const result = await svc.reputationService.addCorpoHeat(validCampaignId, validAmount, validSource);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 12. POST /heat-decay - Apply heat decay
router.post('/heat-decay', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);

    const result = await svc.reputationService.applyHeatDecay(validCampaignId);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 13. GET /reputation-status/:campaignId - Reputation status
router.get('/reputation-status/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;

    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const result = await svc.reputationService.getReputation(req.params.campaignId);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

export default router;
