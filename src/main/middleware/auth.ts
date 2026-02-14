import { Request, Response, NextFunction } from 'express';
import type { ServiceRequest } from '../server.js';

/**
 * Authorization middleware to verify resource existence (and ownership when multi-user).
 * Prevents broken access control (OWASP A01:2021).
 *
 * SECURITY NOTE: This is a single-user Electron application. These middleware
 * currently verify resource *existence* only. If multi-user support is added,
 * ownership checks (e.g., character.user_id === req.user.id) MUST be added here.
 * The application MUST NOT be exposed to untrusted networks without full auth.
 */
export async function authorizeCharacterAccess(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const svc = (req as ServiceRequest).services;
    const { id } = req.params;
    const character = await svc.characterManager.get(id);

    if (!character) {
      return res.status(404).json({ error: 'Character not found' });
    }

    // MULTI-USER: Add ownership verification here (character.user_id === req.user.id)
    next();
  } catch (err) {
    console.error('Authorization check failed:', err);
    res.status(500).json({ error: 'Authorization check failed' });
  }
}

export async function authorizeCampaignAccess(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaignId } = req.params;
    const campaign = await svc.campaignManager.get(campaignId);

    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    // MULTI-USER: Add ownership verification here (campaign.user_id === req.user.id)
    next();
  } catch (err) {
    console.error('Authorization check failed:', err);
    res.status(500).json({ error: 'Authorization check failed' });
  }
}
