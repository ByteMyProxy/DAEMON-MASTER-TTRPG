import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import type { DetailLevel } from '../../shared/types/rendering.js';

const router = Router();

// TODO: Add authentication/authorization before network-exposed deployment

/**
 * GET /scene/:campaignId/:locationId
 * Render a complete scene at a location with filtered information.
 */
router.get(
  '/scene/:campaignId/:locationId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId, locationId } = req.params;

      if (!isValidUUID(campaignId)) {
        throw new ValidationError('Invalid campaign_id format');
      }

      if (!locationId || typeof locationId !== 'string' || locationId.trim().length === 0 || locationId.length > 200) {
        throw new ValidationError('location_id required (max 200 characters)');
      }

      const renderingService = (req as ServiceRequest).services.renderingService;
      const scene = await renderingService.renderScene(campaignId, locationId);

      res.json(scene);
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /location/:campaignId/:locationId
 * Get filtered information for a single location.
 */
router.get(
  '/location/:campaignId/:locationId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId, locationId } = req.params;

      if (!isValidUUID(campaignId)) {
        throw new ValidationError('Invalid campaign_id format');
      }

      if (!locationId || typeof locationId !== 'string' || locationId.trim().length === 0 || locationId.length > 200) {
        throw new ValidationError('location_id required (max 200 characters)');
      }

      const renderingService = (req as ServiceRequest).services.renderingService;
      const scene = await renderingService.renderScene(campaignId, locationId);

      // Return only location info
      res.json({ location: scene.location });
    } catch (error) {
      next(error);
    }
  }
);

// Per-type input validators for /filter endpoint
function validateLocationData(data: Record<string, unknown>): void {
  if (typeof data.name !== 'string' || data.name.length > 200) {
    throw new ValidationError('data.name must be a string (max 200 characters)');
  }
}

function validateNPCData(data: Record<string, unknown>): void {
  if (typeof data.name !== 'string' || data.name.length > 200) {
    throw new ValidationError('data.name must be a string (max 200 characters)');
  }
}

function validateFactData(data: Record<string, unknown>): void {
  if (typeof data.content !== 'string' || data.content.length > 2000) {
    throw new ValidationError('data.content must be a string (max 2000 characters)');
  }
}

function validateMissionData(data: Record<string, unknown>): void {
  if (typeof data.id !== 'string' || data.id.length > 100) {
    throw new ValidationError('data.id must be a string (max 100 characters)');
  }
  if (typeof data.name !== 'string' || data.name.length > 200) {
    throw new ValidationError('data.name must be a string (max 200 characters)');
  }
  if (!['datasteal', 'extraction', 'sabotage'].includes(data.type as string)) {
    throw new ValidationError('data.type must be one of: datasteal, extraction, sabotage');
  }
  if (!['available', 'active', 'completed', 'failed'].includes(data.status as string)) {
    throw new ValidationError('data.status must be one of: available, active, completed, failed');
  }
}

/**
 * POST /filter
 * Generic filter endpoint for any entity type.
 * Body: { campaignId, type: 'location' | 'npc' | 'fact' | 'mission', data: object, detailLevel: DetailLevel }
 */
router.post('/filter', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaignId, type, data, detailLevel } = req.body as Record<string, unknown>;

    if (!campaignId || typeof campaignId !== 'string' || !isValidUUID(campaignId)) {
      throw new ValidationError('Valid campaign_id required');
    }

    if (!type || typeof type !== 'string') {
      throw new ValidationError('type required');
    }

    if (!['location', 'npc', 'fact', 'mission'].includes(type)) {
      throw new ValidationError('type must be one of: location, npc, fact, mission');
    }

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new ValidationError('data must be a non-array object');
    }

    const dataObj = data as Record<string, unknown>;
    const jsonSize = JSON.stringify(dataObj).length;
    if (jsonSize > 50000) {
      throw new ValidationError('data object too large (max 50KB)');
    }

    if (!detailLevel || typeof detailLevel !== 'string') {
      throw new ValidationError('detailLevel required');
    }

    if (!['immediate', 'adjacent', 'distant', 'rumored'].includes(detailLevel)) {
      throw new ValidationError('detailLevel must be one of: immediate, adjacent, distant, rumored');
    }

    const renderingService = (req as ServiceRequest).services.renderingService;
    let result;

    switch (type) {
      case 'location':
        validateLocationData(dataObj);
        result = renderingService.filterLocationInfo(dataObj as any, detailLevel as DetailLevel);
        break;
      case 'npc':
        validateNPCData(dataObj);
        result = renderingService.filterNPCInfo(dataObj as any, detailLevel as DetailLevel);
        break;
      case 'fact':
        validateFactData(dataObj);
        result = renderingService.filterFactInfo(dataObj as any, detailLevel as DetailLevel);
        break;
      case 'mission':
        validateMissionData(dataObj);
        result = renderingService.filterMissionInfo(dataObj as any, detailLevel as DetailLevel);
        break;
      default:
        throw new ValidationError('Unsupported type');
    }

    res.json(result);
  } catch (error) {
    next(error);
  }
});

export default router;
