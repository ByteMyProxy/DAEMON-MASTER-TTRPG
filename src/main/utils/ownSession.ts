import type { Request } from 'express';
import { ValidationError } from '../../shared/errors.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import type { ServiceRequest } from '../server.js';

/** A session named in a request must belong to the campaign in the path (IP, beats, NPC interactions). */
export async function requireOwnSession(req: Request, campaignId: string, sessionId: unknown): Promise<void> {
  if (!isValidUUID(sessionId as string)) throw new ValidationError('Invalid session ID format');
  const session = await (req as ServiceRequest).services.sessionManager.getSession(sessionId as string);
  if (!session || session.campaign_id !== campaignId) throw new ValidationError('Session not found for this campaign');
}
