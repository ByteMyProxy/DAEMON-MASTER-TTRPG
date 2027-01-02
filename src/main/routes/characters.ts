import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import type { CyberpunkCharacter } from '../../shared/types/character.js';
import { authorizeCharacterAccess, authorizeCampaignAccess } from '../middleware/auth.js';
import { assignmentRateLimiter } from '../middleware/rateLimiter.js';
import { validateSheetPatch } from '../../shared/schemas/character-library.js';
import { isOpenRank, ROLE_RANK_ERRORS } from '../../shared/rules/roleRanks.js';
import { asObject, ownValue } from '../../shared/utils/rawObject.js';
import { SHEET_ERRORS, type SheetPatch } from '../../shared/data/sheetNotes.js';
import { mirrorSheet } from '../utils/mirrorSheet.js';

const router = Router();

// POST /api/characters — create
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { data } = req.body as Record<string, unknown>;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new ValidationError('Missing or invalid character data');
    }
    const character = await svc.characterManager.create({ data: data as CyberpunkCharacter, origin: 'template' });
    res.status(201).json(character);
  } catch (error) { next(error); }
});

// GET /api/characters — list all
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const characters = await svc.characterManager.list();
    res.json(characters);
  } catch (error) { next(error); }
});

// GET /api/characters/:id — get single
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid character ID format');
    }
    const character = await svc.characterManager.get(req.params.id);
    if (!character) return res.status(404).json({ error: 'Character not found' });
    res.json(character);
  } catch (error) { next(error); }
});

// PUT /api/characters/:id — update
router.put('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid character ID format');
    }
    const { data } = req.body as Record<string, unknown>;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new ValidationError('Missing or invalid character data');
    }
    const character = await svc.characterManager.update(req.params.id, { data: data as CyberpunkCharacter });
    res.json(character);
  } catch (error) { next(error); }
});

// PATCH /api/characters/:id/sheet — the sheet areas the player keeps and the maximum-HP override (#487)
router.patch('/:id/sheet', authorizeCharacterAccess, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid character ID format');
    if (!validateSheetPatch(req.body)) throw new ValidationError(SHEET_ERRORS.INVALID);
    const { campaignId } = svc.characterManager.updateSheet(req.params.id, req.body as SheetPatch);
    await mirrorSheet(svc, campaignId);
    res.json(await svc.characterManager.get(req.params.id));
  } catch (error) { next(error); }
});

// POST /api/characters/:id/role-rank — a Role Ability rank that is missing or below the start (#501)
router.post('/:id/role-rank', authorizeCharacterAccess, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid character ID format');
    const body = asObject(req.body);
    const rank = ownValue(body, 'rank');
    if (!isOpenRank(rank) || Object.keys(body!).length !== 1) throw new ValidationError(ROLE_RANK_ERRORS.INVALID);
    const { campaignId } = svc.characterManager.setStartRank(req.params.id, rank);
    await mirrorSheet(svc, campaignId);
    res.json(await svc.characterManager.get(req.params.id));
  } catch (error) { next(error); }
});

// DELETE /api/characters/:id — delete
router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid character ID format');
    }
    await svc.characterManager.delete(req.params.id);
    res.status(204).send();
  } catch (error) { next(error); }
});

// POST /api/characters/:id/assign/:campaignId
// Assigns a library character to a campaign (creates snapshot in world-state.json)
router.post(
  '/:id/assign/:campaignId',
  assignmentRateLimiter,
  authorizeCharacterAccess,
  authorizeCampaignAccess,
  async (req: Request, res: Response, next: NextFunction) => {
    const startTime = Date.now();
    try {
      const { id, campaignId } = req.params;
      const svc = (req as ServiceRequest).services;

      // SECURITY: Validate UUIDs before any database operations
      if (!isValidUUID(id) || !isValidUUID(campaignId)) {
        console.warn(`Assignment failed: Invalid UUID format (char: ${id}, campaign: ${campaignId})`);
        return res.status(400).json({ error: 'Invalid ID format' });
      }

      // Fetch character from library
      const character = await svc.characterManager.get(id);
      if (!character) {
        console.warn(`Assignment failed: Character ${id} not found`);
        return res.status(404).json({ error: 'Character not found' });
      }

      // Verify campaign exists before assignment
      const campaign = await svc.campaignManager.get(campaignId);
      if (!campaign) {
        console.warn(`Assignment failed: Campaign ${campaignId} not found`);
        return res.status(404).json({ error: 'Campaign not found' });
      }

      // Conflict: campaign already has a character assigned
      // NOTE: Theoretical TOCTOU race between this check and assignCharacter() below.
      // Acceptable for single-user Electron app. If multi-user support is added,
      // this must move to a transactional check inside CampaignManager.assignCharacter().
      if (campaign.character_name) {
        return res.status(409).json({
          error: 'Campaign already has a character assigned',
          characterName: campaign.character_name,
        });
      }

      // Assign to campaign (snapshot copy, atomic write); preserve library FK for Market tab
      await svc.campaignManager.assignCharacter(campaignId, character.data, id);
      await svc.netrunningService.withTurn(campaignId, () => undefined); // the run went with the character: its Defenses have another place in the queue

      const duration = Date.now() - startTime;

      // Audit logging — strip control characters to prevent log injection (CWE-117)
      const sanitizeLog = (s: string) => String(s).replace(/[\r\n\t\x00-\x1f]/g, ' ').slice(0, 200);
      console.info({ // nosemgrep: console-log-express -- user fields sanitized via sanitizeLog() above
        action: 'character_assigned',
        characterId: id,
        characterName: sanitizeLog(character.name),
        campaignId,
        campaignName: sanitizeLog(campaign.name),
        timestamp: new Date().toISOString(),
        duration,
      });

      res.status(200).json({ success: true });
    } catch (err) {
      const duration = Date.now() - startTime;
      console.error(`Assignment failed after ${duration}ms:`, err); // nosemgrep: unsafe-formatstring -- duration is server-side (Date.now() delta), not user input
      // SECURITY: Generic error message to client (no path disclosure)
      res.status(500).json({ error: 'Assignment failed' });
    }
  }
);

export default router;
