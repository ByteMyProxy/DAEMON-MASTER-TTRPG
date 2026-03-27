import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';

const router = Router();

// POST /:campaignId/beats — fence payload -> insert beat
router.post('/:campaignId/beats', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign ID format');
    const { session_id, type, description, outcome } = req.body as Record<string, unknown>;
    if (typeof session_id !== 'string' || !session_id) throw new ValidationError('session_id is required');
    if (!isValidUUID(session_id)) throw new ValidationError('Invalid session ID format');
    if (typeof type !== 'string') throw new ValidationError('type must be a string');
    if (typeof description !== 'string') throw new ValidationError('description must be a string');
    const session = await svc.sessionManager.getSession(session_id);
    if (!session || session.campaign_id !== req.params.campaignId) throw new ValidationError('Session not found for this campaign');
    const beat = svc.sessionBeatService.insert(req.params.campaignId, {
      session_id,
      type,
      description,
      outcome: typeof outcome === 'string' ? outcome : undefined,
    });
    res.status(201).json(beat);
  } catch (error) { next(error); }
});

// GET /:campaignId/beats?session_id= — retrieve beats for a session
router.get('/:campaignId/beats', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign ID format');
    const { session_id } = req.query as Record<string, string | undefined>;
    if (!session_id) throw new ValidationError('session_id query parameter is required');
    if (!isValidUUID(session_id)) throw new ValidationError('Invalid session ID format');
    res.json(svc.sessionBeatService.getBeats(req.params.campaignId, session_id));
  } catch (error) { next(error); }
});

export default router;
