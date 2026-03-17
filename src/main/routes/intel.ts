import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';

const router = Router();

// GET /:id/intel - List intel items
router.get('/:id/intel', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    const { source, attributed, resolved } = req.query as Record<string, string | undefined>;
    const items = svc.intelService.list(req.params.id, {
      source,
      attributed: attributed === 'true' ? true : attributed === 'false' ? false : undefined,
      resolved: resolved === 'true' ? true : resolved === 'false' ? false : undefined,
    });
    res.json(items);
  } catch (error) { next(error); }
});

// POST /:id/intel - Create manual intel item
router.post('/:id/intel', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    const item = svc.intelService.create(req.params.id, req.body as Record<string, unknown>);
    res.status(201).json(item);
  } catch (error) { next(error); }
});

// PATCH /:id/intel/:iid - Attribute to NPC or resolve
router.patch('/:id/intel/:iid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    if (!isValidUUID(req.params.iid)) throw new ValidationError('Invalid intel ID format');

    const body = req.body as { attributed_npc_id?: string; resolved?: boolean };
    const hasAttribution = 'attributed_npc_id' in body;
    const hasResolved = 'resolved' in body;

    if (hasAttribution && hasResolved) {
      throw new ValidationError('attributed_npc_id and resolved are mutually exclusive');
    }
    if (!hasAttribution && !hasResolved) {
      throw new ValidationError('Must provide attributed_npc_id or resolved');
    }

    let item;
    if (hasAttribution) {
      if (!body.attributed_npc_id || !isValidUUID(body.attributed_npc_id)) {
        throw new ValidationError('attributed_npc_id must be a valid UUID');
      }
      item = svc.intelService.attributeToNpc(req.params.id, req.params.iid, body.attributed_npc_id);
    } else {
      item = svc.intelService.resolve(req.params.id, req.params.iid);
    }

    res.json(item);
  } catch (error) { next(error); }
});

export default router;
