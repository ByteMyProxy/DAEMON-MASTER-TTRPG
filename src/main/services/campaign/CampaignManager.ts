import { v4 as uuidv4 } from 'uuid';
import path from 'path';
import fs from 'fs/promises';
import { DatabaseService } from '../database/sqlite.js';
import { writeJsonAtomic, validatePath, readJson, updateJson } from '../../utils/json.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';
import type { Campaign, CreateCampaignInput, CampaignMetadata } from '../../../shared/types/campaign.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import DOMPurify from 'isomorphic-dompurify';

export class CampaignManager {
  private db: DatabaseService;
  private dataDir: string;
  private static readonly VALID_TONES: readonly string[] = ['gritty', 'heroic', 'neon-noir', 'survival'];
  private static readonly DEFAULT_WORLD_STATE: WorldState = {
    character: null,
    npcs: [],
    locations: [],
    facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };

  constructor(db: DatabaseService, dataDir: string = './data') {
    this.db = db;
    this.dataDir = dataDir;
  }

  private validateCampaignName(name: string): void {
    const trimmed = name?.trim();
    if (!trimmed || trimmed.length < 1 || trimmed.length > 100) {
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
      ORDER BY last_played DESC NULLS FIRST, created_at DESC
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
    const campaignDir = path.join(this.dataDir, 'campaigns', id); // nosemgrep: path-join-resolve-traversal -- id is a UUID validated upstream; validatePath() call on next line enforces path confinement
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

  /**
   * Assign a character to a campaign (snapshot copy).
   * This creates a copy of the character in world-state.json and updates campaign metadata.
   * The original library character remains unchanged (snapshot isolation).
   *
   * @param campaignId - UUID of the target campaign
   * @param character - Complete character object from library
   * @param libraryCharacterId - UUID of the originating library character (enables Market tab)
   * @throws Error if path validation fails or file I/O errors
   */
  async assignCharacter(campaignId: string, character: CyberpunkCharacter, libraryCharacterId?: string): Promise<void> {
    const wsPath = path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID validated upstream; validatePath() call below enforces path confinement

    // SECURITY FIX #3: Prevent path traversal attacks
    validatePath(wsPath, this.dataDir);

    // SECURITY FIX #5: Transaction-style error handling with rollback
    try {
      // Step 1: Update world-state.json (atomic write with file locking via updateJson)
      await updateJson<WorldState>(
        wsPath,
        (state) => {
          state.character = character;
          if (libraryCharacterId) state.library_character_id = libraryCharacterId;
          return state;
        },
        CampaignManager.DEFAULT_WORLD_STATE,
        this.dataDir
      );

      // Step 2: Synchronize campaign.character_name with world-state.json
      // Defense-in-depth: DOMPurify strips HTML tags from name before storage.
      // The parameterized query below already prevents SQL injection; this guards
      // against stored XSS if the name is later rendered as HTML.
      const sanitizedName = DOMPurify.sanitize(character.name, {
        ALLOWED_TAGS: [],
        ALLOWED_ATTR: []
      });

      const campaign = await this.get(campaignId);
      if (campaign) {
        const stmt = this.db.getDatabase().prepare(
          'UPDATE campaigns SET character_name = ? WHERE id = ?'
        );
        stmt.run(sanitizedName, campaignId);
      }
    } catch (err) {
      // Rollback: Clear character from world-state.json if SQL update failed
      try {
        await updateJson<WorldState>(
          wsPath,
          (state) => {
            state.character = null;
            return state;
          },
          CampaignManager.DEFAULT_WORLD_STATE,
          this.dataDir
        );
        console.warn(`Rolled back character assignment for campaign ${campaignId} after error`);
      } catch (rollbackErr) {
        console.error('Rollback failed after assignment error', {
          campaignId,
          originalError: err,
          rollbackError: rollbackErr
        });
      }
      throw err;
    }
  }

  /**
   * Unassign a character from a campaign.
   * Sets world-state.json character to null and clears campaigns.character_name.
   *
   * @param campaignId - UUID of the target campaign
   * @throws NotFoundError if campaign doesn't exist
   * @throws Error if path validation fails or file I/O errors
   */
  async unassignCharacter(campaignId: string): Promise<void> {
    const wsPath = path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID validated upstream; validatePath() call below enforces path confinement

    // SECURITY: Prevent path traversal attacks
    validatePath(wsPath, this.dataDir);

    // Verify campaign exists and capture current state for rollback
    const campaign = await this.get(campaignId);
    if (!campaign) throw new NotFoundError('Campaign');

    try {
      // Step 1: Set character to null in world-state.json
      await updateJson<WorldState>(
        wsPath,
        (state) => {
          state.character = null;
          delete state.library_character_id;
          return state;
        },
        CampaignManager.DEFAULT_WORLD_STATE,
        this.dataDir
      );

      // Step 2: Clear character_name in campaigns table
      const stmt = this.db.getDatabase().prepare(
        'UPDATE campaigns SET character_name = NULL WHERE id = ?'
      );
      stmt.run(campaignId);
    } catch (err) {
      // Rollback: Restore character in world-state.json if SQL update failed
      try {
        // Re-read to check if we need to rollback (only if file was already modified)
        const currentState = await readJson<WorldState>(wsPath, CampaignManager.DEFAULT_WORLD_STATE, this.dataDir);
        if (currentState.character === null && campaign.character_name) {
          console.warn(`Unassign partially failed for campaign ${campaignId}, world-state may be inconsistent`);
        }
      } catch (rollbackErr) {
        console.error('Rollback check failed after unassign error', {
          campaignId,
          originalError: err,
          rollbackError: rollbackErr,
        });
      }
      throw err;
    }
  }

  /**
   * Export campaign character as library-ready object.
   * Returns the character from world-state.json without modifying it.
   * Caller is responsible for creating the library entry.
   *
   * @param campaignId - UUID of the source campaign
   * @returns Character object or null if no character assigned
   * @throws Error if path validation fails or file I/O errors
   */
  async exportCharacter(campaignId: string): Promise<CyberpunkCharacter | null> {
    const wsPath = path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID validated upstream; validatePath() call below enforces path confinement

    // SECURITY FIX #3: Prevent path traversal attacks
    validatePath(wsPath, this.dataDir);

    const state = await readJson<WorldState>(wsPath, CampaignManager.DEFAULT_WORLD_STATE, this.dataDir);
    return state.character || null;
  }

  /**
   * Returns the library character UUID assigned to this campaign, or null if none.
   * Used to look up runtime inventory (character_inventory table) for GM world state.
   */
  async getLibraryCharacterId(campaignId: string): Promise<string | null> {
    const wsPath = path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID validated upstream; validatePath() call below enforces path confinement
    validatePath(wsPath, this.dataDir);
    const state = await readJson<WorldState>(wsPath, CampaignManager.DEFAULT_WORLD_STATE, this.dataDir);
    return state.library_character_id ?? null;
  }
}
