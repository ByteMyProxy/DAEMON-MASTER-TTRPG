import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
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

    const { summary } = req.body as Record<string, unknown>;

    if (summary !== undefined && typeof summary !== 'string') {
      throw new ValidationError('Summary must be a string');
    }

    await svc.sessionManager.endSession(req.params.id, (summary as string) || '');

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

// POST /api/sessions/snapshots/:id/restore - Restore snapshot
router.post('/snapshots/:id/restore', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    // H-1: Validate UUID format
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid snapshot ID format');
    }

    await svc.sessionManager.restoreSnapshot(req.params.id);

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

export default router;
