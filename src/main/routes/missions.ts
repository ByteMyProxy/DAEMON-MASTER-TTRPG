import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import type { MissionType } from '../../shared/types/mission.js';
import { JOB_ERRORS, JOB_PAY_MAX, isDanger } from '../../shared/rules/jobs.js';

const router = Router();

// TODO SEC-7: Add authentication middleware to all routes

// POST /generate/:campaignId - Generate new mission
router.post('/generate/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;

    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const body = req.body as { type?: MissionType; danger?: unknown; context?: string; characterId?: string; sessionLengthHours?: number };

    // Validate type
    if (!body.type || !['datasteal', 'extraction', 'sabotage'].includes(body.type)) {
      throw new ValidationError('type must be one of: datasteal, extraction, sabotage');
    }

    // #622: the danger sets the pay
    if (!isDanger(body.danger)) throw new ValidationError(JOB_ERRORS.DANGER);

    // Validate context (optional)
    if (body.context !== undefined) {
      if (typeof body.context !== 'string') {
        throw new ValidationError('context must be a string');
      }
      if (body.context.length > 1000) {
        throw new ValidationError('context must be 1000 characters or less');
      }
    }

    // Validate characterId (optional) — used to seed wishlist context into AI GM
    if (body.characterId !== undefined && !isValidUUID(body.characterId)) {
      throw new ValidationError('characterId must be a valid UUID');
    }

    // Validate sessionLengthHours (optional)
    if (body.sessionLengthHours !== undefined) {
      if (typeof body.sessionLengthHours !== 'number' || !Number.isInteger(body.sessionLengthHours)) {
        throw new ValidationError('sessionLengthHours must be an integer');
      }
      if (body.sessionLengthHours < 1 || body.sessionLengthHours > 12) {
        throw new ValidationError('sessionLengthHours must be between 1 and 12');
      }
    }

    let effectiveContext = body.context ?? '';

    // Wishlist seeding: append character's wishlist items to mission context
    // This signals the AI GM to include relevant gear as mission rewards or objectives
    if (body.characterId) {
      try {
        const wishlist = svc.inventoryService.getWishlist(body.characterId);
        if (wishlist.length > 0) {
          const itemNames = wishlist.map((w) => w.item_name).join(', ');
          const wishlistSignal = `Character wishlist (desired items): ${itemNames}`;
          effectiveContext = effectiveContext
            ? `${effectiveContext}\n${wishlistSignal}`
            : wishlistSignal;
        }
      } catch {
        // Non-fatal: wishlist lookup failure should not block mission generation
      }
    }

    const activeSession = await svc.sessionManager.getActiveSession(req.params.campaignId);
    const mission = await svc.missionService.generateMission(
      req.params.campaignId,
      body.type,
      body.danger,
      effectiveContext || undefined,
      activeSession?.id,
      body.sessionLengthHours ?? 4
    );

    res.json(mission);
  } catch (error) {
    next(error);
  }
});

// GET /available/:campaignId - List available gigs
router.get('/available/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;

    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const missions = await svc.missionService.getAvailableGigs(req.params.campaignId);

    res.json(missions);
  } catch (error) {
    next(error);
  }
});

// GET /active/:campaignId - The jobs under way with danger and pay (#622), nothing hidden
router.get('/active/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign_id format');
    res.json(await (req as ServiceRequest).services.missionService.getActiveJobs(req.params.campaignId));
  } catch (error) {
    next(error);
  }
});

// POST /accept/:campaignId/:missionId - Accept mission
router.post(
  '/accept/:campaignId/:missionId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;

      if (!isValidUUID(req.params.campaignId)) {
        throw new ValidationError('Invalid campaign_id format');
      }

      if (!isValidUUID(req.params.missionId)) {
        throw new ValidationError('Invalid mission_id format');
      }

      const mission = await svc.missionService.acceptMission(
        req.params.campaignId,
        req.params.missionId
      );

      res.json(mission);
    } catch (error) {
      next(error);
    }
  }
);

