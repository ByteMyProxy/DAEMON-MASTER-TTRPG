import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError, NotFoundError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import type { BeatChart } from '../../shared/types/session.js';
import { BEAT_CHART_ERRORS, validateBeatChart } from '../../shared/rules/beatChart.js';
import { parseJsonObject } from '../../shared/utils/rawObject.js';

const router = Router();

const MAX_SESSION_START_ISO_LENGTH = 30;

const isIndexOf = (value: unknown, beats: readonly unknown[]): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < beats.length;

/** The chart of a request, rebuilt from what it may hold; the rules of the beats are `validateBeatChart` (#631). */
function parseBeatChart(raw: unknown): BeatChart {
  if (typeof raw !== 'object' || raw === null) throw new ValidationError('beat_chart must be an object');
  const { beats: rawBeats, current_index, session_start_iso } = raw as Record<string, unknown>;
  const checked = validateBeatChart(rawBeats);
  if ('error' in checked) throw new ValidationError(checked.error);
  if (typeof current_index !== 'number' || !Number.isInteger(current_index)) throw new ValidationError('current_index must be an integer');
  if (!isIndexOf(current_index, checked.beats)) throw new ValidationError('current_index out of range');
  if (typeof session_start_iso !== 'string') throw new ValidationError('session_start_iso must be a string');
  if (session_start_iso.length > MAX_SESSION_START_ISO_LENGTH) throw new ValidationError('session_start_iso too long');
  if (isNaN(Date.parse(session_start_iso))) throw new ValidationError('session_start_iso must be a valid ISO date string');
  return { beats: checked.beats, current_index, session_start_iso };
}

/** The stored chart as it is, if it can still be played: one that breaks the rules has to be replaced. */
function readStoredChart(text: string): BeatChart {
  const chart = parseJsonObject(text) as BeatChart | null;
  if (!chart || 'error' in validateBeatChart(chart.beats, { stored: true }) || !isIndexOf(chart.current_index, chart.beats)) {
    throw new ValidationError(BEAT_CHART_ERRORS.STORED);
  }
  return chart;
}

// GET /:sessionId/beat-chart
router.get('/:sessionId/beat-chart', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.sessionId)) throw new ValidationError('Invalid session ID format');
    const db = (req as ServiceRequest).services.db.getDatabase();
    const row = db.prepare('SELECT beat_chart FROM sessions WHERE id = ?').get(req.params.sessionId) as { beat_chart: string | null } | undefined;
    if (!row) throw new NotFoundError('Session not found');
    res.json(row.beat_chart ? JSON.parse(row.beat_chart) : null);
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

// PATCH /:sessionId/beat-chart — update current_index or mark a beat completed
router.patch('/:sessionId/beat-chart', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isValidUUID(req.params.sessionId)) throw new ValidationError('Invalid session ID format');
    const db = (req as ServiceRequest).services.db.getDatabase();
    const row = db.prepare('SELECT beat_chart FROM sessions WHERE id = ?').get(req.params.sessionId) as { beat_chart: string | null } | undefined;
    if (!row) throw new NotFoundError('Session not found');
    if (!row.beat_chart) throw new ValidationError('No beat chart set for this session');
    const { current_index, beat_index, completed } = req.body as Record<string, unknown>;
    if (current_index === undefined && beat_index === undefined)
      throw new ValidationError('Must provide current_index or beat_index');
    // Everything is checked before anything changes
    const chart = readStoredChart(row.beat_chart);
    if (current_index !== undefined && !isIndexOf(current_index, chart.beats)) throw new ValidationError('current_index out of range');
    if (beat_index !== undefined && !isIndexOf(beat_index, chart.beats)) throw new ValidationError('beat_index out of range');
    if (beat_index !== undefined && typeof completed !== 'boolean') throw new ValidationError('completed must be a boolean');
    if (current_index !== undefined) chart.current_index = current_index;
    if (beat_index !== undefined) chart.beats[beat_index].completed = completed as boolean;
    db.prepare('UPDATE sessions SET beat_chart = ? WHERE id = ?').run(JSON.stringify(chart), req.params.sessionId);
    res.json(chart);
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
