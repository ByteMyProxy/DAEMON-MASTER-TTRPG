import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import type { Consequence } from '../../shared/types/consequence.js';

const router = Router();

// TODO SEC-7: Add authentication middleware to all routes

// POST /schedule/:campaignId - Schedule new consequence
router.post('/schedule/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;

    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const body = req.body as Partial<Omit<Consequence, 'id' | 'status' | 'created_at'>>;

    if (!body.name || typeof body.name !== 'string' || body.name.length === 0 || body.name.length > 200) {
      throw new ValidationError('name must be a string of 1-200 characters');
    }

    if (!body.description || typeof body.description !== 'string' || body.description.length === 0 || body.description.length > 1000) {
      throw new ValidationError('description must be a string of 1-1000 characters');
    }

    if (body.trigger_type !== 'reactive' && body.trigger_type !== 'time_based') {
      throw new ValidationError('trigger_type must be "reactive" or "time_based"');
    }

    if (!Array.isArray(body.effects)) {
      throw new ValidationError('effects must be an array');
    }

    const consequence: Omit<Consequence, 'id' | 'status' | 'created_at'> = {
      name: body.name,
      description: body.description,
      trigger_type: body.trigger_type,
      effects: body.effects,
      reactive_conditions: body.reactive_conditions,
      time_trigger: body.time_trigger,
    };

    const result = await svc.consequenceService.scheduleConsequence(req.params.campaignId, consequence);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// POST /evaluate/:campaignId - Evaluate triggers
router.post('/evaluate/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;

    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const { changedField, oldValue, newValue, currentSession } = req.body as {
      changedField?: string;
      oldValue?: unknown;
      newValue?: unknown;
      currentSession?: number;
    };

    let fired: Consequence[] = [];

    // Evaluate reactive triggers if field changed
    if (changedField) {
      if (typeof changedField !== 'string' || changedField.length > 200) {
        throw new ValidationError('changedField must be a string (max 200 characters)');
      }
      const reactiveFired = await svc.consequenceService.evaluateReactiveTriggers(
        req.params.campaignId,
        changedField,
        oldValue,
        newValue,
      );
      fired.push(...reactiveFired);
    }

    // Evaluate time-based triggers if session provided
    if (currentSession !== undefined) {
      if (typeof currentSession !== 'number' || !Number.isFinite(currentSession) || currentSession < 0) {
        throw new ValidationError('currentSession must be a non-negative number');
      }
      const timeFired = await svc.consequenceService.evaluateTimeTriggers(
        req.params.campaignId,
        currentSession,
      );
      fired.push(...timeFired);
    }

    // If neither provided, use checkAllTriggers
    if (!changedField && currentSession === undefined) {
      fired = await svc.consequenceService.checkAllTriggers(req.params.campaignId);
    }

    res.json({ fired });
  } catch (error) {
    next(error);
  }
});

// GET /active/:campaignId - List active consequences
router.get('/active/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;

    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const result = await svc.consequenceService.getActiveConsequences(req.params.campaignId);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// POST /resolve/:campaignId/:consequenceId - Mark consequence as resolved
router.post('/resolve/:campaignId/:consequenceId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;

    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    if (!isValidUUID(req.params.consequenceId)) {
      throw new ValidationError('Invalid consequence_id format');
    }

    const result = await svc.consequenceService.resolveConsequence(
      req.params.campaignId,
      req.params.consequenceId,
    );

    res.json(result);
  } catch (error) {
    next(error);
  }
});

export default router;
