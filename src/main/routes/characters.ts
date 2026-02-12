import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import type { CyberpunkCharacter } from '../../shared/types/character.js';

const router = Router();

// POST /api/characters — create
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { data } = req.body as Record<string, unknown>;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new ValidationError('Missing or invalid character data');
    }
    const character = await svc.characterManager.create({ data: data as CyberpunkCharacter });
    res.status(201).json(character);
  } catch (error) { next(error); }
});

// GET /api/characters — list all
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const characters = await svc.characterManager.list();
    res.json(characters);
  } catch (error) { next(error); }
});

// GET /api/characters/:id — get single
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid character ID format');
    }
    const character = await svc.characterManager.get(req.params.id);
    if (!character) return res.status(404).json({ error: 'Character not found' });
    res.json(character);
  } catch (error) { next(error); }
});

// PUT /api/characters/:id — update
router.put('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid character ID format');
    }
    const { data } = req.body as Record<string, unknown>;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new ValidationError('Missing or invalid character data');
    }
    const character = await svc.characterManager.update(req.params.id, { data: data as CyberpunkCharacter });
    res.json(character);
  } catch (error) { next(error); }
});

// DELETE /api/characters/:id — delete
router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid character ID format');
    }
    await svc.characterManager.delete(req.params.id);
    res.status(204).send();
  } catch (error) { next(error); }
});

export default router;
