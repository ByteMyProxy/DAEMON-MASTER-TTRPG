import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import type { MissionObjective, MissionType } from '../../shared/types/mission.js';
import { JOB_ERRORS, JOB_PAY_MAX, isDanger } from '../../shared/rules/jobs.js';
import { MISSION_ERRORS, MISSION_LIMITS, readMissionStep } from '../../shared/rules/missions.js';

// #24: the Mission Board. Every answer is what the player may see of a mission (`missionView`), never the mission itself.
const router = Router();

const TYPES: readonly MissionType[] = ['datasteal', 'extraction', 'sabotage'];
const OUTCOMES = ['success', 'failure', 'partial'] as const;
const OBJECTIVE_STATUSES: readonly MissionObjective['status'][] = ['pending', 'completed', 'failed'];

type Service = ServiceRequest['services'];
/** A route whose ids are checked: `:campaignId` always, `:missionId` when the path has one. */
const route = (act: (svc: Service, ids: { campaignId: string; missionId: string }, body: Record<string, unknown>) => Promise<unknown>) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { campaignId, missionId } = req.params;
      if (!isValidUUID(campaignId)) throw new ValidationError('Invalid campaign_id format');
      if (missionId !== undefined && !isValidUUID(missionId)) throw new ValidationError('Invalid mission_id format');
      res.json(await act((req as ServiceRequest).services, { campaignId, missionId }, (req.body ?? {}) as Record<string, unknown>));
    } catch (error) {
      next(error);
    }
  };

/** What the campaign's character wishes for; a list that cannot be read must not cost the gig. */
function wishlistOf(svc: Service, campaignId: string): string[] {
  try {
    const characterId = svc.campaignManager.getCampaignCharacterId(campaignId);
    return characterId ? svc.inventoryService.getWishlist(characterId).map((w) => w.item_name) : [];
  } catch {
    return [];
  }
}

// GET /board/:campaignId - open gigs, jobs under way and the newest finished ones
router.get('/board/:campaignId', route((svc, { campaignId }) => svc.missionService.getBoard(campaignId)));

// POST /generate/:campaignId {type, danger, context?} - the model writes a gig for the board
router.post('/generate/:campaignId', route((svc, { campaignId }, { type, danger, context = '' }) => {
  const kind = TYPES.find((t) => t === type);
  if (!kind) throw new ValidationError(`type must be one of: ${TYPES.join(', ')}`);
  if (!isDanger(danger)) throw new ValidationError(JOB_ERRORS.DANGER); // #622: the danger sets the pay
  if (typeof context !== 'string') throw new ValidationError('context must be a string');
  if (context.length > MISSION_LIMITS.idea) throw new ValidationError(`context must be ${MISSION_LIMITS.idea} characters or less`);
  return svc.missionService.generateMission(campaignId, kind, danger, { context, wishlist: wishlistOf(svc, campaignId) });
}));

// POST /accept/:campaignId/:missionId
router.post('/accept/:campaignId/:missionId', route((svc, { campaignId, missionId }) => svc.missionService.acceptMission(campaignId, missionId)));

// POST /decline/:campaignId/:missionId - an open gig leaves the board
router.post('/decline/:campaignId/:missionId', route(async (svc, { campaignId, missionId }) => {
  await svc.missionService.declineMission(campaignId, missionId);
  return { success: true };
}));

// POST /progress/:campaignId/:missionId {objective, status} - the player ticks an objective they know
router.post('/progress/:campaignId/:missionId', route((svc, { campaignId, missionId }, { objective, status }) => {
  const to = OBJECTIVE_STATUSES.find((s) => s === status);
  if (!to || typeof objective !== 'number' || !Number.isInteger(objective) || objective < 1) throw new ValidationError(MISSION_ERRORS.PROGRESS);
  return svc.missionService.setObjective(campaignId, missionId, objective, to);
}));

// POST /story/:campaignId/:missionId {known?, done?, failed?, told?, happened?} - the GM's MISSION fence
router.post('/story/:campaignId/:missionId', route((svc, { campaignId, missionId }, body) => {
  const read = readMissionStep({ ...body, job: missionId });
  if (!read) throw new ValidationError(MISSION_ERRORS.STEP);
  return svc.missionService.tellStory(campaignId, missionId, read.step);
}));

// POST /complete/:campaignId/:missionId {outcome, pay?} - pays the character (#622): `pay` only when the outcome or the job sets none
router.post('/complete/:campaignId/:missionId', route((svc, { campaignId, missionId }, { outcome, pay }) => {
  const how = OUTCOMES.find((o) => o === outcome);
  if (!how) throw new ValidationError(`outcome must be one of: ${OUTCOMES.join(', ')}`);
  if (pay !== undefined && !(typeof pay === 'number' && Number.isInteger(pay) && pay >= 0 && pay <= JOB_PAY_MAX)) throw new ValidationError(JOB_ERRORS.PAY);
  return svc.missionService.completeMission(campaignId, missionId, how, pay as number | undefined);
}));

export default router;
