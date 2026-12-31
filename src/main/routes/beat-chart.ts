import { Router, Request, Response, NextFunction } from 'express';
import { ConflictError, NotFoundError, ServiceUnavailableError, ValidationError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import type { BeatChart } from '../../shared/types/session.js';
import { BEAT_CHART_ERRORS, IDEA_MAX, gmStep, isChartStart, isIndexOf, isSessionLength, readStoredChart, validateBeatChart } from '../../shared/rules/beatChart.js';
import { generateSessionChart, sessionStory } from '../services/missions/beatChartGenerator.js';

const router = Router();

/** The chart of a request, rebuilt from what it may hold; the rules of the beats are `validateBeatChart` (#631). */
function parseBeatChart(raw: unknown): BeatChart {
  if (typeof raw !== 'object' || raw === null) throw new ValidationError('beat_chart must be an object');
  const { beats: rawBeats, current_index, session_start_iso } = raw as Record<string, unknown>;
  const checked = validateBeatChart(rawBeats);
  if ('error' in checked) throw new ValidationError(checked.error);
  if (typeof current_index !== 'number' || !Number.isInteger(current_index)) throw new ValidationError('current_index must be an integer');
  if (!isIndexOf(current_index, checked.beats)) throw new ValidationError('current_index out of range');
  if (!isChartStart(session_start_iso)) throw new ValidationError('session_start_iso must be a valid ISO date string');
  return { beats: checked.beats, current_index, session_start_iso };
}

interface SessionRow { campaign_id: string; ended_at: string | null; beat_chart: string | null }

function sessionOf(req: Request): SessionRow {
  if (!isValidUUID(req.params.sessionId)) throw new ValidationError('Invalid session ID format');
  const row = (req as ServiceRequest).services.db.getDatabase()
    .prepare('SELECT campaign_id, ended_at, beat_chart FROM sessions WHERE id = ?').get(req.params.sessionId) as SessionRow | undefined;
  if (!row) throw new NotFoundError('Session not found');
  return row;
}

/** The stored chart, if it can still be played: one that breaks the rules has to be replaced. */
function playable(text: string): BeatChart {
  const chart = readStoredChart(text);
  if (!chart) throw new ValidationError(BEAT_CHART_ERRORS.STORED);
  return chart;
}

// GET /:sessionId/beat-chart
router.get('/:sessionId/beat-chart', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { beat_chart } = sessionOf(req);
    res.json(beat_chart ? playable(beat_chart) : null);
  } catch (error) { next(error); }
});

// PUT /:sessionId/beat-chart — set/replace full chart
router.put('/:sessionId/beat-chart', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.sessionId)) throw new ValidationError('Invalid session ID format');
    const db = (req as ServiceRequest).services.db.getDatabase();
    const exists = db.prepare('SELECT id FROM sessions WHERE id = ?').get(req.params.sessionId);
    if (!exists) throw new NotFoundError('Session not found');
    const chart = parseBeatChart(req.body);
    db.prepare('UPDATE sessions SET beat_chart = ? WHERE id = ?').run(JSON.stringify(chart), req.params.sessionId);
    res.json(chart);
  } catch (error) { next(error); }
});

