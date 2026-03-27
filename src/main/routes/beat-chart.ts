import { Router, Request, Response, NextFunction } from 'express';
import { ValidationError, NotFoundError } from '../../shared/errors.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import type { BeatChart, BeatEntry } from '../../shared/types/session.js';

const router = Router();

const VALID_BEAT_TYPES = new Set(['hook', 'development', 'cliffhanger', 'climax', 'resolution']);
const MAX_BEATS = 20;
const MAX_SUBTYPE_LENGTH = 200;
const MAX_SUMMARY_LENGTH = 500;
const MAX_SESSION_START_ISO_LENGTH = 30;

function parseBeatChart(raw: unknown): BeatChart {
  if (typeof raw !== 'object' || raw === null) throw new ValidationError('beat_chart must be an object');
  const chart = raw as Record<string, unknown>;
  if (!Array.isArray(chart.beats)) throw new ValidationError('beats must be an array');
  if ((chart.beats as unknown[]).length > MAX_BEATS) throw new ValidationError(`Too many beats (max ${MAX_BEATS})`);
  if (typeof chart.current_index !== 'number' || !Number.isInteger(chart.current_index)) throw new ValidationError('current_index must be an integer');
  if (typeof chart.session_start_iso !== 'string') throw new ValidationError('session_start_iso must be a string');
  if (chart.session_start_iso.length > MAX_SESSION_START_ISO_LENGTH) throw new ValidationError('session_start_iso too long');
  if (isNaN(Date.parse(chart.session_start_iso))) throw new ValidationError('session_start_iso must be a valid ISO date string');
  for (const beat of chart.beats as unknown[]) {
    const b = beat as Record<string, unknown>;
    if (!VALID_BEAT_TYPES.has(b.type as string)) {
      const safeType = typeof b.type === 'string' ? b.type.slice(0, 50).replace(/[\x00-\x1f]/g, '') : String(b.type).slice(0, 50);
      throw new ValidationError(`invalid beat type: ${safeType}`);
    }
    if (typeof b.subtype !== 'string' || !b.subtype) throw new ValidationError('beat subtype must be a non-empty string');
    if (b.subtype.length > MAX_SUBTYPE_LENGTH) throw new ValidationError(`beat subtype too long (max ${MAX_SUBTYPE_LENGTH})`);
    if (typeof b.summary !== 'string' || !b.summary) throw new ValidationError('beat summary must be a non-empty string');
    if (b.summary.length > MAX_SUMMARY_LENGTH) throw new ValidationError(`beat summary too long (max ${MAX_SUMMARY_LENGTH})`);
    if (typeof b.completed !== 'boolean') throw new ValidationError('beat completed must be a boolean');
  }
  if (chart.current_index < 0 || chart.current_index >= (chart.beats as unknown[]).length)
    throw new ValidationError('current_index out of range');
  // Construct clean object — do not persist unknown properties from client input
  return {
    beats: (chart.beats as unknown[]).map(b => {
      const beat = b as Record<string, unknown>;
      return {
        type: beat.type as BeatEntry['type'],
        subtype: beat.subtype as string,
        summary: beat.summary as string,
        completed: beat.completed as boolean,
      };
    }),
    current_index: chart.current_index as number,
    session_start_iso: chart.session_start_iso as string,
  };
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
    const chart = JSON.parse(row.beat_chart) as BeatChart;
    const { current_index, beat_index, completed } = req.body as Record<string, unknown>;
    if (current_index === undefined && beat_index === undefined)
      throw new ValidationError('Must provide current_index or beat_index');
    if (current_index !== undefined) {
      if (typeof current_index !== 'number' || !Number.isInteger(current_index) || current_index < 0 || current_index >= chart.beats.length)
        throw new ValidationError('current_index out of range');
      chart.current_index = current_index;
    }
    if (beat_index !== undefined) {
      if (typeof beat_index !== 'number' || !Number.isInteger(beat_index) || beat_index < 0 || beat_index >= chart.beats.length)
        throw new ValidationError('beat_index out of range');
      if (typeof completed !== 'boolean') throw new ValidationError('completed must be a boolean');
      chart.beats[beat_index].completed = completed;
    }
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
