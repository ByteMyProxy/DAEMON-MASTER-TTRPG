import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { NetrunningService } from '../services/netrunning/NetrunningService.js';
import { ValidationError } from '../../shared/errors.js';

export function createNetrunningRouter(service: NetrunningService): Router {
  const router = Router();

  // Validation helpers
  function validateCampaignId(id: string): void {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      throw new ValidationError('Invalid campaign ID format');
    }
  }

  function validateDirection(direction: string): asserts direction is 'up' | 'down' {
    if (direction !== 'up' && direction !== 'down') {
      throw new ValidationError('Direction must be "up" or "down"');
    }
  }

  function validateAction(action: string): asserts action is 'attack' | 'defend' | 'bypass' {
    if (action !== 'attack' && action !== 'defend' && action !== 'bypass') {
      throw new ValidationError('Action must be "attack", "defend", or "bypass"');
    }
  }

  function validateDifficulty(difficulty: unknown): asserts difficulty is number {
    if (typeof difficulty !== 'number' || difficulty < 1 || difficulty > 10 || !Number.isInteger(difficulty)) {
      throw new ValidationError('Difficulty must be an integer between 1 and 10');
    }
  }

  function validateString(value: unknown, name: string, maxLength: number): asserts value is string {
    if (typeof value !== 'string' || value.length > maxLength) {
      throw new ValidationError(`${name} must be a string with max ${maxLength} characters`);
    }
  }

  // POST /generate/:campaignId - Generate architecture
  router.post('/generate/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { difficulty, name, context } = req.body;
      validateDifficulty(difficulty);

      if (name !== undefined) {
        validateString(name, 'Name', 100);
      }

      if (context !== undefined) {
        validateString(context, 'Context', 1000);
      }

      // deepcode ignore PT: campaignId is UUID-validated (line 45), name/context string-validated; validatePath() enforces directory containment in service
      const floors = await service.generateArchitecture(campaignId, difficulty, name, context);
      res.json({ floors });
    } catch (error) {
      next(error);
    }
  });

  // POST /dive/:campaignId - Initiate dive
  router.post('/dive/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { architectureName } = req.body;

      if (architectureName !== undefined) {
        validateString(architectureName, 'Architecture name', 100);
      }

      // deepcode ignore PT: campaignId is UUID-validated (line 70), architectureName is string-validated (line 75) and regex-validated in service; validatePath() enforces directory containment
      const state = await service.initiateDive(campaignId, architectureName);
      res.json({ state });
    } catch (error) {
      next(error);
    }
  });

  // POST /move/:campaignId - Move floor
  router.post('/move/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { direction } = req.body;
      validateDirection(direction);

      // deepcode ignore PT: campaignId is UUID-validated (line 90), direction is enum-validated; validatePath() enforces directory containment in service
      const state = await service.moveFloor(campaignId, direction);
      res.json({ state });
    } catch (error) {
      next(error);
    }
  });

  // POST /ice-action/:campaignId - ICE encounter
  router.post('/ice-action/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { action, programName } = req.body;
      validateAction(action);

      if (programName !== undefined) {
        validateString(programName, 'Program name', 100);
      }

      // deepcode ignore PT: campaignId is UUID-validated (line 107), action enum-validated, programName string-validated; validatePath() enforces directory containment
      const result = await service.resolveICEEncounter(campaignId, action, programName);
      res.json({ result });
    } catch (error) {
      next(error);
    }
  });

  // POST /program/:campaignId - Toggle program
  router.post('/program/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { programName } = req.body;
      validateString(programName, 'Program name', 100);

      // deepcode ignore PT: campaignId is UUID-validated (line 129), programName string-validated; validatePath() enforces directory containment in service
      const program = await service.activateProgram(campaignId, programName);
      res.json({ program });
    } catch (error) {
      next(error);
    }
  });

  // POST /end-dive/:campaignId - End dive
  router.post('/end-dive/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      // deepcode ignore PT: campaignId is UUID-validated (line 145); validatePath() enforces directory containment in service
      const state = await service.endDive(campaignId);
      res.json({ state });
    } catch (error) {
      next(error);
    }
  });

  // GET /status/:campaignId - Current netrun state
  router.get('/status/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      // deepcode ignore PT: campaignId is UUID-validated (line 159); validatePath() enforces directory containment in service
      const state = await service.getNetrunStatus(campaignId);
      res.json({ state });
    } catch (error) {
      next(error);
    }
  });

  // GET /architectures/:campaignId - List saved architectures
  router.get('/architectures/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      // deepcode ignore PT: campaignId is UUID-validated (line 173); validatePath() enforces directory containment in service
      const architectures = await service.listArchitectures(campaignId);
      res.json({ architectures });
    } catch (error) {
      next(error);
    }
  });

  // TODO SEC-7: Add authentication middleware to protect all netrunning routes

  return router;
}
