import { v4 as uuidv4 } from 'uuid';
import path from 'path';
import fs from 'fs/promises';
import { DatabaseService } from '../database/sqlite.js';
import { writeJsonAtomic, validatePath } from '../../utils/json.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';
import type { Campaign, CreateCampaignInput, CampaignMetadata } from '../../../shared/types/campaign.js';
import type { WorldState } from '../../../shared/types/session.js';

export class CampaignManager {
  private db: DatabaseService;
  private dataDir: string;
  private static readonly VALID_TONES: readonly string[] = ['gritty', 'heroic', 'neon-noir', 'survival'];

  constructor(db: DatabaseService, dataDir: string = './data') {
    this.db = db;
    this.dataDir = dataDir;
  }

  private validateCampaignName(name: string): void {
    if (!name || name.length < 1 || name.length > 100) {
      throw new ValidationError('Campaign name must be 1-100 characters');
    }
    if (name.includes('/') || name.includes('\\') || name.includes('..') || name.includes('\0')) {
      throw new ValidationError('Campaign name contains invalid characters');
    }
  }

  async create(input: CreateCampaignInput): Promise<Campaign> {
    this.validateCampaignName(input.name);

    if (input.character_name) {
      this.validateCampaignName(input.character_name);
    }

    if (!CampaignManager.VALID_TONES.includes(input.tone)) {
      throw new ValidationError('Invalid tone value');
    }

    const campaign: Campaign = {
      id: uuidv4(),
      name: input.name,
      created_at: new Date().toISOString(),
      last_played: null,
      session_count: 0,
      character_name: input.character_name || null,
      tone: input.tone,
      corpo_heat_decay: 0.1,
      reputation_base: 0
    };

    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO campaigns (
        id, name, created_at, last_played, session_count,
        character_name, tone, corpo_heat_decay, reputation_base
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      campaign.id,
      campaign.name,
      campaign.created_at,
      campaign.last_played,
      campaign.session_count,
      campaign.character_name,
      campaign.tone,
      campaign.corpo_heat_decay,
      campaign.reputation_base
    );

    // Create campaign directory structure
    const campaignDir = path.join(this.dataDir, 'campaigns', campaign.id);
    await fs.mkdir(campaignDir, { recursive: true });
    await fs.mkdir(path.join(campaignDir, 'saves'), { recursive: true });

    // Initialize world state
    const emptyState: WorldState = {
      character: null,
      npcs: [],
      locations: [],
      facts: [],
      reputation: { base: 0, faction_modifiers: {} },
      corpo_heat: { level: 0, decay: 0.1, sources: [] }
    };

    await writeJsonAtomic(
      path.join(campaignDir, 'world-state.json'),
      emptyState,
      this.dataDir
    );

    await writeJsonAtomic(
      path.join(campaignDir, 'session-log.json'),
      { entries: [] },
      this.dataDir
    );

    return campaign;
  }

  async list(): Promise<CampaignMetadata[]> {
    const stmt = this.db.getDatabase().prepare(`
      SELECT id, name, session_count, last_played, tone, character_name
      FROM campaigns
      ORDER BY last_played DESC, created_at DESC
    `);
    return stmt.all() as CampaignMetadata[];
  }

  async get(id: string): Promise<Campaign | null> {
    const stmt = this.db.getDatabase().prepare(
      'SELECT * FROM campaigns WHERE id = ?'
    );
    return (stmt.get(id) as Campaign) || null;
  }

  async delete(id: string): Promise<void> {
    // H-2: Validate path before any mutation to prevent traversal
    const campaignDir = path.join(this.dataDir, 'campaigns', id);
    validatePath(campaignDir, this.dataDir);

    const stmt = this.db.getDatabase().prepare(
      'DELETE FROM campaigns WHERE id = ?'
    );
    stmt.run(id);

    await fs.rm(campaignDir, { recursive: true, force: true });

    const activePath = path.join(this.dataDir, 'active-campaign.txt');
    try {
      const activeId = await fs.readFile(activePath, 'utf8');
      if (activeId.trim() === id) {
        await fs.rm(activePath);
      }
    } catch {
      // Ignore if file doesn't exist
    }
  }

  async setActive(id: string): Promise<void> {
    const campaign = await this.get(id);
    if (!campaign) {
      throw new NotFoundError('Campaign');
    }
    const activePath = path.join(this.dataDir, 'active-campaign.txt');
    const tmpPath = `${activePath}.tmp.${process.pid}.${Date.now()}`;
    await fs.writeFile(tmpPath, id, 'utf8');
    await fs.rename(tmpPath, activePath);
  }

  async getActive(): Promise<Campaign | null> {
    const activePath = path.join(this.dataDir, 'active-campaign.txt');
    try {
      const id = await fs.readFile(activePath, 'utf8');
      return await this.get(id.trim());
    } catch {
      return null;
    }
  }
}
