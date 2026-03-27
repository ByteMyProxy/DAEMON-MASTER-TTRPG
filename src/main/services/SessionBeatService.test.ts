import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DatabaseService } from './database/sqlite.js';
import { SessionBeatService } from './SessionBeatService.js';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';

const TEST_DB_DIR = './test-data-session-beats';
const TEST_DB = path.join(TEST_DB_DIR, 'test.sqlite');

let db: DatabaseService;
let service: SessionBeatService;
let campaignId: string;
let sessionId: string;

beforeEach(() => {
  if (fs.existsSync(TEST_DB_DIR)) fs.rmSync(TEST_DB_DIR, { recursive: true });
  db = new DatabaseService(TEST_DB);
  service = new SessionBeatService(db);

  // Insert a campaign and session so FK constraints are satisfied
  campaignId = randomUUID();
  sessionId = randomUUID();
  const now = new Date().toISOString();
  db.getDatabase().prepare(
    'INSERT INTO campaigns (id, name, tone, created_at) VALUES (?, ?, ?, ?)'
  ).run(campaignId, 'Test Campaign', 'gritty', now);
  db.getDatabase().prepare(
    'INSERT INTO sessions (id, campaign_id, started_at, ended_at, summary, end_reason, name, name_locked, beat_chart) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(sessionId, campaignId, now, null, null, null, null, 0, null);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DB_DIR)) fs.rmSync(TEST_DB_DIR, { recursive: true });
});

describe('SessionBeatService - insert', () => {
  it('inserts a goal_set beat and returns the row', () => {
    const beat = service.insert(campaignId, {
      session_id: sessionId,
      type: 'goal_set',
      description: 'Deliver the chip to Kowalski.',
    });
    expect(beat.id).toBeTruthy();
    expect(beat.campaign_id).toBe(campaignId);
    expect(beat.session_id).toBe(sessionId);
    expect(beat.type).toBe('goal_set');
    expect(beat.description).toBe('Deliver the chip to Kowalski.');
    expect(beat.outcome).toBeNull();
    expect(beat.created_at).toBeTruthy();
  });

  it('inserts a beat_resolved beat with outcome', () => {
    const beat = service.insert(campaignId, {
      session_id: sessionId,
      type: 'beat_resolved',
      description: 'Escaped via tunnels.',
      outcome: 'success',
    });
    expect(beat.type).toBe('beat_resolved');
    expect(beat.outcome).toBe('success');
  });

  it('inserts a goal_shift beat without outcome', () => {
    const beat = service.insert(campaignId, {
      session_id: sessionId,
      type: 'goal_shift',
      description: 'MaxTac response — survival now.',
    });
    expect(beat.type).toBe('goal_shift');
    expect(beat.outcome).toBeNull();
  });

  it('throws on invalid type', () => {
    expect(() => service.insert(campaignId, {
      session_id: sessionId,
      type: 'invalid_type',
      description: 'test',
    })).toThrow('type must be goal_set, goal_shift, or beat_resolved');
  });

  it('throws on empty description', () => {
    expect(() => service.insert(campaignId, {
      session_id: sessionId,
      type: 'goal_set',
      description: '',
    })).toThrow('description must be a non-empty string');
  });

  it('throws on description longer than 200 chars', () => {
    expect(() => service.insert(campaignId, {
      session_id: sessionId,
      type: 'goal_set',
      description: 'x'.repeat(201),
    })).toThrow('description must be a non-empty string of at most 200 characters');
  });

  it('throws on invalid outcome', () => {
    expect(() => service.insert(campaignId, {
      session_id: sessionId,
      type: 'beat_resolved',
      description: 'done',
      outcome: 'invalid',
    })).toThrow('outcome must be success, partial, or failure');
  });

  it('throws when outcome provided on non-beat_resolved beat', () => {
    expect(() => service.insert(campaignId, {
      session_id: sessionId,
      type: 'goal_set',
      description: 'test',
      outcome: 'success',
    })).toThrow('outcome is only valid for beat_resolved beats');
  });
});

describe('SessionBeatService - getBeats', () => {
  it('returns beats in created_at order', () => {
    service.insert(campaignId, { session_id: sessionId, type: 'goal_set', description: 'First' });
    service.insert(campaignId, { session_id: sessionId, type: 'goal_shift', description: 'Second' });
    service.insert(campaignId, { session_id: sessionId, type: 'beat_resolved', description: 'Third', outcome: 'partial' });

    const beats = service.getBeats(campaignId, sessionId);
    expect(beats).toHaveLength(3);
    expect(beats[0].description).toBe('First');
    expect(beats[1].description).toBe('Second');
    expect(beats[2].description).toBe('Third');
  });

  it('returns empty array when no beats exist', () => {
    const beats = service.getBeats(campaignId, randomUUID());
    expect(beats).toEqual([]);
  });

  it('scopes beats to session_id', () => {
    const otherSession = randomUUID();
    db.getDatabase().prepare(
      'INSERT INTO sessions (id, campaign_id, started_at, ended_at, summary, end_reason, name, name_locked, beat_chart) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(otherSession, campaignId, new Date().toISOString(), null, null, null, null, 0, null);
    service.insert(campaignId, { session_id: sessionId, type: 'goal_set', description: 'Session A' });
    service.insert(campaignId, { session_id: otherSession, type: 'goal_set', description: 'Session B' });

    const beats = service.getBeats(campaignId, sessionId);
    expect(beats).toHaveLength(1);
    expect(beats[0].description).toBe('Session A');
  });
});
