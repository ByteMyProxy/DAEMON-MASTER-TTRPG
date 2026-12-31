import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import { CONSEQUENCE_ERRORS, readPlan } from '../../shared/rules/consequences.js';
import { asObject } from '../../shared/utils/rawObject.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';

const router = Router();

// POST /:campaignId - what the GM's CONSEQUENCE fence says (#849). The answer never says anything about a plan: the player's browser reads it.
router.post('/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign_id format');
    const body = asObject(req.body);
    const plan = body && readPlan(body);
    if (!plan) throw new ValidationError(CONSEQUENCE_ERRORS.PLAN);
    await (req as ServiceRequest).services.consequenceService.plan(req.params.campaignId, plan);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

export default router;
