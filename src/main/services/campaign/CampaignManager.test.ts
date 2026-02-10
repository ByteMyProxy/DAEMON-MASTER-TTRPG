import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CampaignManager } from './CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import fs from 'fs';
import path from 'path';

const TEST_DIR = './test-data-campaign';
const TEST_DB = path.join(TEST_DIR, 'test.sqlite');

let db: DatabaseService;
let manager: CampaignManager;

beforeEach(() => {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });
  db = new DatabaseService(TEST_DB);
  manager = new CampaignManager(db, TEST_DIR);
});

afterEach(() => {
  db.close();
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true });
  }
});

describe('CampaignManager - security', () => {
  it('rejects campaign names with path separators', async () => {
    await expect(
      manager.create({ name: '../evil', tone: 'gritty' })
    ).rejects.toThrow('invalid characters');
  });

  it('rejects campaign names with backslashes', async () => {
    await expect(
      manager.create({ name: '..\\evil', tone: 'gritty' })
    ).rejects.toThrow('invalid characters');
  });

  it('rejects campaign names with dot-dot', async () => {
    await expect(
      manager.create({ name: 'test..name', tone: 'gritty' })
    ).rejects.toThrow('invalid characters');
  });

  it('rejects campaign names with null bytes', async () => {
    await expect(
      manager.create({ name: 'test\0name', tone: 'gritty' })
    ).rejects.toThrow('invalid characters');
  });

  it('rejects empty campaign names', async () => {
    await expect(
      manager.create({ name: '', tone: 'gritty' })
    ).rejects.toThrow('1-100 characters');
  });

  it('rejects oversized campaign names', async () => {
    await expect(
      manager.create({ name: 'a'.repeat(101), tone: 'gritty' })
    ).rejects.toThrow('1-100 characters');
  });

  it('safely handles SQL injection in campaign names', async () => {
    const malicious = "'; DROP TABLE campaigns; --";
    const campaign = await manager.create({
      name: malicious,
      tone: 'gritty'
    });

    expect(campaign.name).toBe(malicious);

    // Verify table still exists
    const campaigns = await manager.list();
    expect(campaigns).toHaveLength(1);
  });
});

describe('CampaignManager - CRUD', () => {
  it('creates campaign with correct properties', async () => {
    const campaign = await manager.create({
      name: 'Night City Blues',
      tone: 'neon-noir',
      character_name: 'V'
    });

    expect(campaign.id).toBeTruthy();
    expect(campaign.name).toBe('Night City Blues');
    expect(campaign.tone).toBe('neon-noir');
    expect(campaign.character_name).toBe('V');
    expect(campaign.session_count).toBe(0);
    expect(campaign.last_played).toBeNull();
    expect(campaign.corpo_heat_decay).toBe(0.1);
    expect(campaign.reputation_base).toBe(0);
  });

  it('creates directory structure for campaign', async () => {
    const campaign = await manager.create({
      name: 'Test',
      tone: 'gritty'
    });

    const campaignDir = path.join(TEST_DIR, 'campaigns', campaign.id);
    expect(fs.existsSync(campaignDir)).toBe(true);
    expect(fs.existsSync(path.join(campaignDir, 'saves'))).toBe(true);
    expect(fs.existsSync(path.join(campaignDir, 'world-state.json'))).toBe(true);
    expect(fs.existsSync(path.join(campaignDir, 'session-log.json'))).toBe(true);
  });

  it('lists campaigns sorted by last_played', async () => {
    await manager.create({ name: 'First', tone: 'gritty' });
    await manager.create({ name: 'Second', tone: 'heroic' });

    const campaigns = await manager.list();
    expect(campaigns).toHaveLength(2);
    expect(campaigns[0].name).toBe('Second'); // Most recent created_at
  });

  it('gets campaign by id', async () => {
    const created = await manager.create({ name: 'Test', tone: 'gritty' });
    const fetched = await manager.get(created.id);

    expect(fetched).not.toBeNull();
    expect(fetched!.name).toBe('Test');
  });

  it('returns null for nonexistent campaign', async () => {
    const result = await manager.get('nonexistent');
    expect(result).toBeNull();
  });

  it('deletes campaign and directory', async () => {
    const campaign = await manager.create({ name: 'ToDelete', tone: 'gritty' });
    const campaignDir = path.join(TEST_DIR, 'campaigns', campaign.id);

    expect(fs.existsSync(campaignDir)).toBe(true);

    await manager.delete(campaign.id);

    expect(await manager.get(campaign.id)).toBeNull();
    expect(fs.existsSync(campaignDir)).toBe(false);
  });
});

describe('CampaignManager - active campaign', () => {
  it('sets and gets active campaign', async () => {
    const campaign = await manager.create({ name: 'Active', tone: 'gritty' });
    await manager.setActive(campaign.id);

    const active = await manager.getActive();
    expect(active).not.toBeNull();
    expect(active!.id).toBe(campaign.id);
  });

  it('returns null when no active campaign', async () => {
    const active = await manager.getActive();
    expect(active).toBeNull();
  });

  it('throws when setting nonexistent campaign active', async () => {
    await expect(
      manager.setActive('nonexistent')
    ).rejects.toThrow('not found');
  });

  it('clears active on delete', async () => {
    const campaign = await manager.create({ name: 'Active', tone: 'gritty' });
    await manager.setActive(campaign.id);
    await manager.delete(campaign.id);

    const active = await manager.getActive();
    expect(active).toBeNull();
  });
});
