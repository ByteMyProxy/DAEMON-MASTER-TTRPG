import { ensurePatronHold } from '../services/character/patronHold.js';
import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import { authorizeCampaignAccess } from '../middleware/auth.js';
import { exportRateLimiter } from '../middleware/rateLimiter.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import type { UpdateCampaignInput } from '../../shared/types/campaign.js';
import { TABLE_ERRORS, isCampaignTone } from '../../shared/rules/tableRules.js';
import { effectiveBody } from '../../shared/rules/derived.js';
import type { CyberpunkCharacter } from '../../shared/types/character.js';

const router = Router();

// POST /api/campaigns - Create campaign
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { name, tone, character_name, lines, veils } = req.body as Record<string, unknown>;

    // TIER 1 Fix #4: Type + length validation before enum check
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new ValidationError('Invalid campaign name');
    }
    if (typeof tone !== 'string' || tone.length > 20) {
      throw new ValidationError('Invalid tone');
    }

    if (!isCampaignTone(tone)) {
      throw new ValidationError('Invalid tone value');
    }

    if (character_name !== undefined && (typeof character_name !== 'string' || character_name.length > 100)) {
      throw new ValidationError('Invalid character name');
    }

    const campaign = await svc.campaignManager.create({
      name,
      tone,
      character_name: character_name as string | undefined,
      lines: lines as string[] | undefined, // #643: checked by the manager
      veils: veils as string[] | undefined,
    });

    res.status(201).json(campaign);
  } catch (error) {
    next(error);
  }
});

// GET /api/campaigns - List campaigns
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaigns = await svc.campaignManager.list();
    res.json(campaigns);
  } catch (error) {
    next(error);
  }
});

// GET /api/campaigns/active/current - Get active campaign (MUST be before /:id)
router.get('/active/current', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaign = await svc.campaignManager.getActive();

    if (!campaign) {
      return res.status(404).json({ error: 'No active campaign' });
    }

    res.json(campaign);
  } catch (error) {
    next(error);
  }
});

// GET /api/campaigns/:id - Get campaign
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    // H-1: Validate UUID format before passing to service
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid campaign ID format');
    }

    const campaign = await svc.campaignManager.get(req.params.id);

    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    res.json(campaign);
  } catch (error) {
    next(error);
  }
});

// PATCH /api/campaigns/:id - Change the lines and veils (#643); the manager checks the lists
router.patch('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid campaign ID format');
    }
    const body: unknown = req.body;
    const keys = typeof body === 'object' && body !== null && !Array.isArray(body) ? Object.keys(body) : [];
    if (keys.length === 0 || keys.some((k) => k !== 'lines' && k !== 'veils')) {
      throw new ValidationError(TABLE_ERRORS.UPDATE);
    }
    res.json(await svc.campaignManager.update(req.params.id, body as UpdateCampaignInput));
  } catch (error) {
    next(error);
  }
});

// DELETE /api/campaigns/:id - Delete campaign
router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    // H-1: Validate UUID format before passing to service
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid campaign ID format');
    }

    await svc.campaignManager.delete(req.params.id);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

// POST /api/campaigns/:id/activate - Set active campaign
router.post('/:id/activate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    // H-1: Validate UUID format before passing to service
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid campaign ID format');
    }

    await svc.campaignManager.setActive(req.params.id);
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

