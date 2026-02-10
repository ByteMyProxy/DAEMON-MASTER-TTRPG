import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import type { CampaignTone } from '../../shared/types/campaign.js';

const router = Router();

// POST /api/campaigns - Create campaign
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { name, tone, character_name } = req.body as Record<string, unknown>;

    // TIER 1 Fix #4: Type + length validation before enum check
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new ValidationError('Invalid campaign name');
    }
    if (typeof tone !== 'string' || tone.length > 20) {
      throw new ValidationError('Invalid tone');
    }

    const validTones = ['gritty', 'heroic', 'neon-noir', 'survival'];
    if (!validTones.includes(tone)) {
      throw new ValidationError('Invalid tone value');
    }

    if (character_name !== undefined && (typeof character_name !== 'string' || character_name.length > 100)) {
      throw new ValidationError('Invalid character name');
    }

    const campaign = await svc.campaignManager.create({
      name,
      tone: tone as CampaignTone,
      character_name: character_name as string | undefined
    });

    res.status(201).json(campaign);
  } catch (error) {
    next(error);
  }
});

// GET /api/campaigns - List campaigns
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaigns = await svc.campaignManager.list();
    res.json(campaigns);
  } catch (error) {
    next(error);
  }
});

// GET /api/campaigns/active/current - Get active campaign (MUST be before /:id)
router.get('/active/current', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaign = await svc.campaignManager.getActive();

    if (!campaign) {
      return res.status(404).json({ error: 'No active campaign' });
    }

    res.json(campaign);
  } catch (error) {
    next(error);
  }
});

// GET /api/campaigns/:id - Get campaign
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    // H-1: Validate UUID format before passing to service
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid campaign ID format');
    }

    const campaign = await svc.campaignManager.get(req.params.id);

    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    res.json(campaign);
  } catch (error) {
    next(error);
  }
});

// DELETE /api/campaigns/:id - Delete campaign
router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    // H-1: Validate UUID format before passing to service
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid campaign ID format');
    }

    await svc.campaignManager.delete(req.params.id);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

// POST /api/campaigns/:id/activate - Set active campaign
router.post('/:id/activate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    // H-1: Validate UUID format before passing to service
    if (!isValidUUID(req.params.id)) {
      throw new ValidationError('Invalid campaign ID format');
    }

    await svc.campaignManager.setActive(req.params.id);
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

export default router;
