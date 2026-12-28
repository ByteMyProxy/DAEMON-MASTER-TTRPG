import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError, NotFoundError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';

const router = Router();

// POST /api/sessions/start - Start session
router.post('/start', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id } = req.body as Record<string, unknown>;

    if (!campaign_id || typeof campaign_id !== 'string') {
      throw new ValidationError('campaign_id required');
    }

    // H-1: Validate UUID format
    if (!isValidUUID(campaign_id)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const session = await svc.sessionManager.startSession(campaign_id);

    res.status(201).json(session);
  } catch (error) {
    next(error);
  }
});

// POST /api/sessions/:id/end - End session
router.post('/:id/end', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    // H-1: Validate UUID format
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid session ID format');
    }

    const { summary, end_reason } = req.body as Record<string, unknown>;

    if (summary !== undefined && typeof summary !== 'string') {
      throw new ValidationError('Summary must be a string');
    }
    if (end_reason !== undefined && end_reason !== 'new_chat' && end_reason !== 'manual') {
      throw new ValidationError('end_reason must be "new_chat" or "manual"');
    }

    await svc.sessionManager.endSession(
      req.params.id,
      (summary as string) || '',
      (end_reason as 'new_chat' | 'manual') ?? 'manual'
    );

    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

// POST /api/sessions/snapshots - Create snapshot
router.post('/snapshots', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, name } = req.body as Record<string, unknown>;

    if (!campaign_id || typeof campaign_id !== 'string') {
      throw new ValidationError('campaign_id required');
    }
    if (!name || typeof name !== 'string') {
      throw new ValidationError('Missing required fields');
    }

    // H-1: Validate UUID format
    if (!isValidUUID(campaign_id)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const snapshot = await svc.sessionManager.saveSnapshot(campaign_id, name);

    res.status(201).json(snapshot);
  } catch (error) {
    next(error);
  }
});

// POST /api/sessions/snapshots/:campaignId/:id/restore - Restore snapshot
router.post('/snapshots/:campaignId/:id/restore', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign ID format');
    }
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid snapshot ID format');
    }

    await svc.sessionManager.restoreSnapshot(req.params.id, req.params.campaignId);
    svc.encounterService.findFears(req.params.campaignId); // #626
    const characterId = svc.campaignManager.getCampaignCharacterId(req.params.campaignId);
    if (characterId !== null) {
      svc.inventoryService.supplyShields(characterId); // #553: one from before the shield came with its option
      if (!svc.encounterService.getActive(req.params.campaignId)) svc.inventoryService.gatherArrows(characterId); // #522
      await svc.combatService.settleShortedNow(req.params.campaignId); // #555: an outage of a fight that is not on now is over
    }

    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

// GET /api/sessions/snapshots/:campaignId - List snapshots
router.get('/snapshots/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    // H-1: Validate UUID format
    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign ID format');
    }

    const snapshots = await svc.sessionManager.listSnapshots(req.params.campaignId);

    res.json(snapshots);
  } catch (error) {
    next(error);
  }
});

// DELETE /api/sessions/snapshots/:campaignId/:id - Delete snapshot
router.delete('/snapshots/:campaignId/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign ID format');
    }
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid snapshot ID format');
    }
    await svc.sessionManager.deleteSnapshot(req.params.id, req.params.campaignId);
    res.status(204).send();
  } catch (error) { next(error); }
});

// GET /api/sessions/active/:campaignId - Get active (non-ended) session
router.get('/active/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign ID format');
    }

    const session = await svc.sessionManager.getActiveSession(req.params.campaignId);

    if (!session) {
      return res.status(404).json({ error: 'No active session' });
    }
    res.json(session);
  } catch (error) {
    next(error);
  }
});

// GET /api/sessions/:campaignId/history - List all sessions for a campaign
router.get('/:campaignId/history', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign ID format');
    }
    const sessions = await svc.sessionManager.listSessions(req.params.campaignId);
    res.json(sessions);
  } catch (error) {
    next(error);
  }
});

// PATCH /api/sessions/:campaignId/:id/rename - Rename a session (player manual rename, locks name)
router.patch('/:campaignId/:id/rename', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign ID format');
    }
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid session ID format');
    }

    const { name } = req.body as Record<string, unknown>;
    const trimmedName = typeof name === 'string' ? name.trim() : '';
    if (!trimmedName || trimmedName.length > 100) {
      throw new ValidationError('name must be a non-empty string ≤100 chars');
    }

    // Ownership check: verify session belongs to the specified campaign
    const session = await svc.sessionManager.getSession(req.params.id);
    if (!session || session.campaign_id !== req.params.campaignId) {
      throw new NotFoundError('Session');
    }

    await svc.sessionManager.renameSession(req.params.id, trimmedName);
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

// POST /api/sessions/:campaignId/:id/reactivate - Reactivate a past session as the active one
router.post('/:campaignId/:id/reactivate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign ID format');
    }
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid session ID format');
    }

    // Ownership check: verify session belongs to the specified campaign
    const session = await svc.sessionManager.getSession(req.params.id);
    if (!session || session.campaign_id !== req.params.campaignId) {
      throw new NotFoundError('Session');
    }

    const reactivated = await svc.sessionManager.reactivateSession(req.params.id);
    res.json(reactivated);
  } catch (error) {
    next(error);
  }
});

// DELETE /api/sessions/:campaignId/:id - Delete an ended session
router.delete('/:campaignId/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign ID format');
    }
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid session ID format');
    }

    // Ownership check: verify session belongs to the specified campaign
    const session = await svc.sessionManager.getSession(req.params.id);
    if (!session || session.campaign_id !== req.params.campaignId) {
      throw new NotFoundError('Session');
    }

    await svc.sessionManager.deleteSession(req.params.id);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

export default router;
