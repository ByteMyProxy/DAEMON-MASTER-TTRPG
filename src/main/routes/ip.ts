import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';

const router = Router();

// POST /:campaignId/ip/moments -- fence payload -> insertMoment
router.post('/:campaignId/ip/moments', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign ID format');
    const { session_id, playstyle, tier, note } = req.body as Record<string, unknown>;
    if (typeof session_id !== 'string' || !session_id) throw new ValidationError('session_id is required');
    const moment = svc.ipService.insertMoment(req.params.campaignId, {
      session_id,
      playstyle: playstyle as string,
      tier: tier as number,
      note: note as string,
    });
    res.status(201).json(moment);
  } catch (error) { next(error); }
});

// GET /:campaignId/ip/moments -- ?session_id= -> getMoments
router.get('/:campaignId/ip/moments', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign ID format');
    const { session_id } = req.query as Record<string, string | undefined>;
    if (!session_id) throw new ValidationError('session_id query parameter is required');
    const moments = svc.ipService.getMoments(req.params.campaignId, session_id);
    res.json(moments);
  } catch (error) { next(error); }
});

// POST /:campaignId/ip/award -- session-end award -> recordAward
router.post('/:campaignId/ip/award', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign ID format');
    const body = req.body as Record<string, unknown>;
    if (typeof body.session_id !== 'string' || !body.session_id) {
      throw new ValidationError('session_id is required');
    }
    if (typeof body.total_ip !== 'number') throw new ValidationError('total_ip is required');
    if (body.notes != null && typeof body.notes === 'string' && body.notes.length > 2000) {
      throw new ValidationError('notes must be <= 2000 characters');
    }
    await svc.ipService.recordAward(req.params.campaignId, body.session_id, {
      warrior_ip: typeof body.warrior_ip === 'number' ? body.warrior_ip : undefined,
      socializer_ip: typeof body.socializer_ip === 'number' ? body.socializer_ip : undefined,
      explorer_ip: typeof body.explorer_ip === 'number' ? body.explorer_ip : undefined,
      roleplayer_ip: typeof body.roleplayer_ip === 'number' ? body.roleplayer_ip : undefined,
      group_ip: typeof body.group_ip === 'number' ? body.group_ip : undefined,
      total_ip: body.total_ip,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
    });
    res.status(204).end();
  } catch (error) { next(error); }
});

// POST /:campaignId/ip/spend -- skill/role upgrade -> recordSpend
router.post('/:campaignId/ip/spend', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign ID format');
    const body = req.body as Record<string, unknown>;
    if (typeof body.cost !== 'number' || body.cost <= 0) {
      throw new ValidationError('cost must be a positive number');
    }
    await svc.ipService.recordSpend(req.params.campaignId, {
      cost: body.cost,
      skill_name: typeof body.skill_name === 'string' ? body.skill_name : undefined,
      skill_stat: typeof body.skill_stat === 'string' ? body.skill_stat : undefined,
      skill_level_from: typeof body.skill_level_from === 'number' ? body.skill_level_from : undefined,
      skill_level_to: typeof body.skill_level_to === 'number' ? body.skill_level_to : undefined,
      role_ability_rank_to: typeof body.role_ability_rank_to === 'number' ? body.role_ability_rank_to : undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
    });
    res.status(204).end();
  } catch (error) { next(error); }
});

// GET /:campaignId/ip/history -- paginated earn+spend log
router.get('/:campaignId/ip/history', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign ID format');
    const { limit, offset } = req.query as Record<string, string | undefined>;
    const MAX_LIMIT = 200;
    const parsedLimit = limit ? parseInt(limit, 10) : undefined;
    const parsedOffset = offset ? parseInt(offset, 10) : undefined;
    if (parsedLimit !== undefined && (isNaN(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_LIMIT)) {
      throw new ValidationError(`limit must be a positive integer no greater than ${MAX_LIMIT}`);
    }
    if (parsedOffset !== undefined && (isNaN(parsedOffset) || parsedOffset < 0)) {
      throw new ValidationError('offset must be a non-negative integer');
    }
    const history = svc.ipService.getHistory(
      req.params.campaignId,
      parsedLimit,
      parsedOffset,
    );
    const lifetimeEarned = svc.ipService.getLifetimeEarned(req.params.campaignId);
    res.json({ history, lifetimeEarned });
  } catch (error) { next(error); }
});

export default router;
