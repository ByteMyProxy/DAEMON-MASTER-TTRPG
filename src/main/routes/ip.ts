import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import { CHARACTER_STATS } from '../../shared/data/catalogGuards.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import { requireOwnSession } from '../utils/ownSession.js';
import { isRole } from '../../shared/rules/roleRanks.js';
import type { CyberpunkRole } from '../../shared/types/character.js';
import { readIpAward } from '../../shared/rules/ipAward.js';

const router = Router();

// POST /:campaignId/ip/moments -- fence payload -> insertMoment
router.post('/:campaignId/ip/moments', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign ID format');
    const { session_id, playstyle, tier, note } = req.body as Record<string, unknown>;
    if (typeof session_id !== 'string' || !session_id) throw new ValidationError('session_id is required');
    await requireOwnSession(req, req.params.campaignId, session_id);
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
    if (typeof session_id !== 'string' || !isValidUUID(session_id)) throw new ValidationError('Invalid session ID format');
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
    const award = readIpAward(body);
    if (typeof award === 'string') throw new ValidationError(award);
    if (typeof body.notes === 'string' && body.notes.length > 2000) throw new ValidationError('notes must be <= 2000 characters');
    if (!isValidUUID(body.session_id as string)) throw new ValidationError('Invalid session ID format');
    await svc.ipService.recordAward(req.params.campaignId, body.session_id as string, award, typeof body.notes === 'string' ? body.notes : undefined);
    res.status(204).end();
  } catch (error) { next(error); }
});

// POST /:campaignId/ip/spend -- skill/role upgrade -> recordSpend
router.post('/:campaignId/ip/spend', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign ID format');
    const body = req.body as Record<string, unknown>;
    if (!Number.isInteger(body.cost) || (body.cost as number) <= 0) {
      throw new ValidationError('cost must be a positive integer');
    }
    if (body.skill_name !== undefined
      && (typeof body.skill_name !== 'string' || body.skill_name.length < 1 || body.skill_name.length > 200)) {
      throw new ValidationError('skill_name must be a string of 1-200 characters');
    }
    // The server stores the catalog stat; skill_stat is only allowlisted ('' = absent).
    const skillStat = body.skill_stat === '' ? undefined : body.skill_stat;
    if (skillStat !== undefined && !(CHARACTER_STATS as readonly unknown[]).includes(skillStat)) {
      throw new ValidationError('skill_stat must be a character stat');
    }
    for (const key of ['skill_level_from', 'skill_level_to', 'role_ability_rank_to'] as const) {
      if (body[key] !== undefined && !Number.isInteger(body[key])) {
        throw new ValidationError(`${key} must be an integer`);
      }
    }
    for (const key of ['role', 'new_role'] as const) {
      if (body[key] !== undefined && !isRole(body[key])) throw new ValidationError(`${key} must be one of the ten Roles`);
    }
    if (body.role !== undefined && body.role_ability_rank_to === undefined) throw new ValidationError('role requires role_ability_rank_to');
    if (body.notes != null && (typeof body.notes !== 'string' || body.notes.length > 2000)) {
      throw new ValidationError('notes must be <= 2000 characters');
    }
    await svc.ipService.recordSpend(req.params.campaignId, {
      cost: body.cost as number,
      skill_name: body.skill_name as string | undefined,
      skill_stat: skillStat as string | undefined,
      skill_level_from: body.skill_level_from as number | undefined,
      skill_level_to: body.skill_level_to as number | undefined,
      role_ability_rank_to: body.role_ability_rank_to as number | undefined,
      role: body.role as CyberpunkRole | undefined,
      new_role: body.new_role as CyberpunkRole | undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
    });
    res.status(204).end();
  } catch (error) { next(error); }
});

// POST /:campaignId/ip/name-skill -- a stored bare specialty skill gets its name (#496)
router.post('/:campaignId/ip/name-skill', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign ID format');
    const { skill_name, specialisation } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof skill_name !== 'string' || skill_name.length < 1 || skill_name.length > 200) {
      throw new ValidationError('skill_name must be a string of 1-200 characters');
    }
    if (typeof specialisation !== 'string' || specialisation.length < 1 || specialisation.length > 200) {
      throw new ValidationError('specialisation must be a string of 1-200 characters');
    }
    await svc.ipService.nameSkill(req.params.campaignId, skill_name, specialisation);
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
    res.json({ history, lifetimeEarned, awardedSessions: svc.ipService.getAwardedSessions(req.params.campaignId) });
  } catch (error) { next(error); }
});

export default router;
