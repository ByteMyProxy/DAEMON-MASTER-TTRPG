import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { NetrunningService } from '../services/netrunning/NetrunningService.js';
import { ValidationError } from '../../shared/errors.js';
import { ICE_ID_RE } from '../../shared/types/netrun.js';
import type { KeyActionType, LootEntryType, LootValueTier, ArchitectureMeta } from '../../shared/types/netrun.js';

export function createNetrunningRouter(service: NetrunningService): Router {
  const router = Router();

  // Validation helpers
  function validateCampaignId(id: string): void {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      throw new ValidationError('Invalid campaign ID format');
    }
  }

  function validateDirection(direction: string): asserts direction is 'up' | 'down' {
    if (direction !== 'up' && direction !== 'down') {
      throw new ValidationError('Direction must be "up" or "down"');
    }
  }

  function validateAction(action: string): asserts action is 'attack' | 'defend' | 'slide' | 'damage' {
    if (action !== 'attack' && action !== 'defend' && action !== 'slide' && action !== 'damage') {
      throw new ValidationError('Action must be "attack", "defend", "slide", or "damage"');
    }
  }

  // #652: invented bounds for a player-reported total. A check can fall below 0 (fumble, wound term, penalties).
  const CHECK_TOTAL: readonly [number, number] = [-40, 60];
  const DAMAGE_TOTAL: readonly [number, number] = [1, 100];

  function validateTotal(value: unknown, name: 'playerRoll' | 'targetRoll', [min, max]: readonly [number, number]): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      throw new ValidationError(`${name} must be a whole number between ${min} and ${max}`);
    }
    return value;
  }

  function validateDifficulty(difficulty: unknown): asserts difficulty is number {
    if (typeof difficulty !== 'number' || difficulty < 1 || difficulty > 10 || !Number.isInteger(difficulty)) {
      throw new ValidationError('Difficulty must be an integer between 1 and 10');
    }
  }

  function validateString(value: unknown, name: string, maxLength: number): asserts value is string {
    if (typeof value !== 'string' || value.length > maxLength) {
      throw new ValidationError(`${name} must be a string with max ${maxLength} characters`);
    }
  }

  // POST /generate/:campaignId - Generate architecture
  router.post('/generate/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { difficulty, name, context, floor_count } = req.body;
      validateDifficulty(difficulty);

      if (name !== undefined) {
        validateString(name, 'Name', 100);
      }

      if (context !== undefined) {
        validateString(context, 'Context', 1000);
      }

      if (floor_count !== undefined) {
        if (typeof floor_count !== 'number' || !Number.isInteger(floor_count) || floor_count < 1 || floor_count > 20) {
          throw new ValidationError('floor_count must be an integer between 1 and 20');
        }
      }

      // deepcode ignore PT: campaignId is UUID-validated (line 45), name/context string-validated; validatePath() enforces directory containment in service
      const floors = await service.generateArchitecture(campaignId, difficulty, name, context, floor_count);
      res.json({ floors });
    } catch (error) {
      next(error);
    }
  });

  // POST /dive/:campaignId - Initiate dive
  router.post('/dive/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { architectureName } = req.body;

      if (architectureName !== undefined) {
        validateString(architectureName, 'Architecture name', 100);
        if (architectureName.trim() === '') {
          throw new ValidationError('Architecture name must not be empty');
        }
      }

      // deepcode ignore PT: campaignId is UUID-validated (line 70), architectureName is string-validated (line 75) and regex-validated in service; validatePath() enforces directory containment
      const state = await service.initiateDive(campaignId, architectureName);
      res.json({ state });
    } catch (error) {
      next(error);
    }
  });

  // POST /move/:campaignId - Move floor
  router.post('/move/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { direction } = req.body;
      validateDirection(direction);

      // deepcode ignore PT: campaignId is UUID-validated (line 90), direction is enum-validated; validatePath() enforces directory containment in service
      const state = await service.moveFloor(campaignId, direction);
      res.json({ state });
    } catch (error) {
      next(error);
    }
  });

  // POST /navigate/:campaignId - Player-initiated direct floor navigation (by target index)
  router.post('/navigate/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { targetIndex } = req.body;
      if (typeof targetIndex !== 'number' || !Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex > 20) {
        throw new ValidationError('targetIndex must be an integer between 0 and 20');
      }

      const state = await service.navigateToFloor(campaignId, targetIndex);
      res.json({ state });
    } catch (error) {
      next(error);
    }
  });

  // POST /ice-action/:campaignId - ICE encounter
  router.post('/ice-action/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { action, programName, playerRoll } = req.body;
      validateAction(action);

      if (programName !== undefined) {
        validateString(programName, 'Program name', 100);
      }

      // Absent: the server rolls. Present but invalid: refused, never re-rolled.
      const validatedPlayerRoll = playerRoll === undefined
        ? undefined
        : validateTotal(playerRoll, 'playerRoll', action === 'damage' ? DAMAGE_TOTAL : CHECK_TOTAL);

      // deepcode ignore PT: campaignId is UUID-validated (line 107), action enum-validated, programName string-validated; validatePath() enforces directory containment
      const result = await service.resolveICEEncounter(campaignId, action, programName, validatedPlayerRoll);
      res.json({ result });
    } catch (error) {
      next(error);
    }
  });

  // POST /initiative/:campaignId - Roll initiative against active ICE
  router.post('/initiative/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const playerRoll = validateTotal(req.body.playerRoll, 'playerRoll', CHECK_TOTAL);

      const result = await service.resolveInitiative(campaignId, playerRoll);
      res.json({ result });
    } catch (error) {
      next(error);
    }
  });

  // POST /program/:campaignId - Toggle program
  router.post('/program/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { programName } = req.body;
      validateString(programName, 'Program name', 100);

      // deepcode ignore PT: campaignId is UUID-validated (line 129), programName string-validated; validatePath() enforces directory containment in service
      const program = await service.activateProgram(campaignId, programName);
      res.json({ program });
    } catch (error) {
      next(error);
    }
  });

  // POST /rezz-program/:campaignId - REZ a Booster or Defender program (costs 1 NET action)
  router.post('/rezz-program/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { programName } = req.body;
      validateString(programName, 'Program name', 100);
      const result = await service.rezzProgram(campaignId, programName);
      res.json({ program: result.program, netrun_state: result.netrun });
    } catch (error) {
      next(error);
    }
  });

  // POST /end-dive/:campaignId - End dive
  router.post('/end-dive/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      // deepcode ignore PT: campaignId is UUID-validated (line 145); validatePath() enforces directory containment in service
      const state = await service.endDive(campaignId);
      res.json({ state });
    } catch (error) {
      next(error);
    }
  });

  // GET /status/:campaignId - Current netrun state
  router.get('/status/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      // deepcode ignore PT: campaignId is UUID-validated (line 159); validatePath() enforces directory containment in service
      const state = await service.getNetrunStatus(campaignId);
      res.json({ state });
    } catch (error) {
      next(error);
    }
  });

  // GET /architectures/:campaignId - List saved architectures
  router.get('/architectures/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      // deepcode ignore PT: campaignId is UUID-validated (line 173); validatePath() enforces directory containment in service
      const architectures = await service.listArchitectures(campaignId);
      res.json({ architectures });
    } catch (error) {
      next(error);
    }
  });

  // DELETE /architectures/:campaignId/:name - Delete a saved architecture
  router.delete('/architectures/:campaignId/:name', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId, name } = req.params;
      validateCampaignId(campaignId);
      validateString(name, 'Name', 100);

      // deepcode ignore PT: campaignId is UUID-validated; name string-validated; validatePath() enforces directory containment in service
      await service.deleteArchitecture(campaignId, name);
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  });

  // POST /import/:campaignId - Import GM-authored architecture (floors + optional meta)
  router.post('/import/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { name, floors, arch_meta } = req.body;

      // B6: name must be a non-empty string
      if (typeof name !== 'string' || name.trim().length === 0) {
        throw new ValidationError('Architecture name must be a non-empty string');
      }
      validateString(name, 'Name', 100);

      if (!Array.isArray(floors) || floors.length === 0) {
        throw new ValidationError('floors must be a non-empty array');
      }

      // Validate optional arch_meta fields
      let validatedMeta: ArchitectureMeta | undefined;
      if (arch_meta !== undefined) {
        if (typeof arch_meta !== 'object' || arch_meta === null || Array.isArray(arch_meta)) {
          throw new ValidationError('arch_meta must be an object');
        }
        validatedMeta = {};
        if (arch_meta.node_name !== undefined) {
          validateString(arch_meta.node_name, 'node_name', 100);
          validatedMeta.node_name = arch_meta.node_name;
        }
        if (arch_meta.associated_npc !== undefined) {
          validateString(arch_meta.associated_npc, 'associated_npc', 100);
          validatedMeta.associated_npc = arch_meta.associated_npc;
        }
        if (arch_meta.location !== undefined) {
          validateString(arch_meta.location, 'location', 200);
          validatedMeta.location = arch_meta.location;
        }
      }

      await service.importArchitecture(campaignId, name.trim(), floors, validatedMeta);
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  });

  // POST /turn/end/:campaignId - End turn
  router.post('/turn/end/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const state = await service.endTurn(campaignId);
      res.json({ netrun_state: state });
    } catch (error) {
      next(error);
    }
  });

  // GET /loadout/:campaignId - Get cyberdeck loadout
  router.get('/loadout/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const loadout = await service.getLoadout(campaignId);
      res.json({ loadout });
    } catch (error) {
      next(error);
    }
  });

  // PUT /loadout/:campaignId - Set programs for a specific deck
  router.put('/loadout/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { deck, programs } = req.body as { deck?: unknown; programs?: unknown };
      if (typeof deck !== 'string' || deck.length === 0 || deck.length > 200) {
        return res.status(400).json({ error: 'deck must be a non-empty string (max 200 chars)' });
      }
      if (!Array.isArray(programs) || programs.some((p) => typeof p !== 'string' || p.length > 100)) {
        return res.status(400).json({ error: 'programs must be an array of strings (max 100 chars each)' });
      }
      if (programs.length > 20) {
        return res.status(400).json({ error: 'programs array must not exceed 20 items' });
      }
      const loadout = await service.updateLoadout(campaignId, deck, programs as string[]);
      res.json({ loadout });
    } catch (error) {
      next(error);
    }
  });

  // POST /jack-in/:campaignId - Jack in to an architecture
  router.post('/jack-in/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { architectureId, interfaceRank, deckName } = req.body as { architectureId?: unknown; interfaceRank?: unknown; deckName?: unknown };
      if (!architectureId || typeof architectureId !== 'string') {
        return res.status(400).json({ error: 'architectureId is required' });
      }
      if (!Number.isInteger(interfaceRank) || (interfaceRank as number) < 1 || (interfaceRank as number) > 10) {
        return res.status(400).json({ error: 'interfaceRank must be an integer between 1 and 10' });
      }
      if (deckName !== undefined && (typeof deckName !== 'string' || deckName.length > 200)) {
        return res.status(400).json({ error: 'deckName must be a string (max 200 chars)' });
      }
      const state = await service.jackIn(campaignId, architectureId, interfaceRank as number, deckName as string | undefined);
      res.json({ netrun_state: state });
    } catch (error) {
      next(error);
    }
  });

  // POST /jack-out/:campaignId - Jack out
  router.post('/jack-out/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { safe } = req.body as { safe?: unknown };
      const isSafe = safe === true || safe === 'true';
      const state = isSafe
        ? await service.jackOutSafe(campaignId)
        : await service.jackOutUnsafe(campaignId);
      res.json({ netrun_state: state });
    } catch (error) {
      next(error);
    }
  });

  // POST /abilities/:ability/:campaignId - Resolve interface ability
  router.post('/abilities/:ability/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId, ability } = req.params;
      validateCampaignId(campaignId);
      const VALID_ABILITIES = ['interface_check', 'slide', 'backdoor', 'eye-dee', 'virus', 'zap', 'pathfinder', 'cloak', 'control'] as const;
      if (!VALID_ABILITIES.includes(ability as typeof VALID_ABILITIES[number])) {
        return res.status(400).json({ error: 'Invalid ability' });
      }
      const playerRoll = validateTotal(req.body.playerRoll, 'playerRoll', CHECK_TOTAL);
      const targetRoll = validateTotal(req.body.targetRoll, 'targetRoll', CHECK_TOTAL);
      const result = await service.resolveInterfaceAbility(campaignId, ability, playerRoll, targetRoll);
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  // POST /pursuit/:campaignId - GM-driven pursuit control (encounter_ice fence)
  router.post('/pursuit/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { ice_name, pursuing, ice_id } = req.body as { ice_name?: unknown; pursuing?: unknown; ice_id?: unknown };
      const name = typeof ice_name === 'string' ? ice_name.trim() : '';
      if (!name) {
        return res.status(400).json({ error: 'ice_name must be a non-empty string' });
      }
      // #395: the node-name schema bound (Ajv maxLength counts code points); fixed text, the value is never echoed
      if ([...name].length > 100) {
        return res.status(400).json({ error: 'ice_name must be at most 100 characters' });
      }
      if (typeof pursuing !== 'boolean') {
        return res.status(400).json({ error: 'pursuing must be a boolean' });
      }
      // Optional node target (#369); fixed text, the value is never echoed
      if (ice_id !== undefined && (typeof ice_id !== 'string' || !ICE_ID_RE.test(ice_id))) {
        return res.status(400).json({ error: 'ice_id must be a valid ICE id' });
      }
      const state = await service.updatePursuit(campaignId, name, pursuing, ice_id);
      res.json({ netrun_state: state });
    } catch (error) {
      next(error);
    }
  });

  // POST /extinguish-fire/:campaignId - Extinguish cyberdeck fire (costs full turn)
  router.post('/extinguish-fire/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const state = await service.extinguishFire(campaignId);
      res.json({ state });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/netrunning/:campaignId/dive-log -- append a KeyAction to current_dive_log
  router.post('/:campaignId/dive-log', async (req: Request, res: Response, next: NextFunction) => {
    try {
      validateCampaignId(req.params.campaignId);
      const body = req.body as Record<string, unknown>;
      const VALID_KEY_ACTION_TYPES = new Set<string>([
        'camera_bypass', 'file_copy', 'file_modify', 'control_triggered',
        'virus_planted', 'cloak_roll', 'backdoor_created',
        'ice_derezzed', 'ice_bypassed', 'eye_dee_used', 'pathfinder_used',
      ]);
      if (typeof body['type'] !== 'string' || !VALID_KEY_ACTION_TYPES.has(body['type'])) {
        throw new ValidationError('Invalid key action type');
      }
      // Strip control characters from detail to prevent prompt injection
      const rawDetail = String(body['detail'] ?? '').slice(0, 500);
      const detail = rawDetail.replace(/[\x00-\x1f\x7f]/g, '');
      const rawTurnDl = Number(body['turn'] ?? 0);
      const entry = {
        type: body['type'] as KeyActionType,
        floor: String(body['floor'] ?? ''),
        turn: Number.isFinite(rawTurnDl) && rawTurnDl >= 0 ? Math.trunc(rawTurnDl) : 0,
        detail,
        success: Boolean(body['success']),
        ...(typeof body['dv'] === 'number' && Number.isFinite(body['dv'])
          && body['dv'] >= 0 && (body['dv'] as number) <= 30
          ? { dv: body['dv'] as number } : {}),
      };
      const state = await service.addDiveLogEntry(req.params.campaignId, entry);
      res.json({ ok: true, current_dive_log_length: state.current_dive_log.length });
    } catch (error) { next(error); }
  });

  // POST /:campaignId/loot-log -- append a LootEntry to current_loot_log
  router.post('/:campaignId/loot-log', async (req: Request, res: Response, next: NextFunction) => {
    try {
      validateCampaignId(req.params.campaignId);
      const body = req.body as Record<string, unknown>;
      const VALID_LOOT_TYPES = new Set<string>(['data_file', 'credentials', 'program', 'access_key']);
      const VALID_VALUE_TIERS = new Set<string | null>(['street', 'fixer', 'corpo', 'critical', null]);
      if (typeof body['type'] !== 'string' || !VALID_LOOT_TYPES.has(body['type'])) {
        throw new ValidationError('Invalid loot entry type');
      }
      const rawTarget  = String(body['target']  ?? '').slice(0, 200);
      const rawSummary = String(body['summary'] ?? '').slice(0, 500);
      const valueTier  = body['value_tier'] === null || body['value_tier'] === undefined
        ? null
        : String(body['value_tier']);
      if (!VALID_VALUE_TIERS.has(valueTier)) throw new ValidationError('Invalid value_tier');
      const rawTurn = Number(body['turn'] ?? 0);
      const entry = {
        turn:       Number.isFinite(rawTurn) && rawTurn >= 0 ? Math.trunc(rawTurn) : 0,
        floor:      String(body['floor'] ?? '').slice(0, 10),
        type:       body['type'] as LootEntryType,
        target:     rawTarget.replace(/[\x00-\x1f\x7f]/g, ''),
        summary:    rawSummary.replace(/[\x00-\x1f\x7f]/g, ''),
        value_tier: valueTier as LootValueTier | null,
        hot:        Boolean(body['hot']),
      };
      const state = await service.addLootEntry(req.params.campaignId, entry);
      res.json({ ok: true, current_loot_log_length: state.current_loot_log.length });
    } catch (error) { next(error); }
  });

  // GET /:campaignId/architecture/:name/file - Load full ArchitectureFile (floors + dive_logs + player_notes)
  router.get('/:campaignId/architecture/:name/file', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId, name } = req.params;
      validateCampaignId(campaignId);
      // deepcode ignore PT: campaignId UUID-validated; name regex-validated in service; validatePath() enforces containment
      const archFile = await service.loadArchitectureFile(campaignId, name);
      if (!archFile) return res.status(404).json({ error: 'Architecture not found' });
      res.json(archFile);
    } catch (error) { next(error); }
  });

  // PATCH /:campaignId/architecture/:name/notes - Update player notes for an architecture
  router.patch('/:campaignId/architecture/:name/notes', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId, name } = req.params;
      validateCampaignId(campaignId);
      const body = req.body as Record<string, unknown>;
      const notes = typeof body['notes'] === 'string' ? body['notes'].slice(0, 10000) : '';
      // deepcode ignore PT: campaignId UUID-validated; name regex-validated in service; validatePath() enforces containment
      await service.updateArchitectureNotes(campaignId, name, notes);
      res.json({ ok: true });
    } catch (error) { next(error); }
  });

  // GET /:campaignId/architectures-meta - List all architectures with dive metadata
  router.get('/:campaignId/architectures-meta', async (req: Request, res: Response, next: NextFunction) => {
    try {
      validateCampaignId(req.params.campaignId);
      // deepcode ignore PT: campaignId UUID-validated; validatePath() enforces containment in service
      const list = await service.listArchitecturesWithMeta(req.params.campaignId);
      res.json({ architectures: list });
    } catch (error) { next(error); }
  });

  // GET /:campaignId/journal - Load all journal pages
  router.get('/:campaignId/journal', async (req: Request, res: Response, next: NextFunction) => {
    try {
      validateCampaignId(req.params.campaignId);
      const pages = await service.loadJournal(req.params.campaignId);
      res.json({ pages });
    } catch (error) { next(error); }
  });

  // PATCH /:campaignId/journal/:pageName - Upsert a journal page
  router.patch('/:campaignId/journal/:pageName', async (req: Request, res: Response, next: NextFunction) => {
    try {
      validateCampaignId(req.params.campaignId);
      const { pageName } = req.params;
      const PAGE_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,99}$/;
      const FORBIDDEN_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
      if (!PAGE_NAME_REGEX.test(pageName) || FORBIDDEN_NAMES.has(pageName)) {
        throw new ValidationError('Invalid page name');
      }
      const body = req.body as Record<string, unknown>;
      const content = typeof body['content'] === 'string' ? body['content'].slice(0, 50000) : '';
      const pages = await service.loadJournal(req.params.campaignId);
      pages[pageName] = content;
      await service.saveJournal(req.params.campaignId, pages);
      res.json({ ok: true });
    } catch (error) { next(error); }
  });

  // DELETE /:campaignId/journal/:pageName - Delete a journal page
  router.delete('/:campaignId/journal/:pageName', async (req: Request, res: Response, next: NextFunction) => {
    try {
      validateCampaignId(req.params.campaignId);
      const { pageName } = req.params;
      const PAGE_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,99}$/;
      const FORBIDDEN_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
      if (!PAGE_NAME_REGEX.test(pageName) || FORBIDDEN_NAMES.has(pageName)) {
        throw new ValidationError('Invalid page name');
      }
      const pages = await service.loadJournal(req.params.campaignId);
      delete pages[pageName];
      await service.saveJournal(req.params.campaignId, pages);
      res.json({ ok: true });
    } catch (error) { next(error); }
  });

  // TODO SEC-7: Add authentication middleware to protect all netrunning routes

  return router;
}