// POST /reveal/:campaignId/:missionId - Reveal NPC info
router.post(
  '/reveal/:campaignId/:missionId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;

      if (!isValidUUID(req.params.campaignId)) {
        throw new ValidationError('Invalid campaign_id format');
      }

      if (!isValidUUID(req.params.missionId)) {
        throw new ValidationError('Invalid mission_id format');
      }

      const body = req.body as { npcName?: string; interactionContext?: string };

      // Validate npcName
      if (!body.npcName || typeof body.npcName !== 'string') {
        throw new ValidationError('npcName must be a string');
      }
      if (body.npcName.length > 100) {
        throw new ValidationError('npcName must be 100 characters or less');
      }

      // Validate interactionContext
      if (!body.interactionContext || typeof body.interactionContext !== 'string') {
        throw new ValidationError('interactionContext must be a string');
      }
      if (body.interactionContext.length > 1000) {
        throw new ValidationError('interactionContext must be 1000 characters or less');
      }

      const result = await svc.missionService.revealInfo(
        req.params.campaignId,
        req.params.missionId,
        body.npcName,
        body.interactionContext
      );

      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

// GET /status/:campaignId/:missionId - Get visible mission info
router.get(
  '/status/:campaignId/:missionId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;

      if (!isValidUUID(req.params.campaignId)) {
        throw new ValidationError('Invalid campaign_id format');
      }

      if (!isValidUUID(req.params.missionId)) {
        throw new ValidationError('Invalid mission_id format');
      }

      const info = await svc.missionService.getVisibleMissionInfo(
        req.params.campaignId,
        req.params.missionId
      );

      res.json(info);
    } catch (error) {
      next(error);
    }
  }
);

// POST /progress/:campaignId/:missionId - Update mission progress
router.post(
  '/progress/:campaignId/:missionId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;

      if (!isValidUUID(req.params.campaignId)) {
        throw new ValidationError('Invalid campaign_id format');
      }

      if (!isValidUUID(req.params.missionId)) {
        throw new ValidationError('Invalid mission_id format');
      }

      const body = req.body as { objectiveId?: string; status?: 'completed' | 'failed' };

      // Validate objectiveId
      if (!body.objectiveId || typeof body.objectiveId !== 'string') {
        throw new ValidationError('objectiveId must be a string');
      }
      if (!isValidUUID(body.objectiveId)) {
        throw new ValidationError('Invalid objectiveId format');
      }

      // Validate status
      if (!body.status || !['completed', 'failed'].includes(body.status)) {
        throw new ValidationError('status must be either "completed" or "failed"');
      }

      const mission = await svc.missionService.updateMissionProgress(
        req.params.campaignId,
        req.params.missionId,
        body.objectiveId,
        body.status
      );

      res.json(mission);
    } catch (error) {
      next(error);
    }
  }
);

// POST /complete/:campaignId/:missionId - Complete mission; pays the character (#622): `pay` only when the outcome or the job sets none
router.post(
  '/complete/:campaignId/:missionId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;

      if (!isValidUUID(req.params.campaignId)) {
        throw new ValidationError('Invalid campaign_id format');
      }

      if (!isValidUUID(req.params.missionId)) {
        throw new ValidationError('Invalid mission_id format');
      }

      const body = req.body as { outcome?: 'success' | 'failure' | 'partial'; pay?: unknown };

      // Validate outcome
      if (!body.outcome || !['success', 'failure', 'partial'].includes(body.outcome)) {
        throw new ValidationError('outcome must be one of: success, failure, partial');
      }
      const { pay } = body;
      if (pay !== undefined && !(typeof pay === 'number' && Number.isInteger(pay) && pay >= 0 && pay <= JOB_PAY_MAX)) throw new ValidationError(JOB_ERRORS.PAY);

      const result = await svc.missionService.completeMission(
        req.params.campaignId,
        req.params.missionId,
        body.outcome,
        pay as number | undefined
      );

      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

export default router;
