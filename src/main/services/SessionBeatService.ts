import { randomUUID } from 'crypto';
import type { DatabaseService } from './database/sqlite.js';
import { ValidationError } from '../../shared/errors.js';

const VALID_TYPES = new Set(['goal_set', 'goal_shift', 'beat_resolved']);
const VALID_OUTCOMES = new Set(['success', 'partial', 'failure']);

export interface SessionBeatRow {
  id: string;
  campaign_id: string;
  session_id: string;
  type: 'goal_set' | 'goal_shift' | 'beat_resolved';
  description: string;
  outcome: string | null;
  created_at: string;
}

export interface SessionBeatInput {
  session_id: string;
  type: string;
  description: string;
  outcome?: string;
}

export class SessionBeatService {
  constructor(private db: DatabaseService) {}

  insert(campaignId: string, input: SessionBeatInput): SessionBeatRow {
    if (!VALID_TYPES.has(input.type))
      throw new ValidationError('type must be goal_set, goal_shift, or beat_resolved');
    if (typeof input.description !== 'string' || !input.description || input.description.length > 200)
      throw new ValidationError('description must be a non-empty string of at most 200 characters');
    if (input.outcome != null && !VALID_OUTCOMES.has(input.outcome))
      throw new ValidationError('outcome must be success, partial, or failure');
    if (input.type !== 'beat_resolved' && input.outcome != null)
      throw new ValidationError('outcome is only valid for beat_resolved beats');

    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.getDatabase().prepare(
      `INSERT INTO session_beats (id, campaign_id, session_id, type, description, outcome, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, campaignId, input.session_id, input.type, input.description, input.outcome ?? null, now);

    return this.db.getDatabase()
      .prepare('SELECT * FROM session_beats WHERE id = ?')
      .get(id) as SessionBeatRow;
  }

  getBeats(campaignId: string, sessionId: string): SessionBeatRow[] {
    return this.db.getDatabase()
      .prepare(
        'SELECT * FROM session_beats WHERE campaign_id = ? AND session_id = ? ORDER BY created_at ASC'
      )
      .all(campaignId, sessionId) as SessionBeatRow[];
  }
}