// PATCH /:sessionId/beat-chart — update current_index or mark a beat completed. `source: 'gm'` with current_index alone is
// the GM's step (#632), one beat forward. No await between the read and the write.
router.patch('/:sessionId/beat-chart', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const row = sessionOf(req);
    if (!row.beat_chart) throw new ValidationError('No beat chart set for this session');
    const { current_index, beat_index, completed, source } = req.body as Record<string, unknown>;
    if (source !== undefined && source !== 'gm') throw new ValidationError("source can only be 'gm'");
    let chart: BeatChart;
    if (source === 'gm') {
      if (beat_index !== undefined || completed !== undefined) throw new ValidationError(BEAT_CHART_ERRORS.GM_STEP);
      if (row.ended_at !== null) throw new ConflictError(BEAT_CHART_ERRORS.ENDED);
      const moved = gmStep(playable(row.beat_chart), current_index);
      if (!moved) throw new ConflictError(BEAT_CHART_ERRORS.GM_STEP);
      chart = moved;
    } else {
      if (current_index === undefined && beat_index === undefined)
        throw new ValidationError('Must provide current_index or beat_index');
      // Everything is checked before anything changes
      chart = playable(row.beat_chart);
      if (current_index !== undefined && !isIndexOf(current_index, chart.beats)) throw new ValidationError('current_index out of range');
      if (beat_index !== undefined && !isIndexOf(beat_index, chart.beats)) throw new ValidationError('beat_index out of range');
      if (beat_index !== undefined && typeof completed !== 'boolean') throw new ValidationError('completed must be a boolean');
      if (current_index !== undefined) chart.current_index = current_index;
      if (beat_index !== undefined) chart.beats[beat_index].completed = completed as boolean;
    }
    (req as ServiceRequest).services.db.getDatabase()
      .prepare('UPDATE sessions SET beat_chart = ? WHERE id = ?').run(JSON.stringify(chart), req.params.sessionId);
    res.json(chart);
  } catch (error) { next(error); }
});

// POST /:sessionId/beat-chart/generate — the model writes a chart for the running session, with or without a mission (#632).
// `only_if_none`: never in place of a chart that is there; `mission_id`: the job under way the session is about (#24).
router.post('/:sessionId/beat-chart/generate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // The campaign is the session's own, whatever the request says
    const { campaign_id: campaignId, ended_at, beat_chart: stored } = sessionOf(req);
    const { sessionId } = req.params;
    const { hours = 4, idea = '', only_if_none, mission_id } = req.body as Record<string, unknown>;
    if (!isSessionLength(hours)) throw new ValidationError(BEAT_CHART_ERRORS.HOURS);
    if (typeof idea !== 'string' || idea.length > IDEA_MAX) throw new ValidationError(BEAT_CHART_ERRORS.IDEA);
    if (only_if_none !== undefined && only_if_none !== true) throw new ValidationError(BEAT_CHART_ERRORS.ONLY_IF_NONE);
    if (mission_id !== undefined && !isValidUUID(mission_id)) throw new ValidationError('Invalid mission_id format');
    if (ended_at !== null) throw new ConflictError(BEAT_CHART_ERRORS.ENDED);
    if (only_if_none && stored !== null) throw new ConflictError(BEAT_CHART_ERRORS.EXISTS);

    const svc = (req as ServiceRequest).services;
    const [missions, character] = await Promise.all([
      svc.missionService.getMissionStatus(campaignId).then((state) => state.active_missions).catch(() => []),
      svc.campaignManager.exportCharacter(campaignId).catch(() => null),
    ]);
    let chart: BeatChart | null;
    try {
      chart = await generateSessionChart(
        { db: svc.db, llm: svc.llmClient, rag: svc.ragSearch },
        { campaignId, sessionId, hours, onlyIfNone: only_if_none === true, story: sessionStory({ idea, missions, character, first: mission_id as string | undefined }) }
      );
    } catch {
      console.warn('[beat-chart] generation failed'); // never what the model or the CLI said
      throw new ServiceUnavailableError(BEAT_CHART_ERRORS.GENERATE);
    }
    if (!chart) throw new ConflictError(sessionOf(req).ended_at !== null ? BEAT_CHART_ERRORS.ENDED : only_if_none ? BEAT_CHART_ERRORS.EXISTS : BEAT_CHART_ERRORS.CHANGED);
    res.status(201).json(chart);
  } catch (error) { next(error); }
});

// DELETE /:sessionId/beat-chart — clear the beat chart
router.delete('/:sessionId/beat-chart', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.sessionId)) throw new ValidationError('Invalid session ID format');
    const db = (req as ServiceRequest).services.db.getDatabase();
    const exists = db.prepare('SELECT id FROM sessions WHERE id = ?').get(req.params.sessionId);
    if (!exists) throw new NotFoundError('Session not found');
    db.prepare('UPDATE sessions SET beat_chart = NULL WHERE id = ?').run(req.params.sessionId);
    res.json({ success: true });
  } catch (error) { next(error); }
});

export default router;