// POST /api/campaigns/:campaignId/export-character
// Exports campaign character to library as new entry (preserves original template)
router.post(
  '/:campaignId/export-character',
  exportRateLimiter,
  authorizeCampaignAccess,
  async (req: Request, res: Response, next: NextFunction) => {
    const startTime = Date.now();
    try {
      const { campaignId } = req.params;
      const svc = (req as ServiceRequest).services;

      // SECURITY: Validate UUID before file operations
      if (!isValidUUID(campaignId)) {
        console.warn(`Export failed: Invalid campaign UUID format (${campaignId})`);
        return res.status(400).json({ error: 'Invalid campaign ID format' });
      }

      // Verify campaign exists
      const campaign = await svc.campaignManager.get(campaignId);
      if (!campaign) {
        console.warn(`Export failed: Campaign ${campaignId} not found`);
        return res.status(404).json({ error: 'Campaign not found' });
      }

      // Read character from world-state.json
      const character = await svc.campaignManager.exportCharacter(campaignId);
      if (!character) {
        console.warn(`Export failed: No character in campaign ${campaignId}`);
        return res.status(404).json({ error: 'No character in campaign' });
      }

      // The library copy starts fresh: the running Death Save penalty belongs to the campaign's
      // current dying state and is not exported. A legacy `death_save` above BODY (from the old
      // per-failure increment) is clamped to BODY as raised by the working implants (#487).
      const exported: CyberpunkCharacter & { death_save_penalty?: unknown; timed_penalties?: unknown } = { ...character };
      delete exported.death_save_penalty;
      delete exported.dead; // #531: the copy lives
      delete exported.unconscious;
      delete exported.timed_penalties; // #570: an hour of the campaign's own time
      delete exported.exposed; // #538
      delete exported.drugged; // #539
      delete exported.street_drugs; // #611
      delete exported.stasis; // #540
      if (Array.isArray(exported.critical_injuries)) exported.critical_injuries = exported.critical_injuries.filter((i) => !i?.until); // #584: a minute of it
      if (typeof exported.death_save === 'number') {
        const body = exported.stats?.BODY;
        const rowId = svc.campaignManager.getCampaignCharacterId(campaignId);
        // #555: nothing is shorted out in the copy, so an outage does not lower its Death Save either
        const effects = rowId ? svc.inventoryService.bodyEffectsUnshorted(rowId).working : [];
        const out = rowId !== null && svc.inventoryService.getShorted(rowId).length > 0;
        if (typeof body === 'number') exported.death_save = out ? effectiveBody(body, effects) : Math.min(exported.death_save, effectiveBody(body, effects));
        exported.death_save = Math.min(exported.death_save, 20);
      }

      // Size validation before export
      const characterJson = JSON.stringify(exported);
      const charSize = Buffer.byteLength(characterJson, 'utf-8');

      if (charSize > 65535) {
        console.warn(`Export failed: Character too large (${charSize} bytes, campaign: ${campaignId})`);
        return res.status(413).json({
          error: 'Character too large to export (max 65KB)'
        });
      }

      // Idempotency: check for recent duplicate export (same name within 60s)
      const recentDup = svc.characterManager.findRecentExport(exported.name, 60);
      if (recentDup) {
        return res.status(200).json(recentDup);
      }

      // Clone campaign inventory to new library character so exported copy reflects campaign state. The clone replaces
      // the whole inventory, so creation seeding is skipped then; a legacy campaign with no character row still seeds.
      // The clone runs inside create's transaction: if it throws, no inventory-less library character is left behind.
      const campaignCharId = svc.campaignManager.getCampaignCharacterId(campaignId);
      const libraryCharacter = await svc.characterManager.create(
        { data: exported, origin: 'exported' },
        {
          skipInventorySeed: campaignCharId !== null,
          // #473: a legacy campaign's exported money is a real balance (no creation budget applies).
          seedMoney: 'payload',
          afterInsert: campaignCharId
            ? (newId) => { svc.inventoryService.cloneInventory(campaignCharId, newId); ensurePatronHold(svc.db.getDatabase(), newId, campaignCharId); }
            : undefined,
        },
      );

      const duration = Date.now() - startTime;

      // Audit logging — strip control characters to prevent log injection (CWE-117)
      const sanitizeLog = (s: string) => String(s).replace(/[\r\n\t\x00-\x1f]/g, ' ').slice(0, 200);
      console.info({ // nosemgrep: console-log-express -- user fields sanitized via sanitizeLog() above
        action: 'character_exported',
        campaignId,
        campaignName: sanitizeLog(campaign.name),
        newCharacterId: libraryCharacter.id,
        characterName: sanitizeLog(exported.name),
        timestamp: new Date().toISOString(),
        duration,
      });

      res.status(201).json(libraryCharacter);
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/campaigns/:campaignId/unassign-character
router.post('/:campaignId/unassign-character', authorizeCampaignAccess, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaignId } = req.params;
    const svc = (req as ServiceRequest).services;

    // Validate UUID format (use shared isValidUUID for consistency)
    if (!isValidUUID(campaignId)) {
      return res.status(400).json({ error: 'Invalid campaign ID format' });
    }

    await svc.campaignManager.unassignCharacter(campaignId);
    await svc.netrunningService.withTurn(campaignId, () => undefined); // the run went with the character: its Defenses have another place in the queue

    console.info({ // nosemgrep: console-log-express -- campaignId is a UUID validated upstream
      action: 'character_unassigned',
      campaignId,
      timestamp: new Date().toISOString(),
    });

    res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
});

export default router;
