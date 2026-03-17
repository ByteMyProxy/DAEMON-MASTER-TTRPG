import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';

const router = Router();

// GET /:id/npcs - List NPCs for campaign
router.get('/:id/npcs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    const { search, relationship, pinned, org } = req.query as Record<string, string | undefined>;
    const npcs = svc.npcService.list(req.params.id, {
      search,
      relationship,
      pinned: pinned === 'true' ? true : pinned === 'false' ? false : undefined,
      org,
    });
    res.json(npcs);
  } catch (error) { next(error); }
});

// POST /:id/npcs/generate - AI-generated NPC (llmRateLimit applied in server.ts)
router.post('/:id/npcs/generate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    const { prompt } = req.body as { prompt?: string };
    if (!prompt || typeof prompt !== 'string') throw new ValidationError('prompt is required');
    const npc = await svc.npcService.aiCreate(req.params.id, prompt);
    res.status(201).json(npc);
  } catch (error) { next(error); }
});

// POST /:id/npcs - Create NPC (manual)
router.post('/:id/npcs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    const npc = svc.npcService.create(req.params.id, req.body as Record<string, unknown>);
    res.status(201).json(npc);
  } catch (error) { next(error); }
});

// GET /:id/npcs/:nid - Get single NPC
router.get('/:id/npcs/:nid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    if (!isValidUUID(req.params.nid)) throw new ValidationError('Invalid NPC ID format');
    const npc = svc.npcService.get(req.params.id, req.params.nid);
    res.json(npc);
  } catch (error) { next(error); }
});

// PATCH /:id/npcs/:nid - Update NPC
router.patch('/:id/npcs/:nid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    if (!isValidUUID(req.params.nid)) throw new ValidationError('Invalid NPC ID format');
    const npc = svc.npcService.update(req.params.id, req.params.nid, req.body as Record<string, unknown>);
    res.json(npc);
  } catch (error) { next(error); }
});

// DELETE /:id/npcs/:nid - Delete NPC
router.delete('/:id/npcs/:nid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    if (!isValidUUID(req.params.nid)) throw new ValidationError('Invalid NPC ID format');
    svc.npcService.delete(req.params.id, req.params.nid);
    res.status(204).send();
  } catch (error) { next(error); }
});

// GET /:id/npcs/:nid/relations - List relations
router.get('/:id/npcs/:nid/relations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    if (!isValidUUID(req.params.nid)) throw new ValidationError('Invalid NPC ID format');
    const relations = svc.npcService.listRelations(req.params.id, req.params.nid);
    res.json(relations);
  } catch (error) { next(error); }
});

// POST /:id/npcs/:nid/relations - Add relation
router.post('/:id/npcs/:nid/relations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    if (!isValidUUID(req.params.nid)) throw new ValidationError('Invalid NPC ID format');
    const relation = svc.npcService.addRelation(req.params.id, req.params.nid, req.body as Record<string, unknown>);
    res.status(201).json(relation);
  } catch (error) { next(error); }
});

// PATCH /:id/npcs/:nid/relations/:rid - Update relation
router.patch('/:id/npcs/:nid/relations/:rid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    if (!isValidUUID(req.params.nid)) throw new ValidationError('Invalid NPC ID format');
    if (!isValidUUID(req.params.rid)) throw new ValidationError('Invalid relation ID format');
    const relation = svc.npcService.updateRelation(req.params.id, req.params.nid, req.params.rid, req.body as Record<string, unknown>);
    res.json(relation);
  } catch (error) { next(error); }
});

// DELETE /:id/npcs/:nid/relations/:rid - Delete relation
router.delete('/:id/npcs/:nid/relations/:rid', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    if (!isValidUUID(req.params.nid)) throw new ValidationError('Invalid NPC ID format');
    if (!isValidUUID(req.params.rid)) throw new ValidationError('Invalid relation ID format');
    svc.npcService.deleteRelation(req.params.id, req.params.nid, req.params.rid);
    res.status(204).send();
  } catch (error) { next(error); }
});

// POST /:id/npcs/:nid/interactions - Add interaction
router.post('/:id/npcs/:nid/interactions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) throw new ValidationError('Invalid campaign ID format');
    if (!isValidUUID(req.params.nid)) throw new ValidationError('Invalid NPC ID format');
    const { summary, session_id } = req.body as { summary?: string; session_id?: string };
    const interaction = svc.npcService.addInteraction(req.params.id, req.params.nid, {
      summary: summary ?? '',
      sessionId: session_id,
    });
    res.status(201).json(interaction);
  } catch (error) { next(error); }
});

export default router;
