// #638: street encounters. The dice are the server's; a request says only when, and which encounter it means.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { ENCOUNTER_ROLL_ERRORS, isEncounterId, readBounty, readRollRequest } from '../../shared/combat/encounterRoll.js';
import { ValidationError } from '../../shared/errors.js';
import { ownValue } from '../../shared/utils/rawObject.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import type { ServiceRequest } from '../server.js';
import { requireOwnSession } from '../utils/ownSession.js';

const router = Router();

function campaignOf(req: Request): string {
  if (!isValidUUID(req.params.campaignId)) throw new ValidationError('Invalid campaign ID format');
  return req.params.campaignId;
}

function bodyOf(req: Request, keys: readonly string[]): object {
  const body: unknown = req.body;
  if (typeof body !== 'object' || body === null || Array.isArray(body) || Object.keys(body).some((k) => !keys.includes(k))) throw new ValidationError(ENCOUNTER_ROLL_ERRORS.INVALID);
  return body;
}

function idOf(req: Request): string {
  const id = ownValue(bodyOf(req, ['id']), 'id');
  if (!isEncounterId(id)) throw new ValidationError(ENCOUNTER_ROLL_ERRORS.INVALID);
  return id;
}

const answer = (act: (req: Request, campaignId: string) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try { res.json(await act(req, campaignOf(req))); } catch (error) { next(error); }
};
const service = (req: Request) => (req as ServiceRequest).services.streetEncounterService;

router.get('/:campaignId', answer((req, id) => service(req).view(id)));

router.post('/roll/:campaignId', answer(async (req, id) => {
  const body = bodyOf(req, ['time', 'whole_table', 'session_id']);
  const order = readRollRequest(body);
  if (!order) throw new ValidationError(ENCOUNTER_ROLL_ERRORS.INVALID);
  const session = ownValue(body, 'session_id');
  if (session === undefined) return service(req).roll(id, order);
  await requireOwnSession(req, id, session);
  return service(req).roll(id, { ...order, sessionId: session as string });
}));

router.post('/fight/:campaignId', answer((req, id) => service(req).fight(id, idOf(req))));
router.post('/over/:campaignId', answer((req, id) => service(req).over(id, idOf(req))));

// #639: sent for the GM's fence; there is no button for it
router.post('/bounty/:campaignId', answer((req, id) => {
  const share = readBounty(bodyOf(req, ['id', 'eb']));
  if (!share) throw new ValidationError(ENCOUNTER_ROLL_ERRORS.INVALID);
  return service(req).bounty(id, share.id, share.eb);
}));

export default router;
