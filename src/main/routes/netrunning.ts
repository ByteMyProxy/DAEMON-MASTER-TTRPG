import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { DEFENSE_ORDER_ERROR, NET_RATING_ERROR, NetrunningService, type DefenseTargetInput } from '../services/netrunning/NetrunningService.js';
import { ValidationError } from '../../shared/errors.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import { ICE_ID_RE, isFoeId, isNetRating, isRunnerId } from '../../shared/types/netrun.js';
import { INTERFACE_RANK_MAX, MAX_PROGRAMS, MAX_RUNNER_HARDWARE } from '../../shared/netrunning/rules.js';
import { MODIFIER_LIMITS } from '../../shared/dice/modifiers.js';
import { COMBATANT_LIMITS } from '../../shared/combat/combatants.js';
import { COVER_HP_MAX } from '../../shared/combat/blast.js';
import { asObject, ownValue } from '../../shared/utils/rawObject.js';
import { SHOP_ERRORS } from '../../shared/netrunning/architecturePrice.js';
import { DEFENSE_ID_RE, isDefenseOrder } from '../../shared/netrunning/defenses.js';
import { VIRUS_LIMITS, isFloorAbility, readVirusOffer } from '../../shared/netrunning/abilities.js';
import type { KeyActionType, LootEntryType, LootValueTier, ArchitectureMeta, NetRating } from '../../shared/types/netrun.js';

const SERVER_ROLLS = 'The server rolls this check';

export function createNetrunningRouter(service: NetrunningService): Router {
  const router = Router();

  // Validation helpers
  function validateCampaignId(id: string): void {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      throw new ValidationError('Invalid campaign ID format');
    }
  }

  // #652: a player-reported total, as far as the Interface rank, the dice (1d10, less or plus another one) and the terms can take it.
  const CHECK_TOTAL: readonly [number, number] = [1 + 1 - 10 + MODIFIER_LIMITS.appliedSum[0], INTERFACE_RANK_MAX + 20 + MODIFIER_LIMITS.appliedSum[1]];

  function validateTotal(value: unknown, name: 'playerRoll' | 'targetRoll', [min, max]: readonly [number, number]): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      throw new ValidationError(`${name} must be a whole number between ${min} and ${max}`);
    }
    return value;
  }

  /** #557: while the GM plays the character, the player starts nothing as them; what a GM fence posts and the ways out stay open. */
  async function byPlayer(req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      await service.checkByPlayer(req.params.campaignId);
      next();
    } catch (error) {
      next(error);
    }
  }

  function validateDifficulty(difficulty: unknown): asserts difficulty is NetRating {
    if (!isNetRating(difficulty)) throw new ValidationError(NET_RATING_ERROR);
  }

  function validateString(value: unknown, name: string, maxLength: number): asserts value is string {
    if (typeof value !== 'string' || value.length > maxLength) {
      throw new ValidationError(`${name} must be a string with max ${maxLength} characters`);
    }
  }

  /** The place and owner of an Architecture, known fields only; absent = none. */
  function readArchMeta(raw: unknown): ArchitectureMeta | undefined {
    if (raw === undefined) return undefined;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ValidationError('arch_meta must be an object');
    const given = raw as Record<string, unknown>;
    const meta: ArchitectureMeta = {};
    for (const [field, max] of [['node_name', 100], ['associated_npc', 100], ['location', 200]] as const) {
      const value = given[field];
      if (value === undefined) continue;
      validateString(value, field, max);
      meta[field] = value;
    }
    return meta;
  }

  // POST /generate/:campaignId - Generate architecture
  router.post('/generate/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { difficulty, name, context, floor_count, arch_meta } = req.body;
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
      const floors = await service.generateArchitecture(campaignId, difficulty, name, context, floor_count, undefined, readArchMeta(arch_meta));
      res.json({ floors });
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

  // POST /ice-action/:campaignId - attack or Zap Black ICE or a Demon (the server rolls everything, #565), or Slide past it
  router.post('/ice-action/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { action, programId, programName, iceId, floor, playerRoll } = req.body;
      if (playerRoll !== undefined) throw new ValidationError('The server rolls against Black ICE');
      if (iceId !== undefined && !isFoeId(iceId)) throw new ValidationError('iceId must be a valid ICE id');
      if (action === 'slide') {
        if (floor !== undefined && (!Number.isInteger(floor) || floor < 0)) throw new ValidationError('floor must be a floor index');
        const { netrun, ...result } = await service.slidePastICE(campaignId, { iceId, floor });
        res.json({ result, netrun_state: netrun });
        return;
      }
      if (action !== 'attack' && action !== 'zap') throw new ValidationError('Action must be "attack", "zap" or "slide"');
      if (action === 'attack') {
        if (programId !== undefined) validateString(programId, 'Program id', 20);
        if (programId === undefined || programName !== undefined) validateString(programName, 'Program name', 100);
      }
      const { netrun, ...result } = await service.attackICE(campaignId, action === 'zap' ? 'zap' : { id: programId, name: programName }, iceId);
      res.json({ result, netrun_state: netrun });
    } catch (error) {
      next(error);
    }
  });

  // POST /meat-action/:campaignId - the runner spends the Turn in Meatspace (#562)
  router.post('/meat-action/:campaignId', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      res.json({ state: await service.takeMeatAction(campaignId) });
    } catch (error) {
      next(error);
    }
  });

  // POST /rezz-program and /deactivate-program - switch one Booster, Defender or own Black ICE on, or a running program off (1 NET Action).
  // `iceId` (rezz-program): the enemy own Black ICE is sent at (#578)
  for (const path of ['rezz-program', 'deactivate-program'] as const) {
    router.post(`/${path}/:campaignId`, async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { campaignId } = req.params;
        validateCampaignId(campaignId);
        const { programId, programName, iceId } = req.body;
        if (programId !== undefined) validateString(programId, 'Program id', 20);
        if (programId === undefined || programName !== undefined) validateString(programName, 'Program name', 100);
        const target = { id: programId, name: programName };
        if (path === 'rezz-program' && iceId !== undefined && !isFoeId(iceId)) throw new ValidationError('iceId must be a valid ICE id');
        const result = path === 'rezz-program' ? await service.rezzProgram(campaignId, target, iceId) : await service.deactivateProgram(campaignId, target);
        res.json({ program: result.program, netrun_state: result.netrun });
      } catch (error) {
        next(error);
      }
    });
  }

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

  // POST /buy-architecture/:campaignId - the character buys a NET Architecture (#585): { name, floors, total }
  router.post('/buy-architecture/:campaignId', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { name, floors, total } = req.body;
      validateString(name, 'Name', 100);
      if (!Number.isSafeInteger(total)) throw new ValidationError(SHOP_ERRORS.DESIGN);
      res.status(201).json(await service.buyArchitecture(campaignId, name, floors, total));
    } catch (error) {
      next(error);
    }
  });

  // POST /import/:campaignId - Import GM-authored architecture (floors + optional meta)
  router.post('/import/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);

      const { name, floors, arch_meta, difficulty } = req.body;

      // B6: name must be a non-empty string
      if (typeof name !== 'string' || name.trim().length === 0) {
        throw new ValidationError('Architecture name must be a non-empty string');
      }
      validateString(name, 'Name', 100);

      if (!Array.isArray(floors) || floors.length === 0) {
        throw new ValidationError('floors must be a non-empty array');
      }

      if (difficulty !== undefined) validateDifficulty(difficulty);

      await service.importArchitecture(campaignId, name.trim(), floors, readArchMeta(arch_meta), difficulty);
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

  // POST /jack-in/:campaignId - Jack in to an architecture
  router.post('/jack-in/:campaignId', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { architectureId, deck } = req.body as { architectureId?: unknown; deck?: unknown };
      if (!architectureId || typeof architectureId !== 'string') {
        return res.status(400).json({ error: 'architectureId is required' });
      }
      if (deck !== undefined && (typeof deck !== 'string' || deck.length > 200)) {
        return res.status(400).json({ error: 'deck must be a string (max 200 chars)' });
      }
      const state = await service.jackIn(campaignId, architectureId, deck as string | undefined);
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

  // POST /abilities/scanner/:campaignId - one Scanner check, rolled here: a Meat Action, with or without a run (#572)
  router.post('/abilities/scanner/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { playerRoll, targetRoll } = (req.body ?? {}) as Record<string, unknown>;
      if (playerRoll !== undefined || targetRoll !== undefined) throw new ValidationError('The server rolls a Scanner check');
      res.json(await service.scan(campaignId));
    } catch (error) {
      next(error);
    }
  });

  // POST /password-known/:campaignId - the GM says the runner knows a Password (`password_known` fence, #573)
  router.post('/password-known/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { level, architecture } = (req.body ?? {}) as Record<string, unknown>;
      validateString(level, 'Level', 10);
      if (architecture !== undefined) validateString(architecture, 'Architecture', 100);
      const { architecture: name, state } = await service.passwordKnown(campaignId, level, architecture);
      res.json({ architecture: name, netrun_state: state });
    } catch (error) {
      next(error);
    }
  });

  // POST /netrunner/:campaignId - the GM puts an enemy Netrunner into the run (`netrunner_enters` fence, #579)
  router.post('/netrunner/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { name, interface: rank, hp, programs, hardware, combatantId } = (req.body ?? {}) as Record<string, unknown>;
      validateString(name, 'Name', 100);
      const within = (value: unknown, label: string, max: number): number | undefined => {
        if (value === undefined) return undefined;
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) throw new ValidationError(`${label} must be a whole number between 1 and ${max}`);
        return value;
      };
      const interfaceRank = within(rank, 'interface', INTERFACE_RANK_MAX);
      const hitPoints = within(hp, 'hp', COMBATANT_LIMITS.hpMax[1]);
      if (combatantId !== undefined && !(typeof combatantId === 'string' && isValidUUID(combatantId))) throw new ValidationError('Invalid combatant');
      const names = (value: unknown, label: string, max: number): string[] | undefined => {
        if (value === undefined) return undefined;
        if (!Array.isArray(value) || value.length > max) throw new ValidationError(`${label} must be a list of at most ${max} names`);
        return value.map((n) => { validateString(n, `${label} name`, 100); return n as string; });
      };
      const state = await service.placeRunner(campaignId, {
        name, interface: interfaceRank, hp: hitPoints, programs: names(programs, 'programs', MAX_PROGRAMS), hardware: names(hardware, 'hardware', MAX_RUNNER_HARDWARE), combatantId,
      });
      res.status(201).json({ netrun_state: state });
    } catch (error) {
      next(error);
    }
  });

  // DELETE /netrunner/:campaignId/:runnerId - they jacked out (?safe=false: unsafely), died or were left behind (`netrunner_leaves` fence)
  router.delete('/netrunner/:campaignId/:runnerId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId, runnerId } = req.params;
      validateCampaignId(campaignId);
      if (!isRunnerId(runnerId)) throw new ValidationError('Invalid Netrunner id');
      res.json({ netrun_state: await service.removeRunner(campaignId, runnerId, { safe: req.query.safe !== 'false' }) });
    } catch (error) {
      next(error);
    }
  });

  // POST /virus/offer/:campaignId - the GM's price for a Virus (`virus_offer` fence, #574)
  router.post('/virus/offer/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const offer = readVirusOffer((req.body ?? {}) as Record<string, unknown>);
      if (!offer) throw new ValidationError('Invalid Virus');
      res.json({ netrun_state: await service.offerVirus(campaignId, offer) });
    } catch (error) {
      next(error);
    }
  });

  // POST /virus/work/:campaignId - NET Actions into the Virus; the last one brings the check, rolled here (#574)
  router.post('/virus/work/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { net_actions, playerRoll, targetRoll } = (req.body ?? {}) as Record<string, unknown>;
      if (playerRoll !== undefined || targetRoll !== undefined) throw new ValidationError(SERVER_ROLLS);
      if (net_actions !== undefined && !(Number.isInteger(net_actions) && (net_actions as number) >= 1 && (net_actions as number) <= VIRUS_LIMITS.cost)) {
        throw new ValidationError('net_actions must be a whole number between 1 and 20');
      }
      const { netrun, ...result } = await service.workOnVirus(campaignId, net_actions as number | undefined);
      res.json({ result, netrun_state: netrun });
    } catch (error) {
      next(error);
    }
  });

  // POST /virus/drop/:campaignId - gives up the Virus being worked on
  router.post('/virus/drop/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      res.json({ netrun_state: await service.dropVirus(campaignId) });
    } catch (error) {
      next(error);
    }
  });

  // POST /virus/remove/:campaignId - somebody destroyed one (`virus_removed` fence), with or without a run
  router.post('/virus/remove/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { id, architecture } = (req.body ?? {}) as Record<string, unknown>;
      validateString(id, 'Virus id', 60);
      if (architecture !== undefined) validateString(architecture, 'Architecture', 100);
      const { architecture: name, state } = await service.removeVirus(campaignId, id, architecture);
      res.json({ architecture: name, netrun_state: state });
    } catch (error) {
      next(error);
    }
  });

  // POST /operate-node/:campaignId - one thing attached to a Control Node the runner holds, no roll (#574)
  router.post('/operate-node/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { level, device, order } = (req.body ?? {}) as Record<string, unknown>;
      validateString(level, 'Level', 10);
      if (device !== undefined) validateString(device, 'Device', 200);
      if (order !== undefined && !isDefenseOrder(order)) throw new ValidationError(DEFENSE_ORDER_ERROR);
      res.json({ netrun_state: await service.operateNode(campaignId, level, device, order) });
    } catch (error) {
      next(error);
    }
  });

  // GET /defenses/:campaignId - the Defenses in play, without their DVs (#581)
  router.get('/defenses/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      res.json({ defenses: await service.getDefenses(campaignId) });
    } catch (error) {
      next(error);
    }
  });

  // POST /defense/:campaignId - the GM brings a Defense into play, triggers it, switches it or ties it to its combatant (`defense_state` fence, #581)
  router.post('/defense/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { architecture, defense, triggered, off, combatant, target, targets, dv, weapon, dodge, interpose, perceived, spikes, off_it } = (req.body ?? {}) as Record<string, unknown>;
      validateString(defense, 'Defense', 100);
      if (architecture !== undefined) validateString(architecture, 'Architecture', 100);
      if (combatant !== undefined) validateString(combatant, 'Combatant', 100);
      const flag = (v: unknown): v is boolean | undefined => v === undefined || typeof v === 'boolean';
      if (!flag(triggered) || !flag(off) || !flag(dodge) || !flag(interpose)) throw new ValidationError('triggered, off, dodge and interpose must be true or false');
      if (!flag(perceived) || !flag(spikes)) throw new ValidationError('perceived and spikes must be true or false'); // #584: traps
      // #582: whom a drone attacks, and how
      if (target !== undefined) validateString(target, 'Target', 100);
      // #583: everybody in the area of one that attacks them all, or whom a trap catches; #584: who got off one
      // #773: for a weapon that hits an area an entry can say what somebody does about it
      const there = (v: unknown): (string | DefenseTargetInput)[] | undefined => {
        if (!Array.isArray(v)) return names(v, 'targets');
        names(v.map((t: unknown) => (typeof t === 'string' ? t : ownValue(asObject(t), 'name'))), 'targets');
        return v.map((t: unknown) => {
          if (typeof t === 'string') return t;
          const o = asObject(t);
          const [name, dodge, cover_hp, interpose] = ['name', 'dodge', 'cover_hp', 'interpose'].map((k) => ownValue(o, k) ?? undefined);
          if (!flag(dodge) || !flag(interpose)) throw new ValidationError('dodge and interpose of a target must be true or false');
          if (cover_hp !== undefined && (typeof cover_hp !== 'number' || !Number.isInteger(cover_hp) || cover_hp < 1 || cover_hp > COVER_HP_MAX)) throw new ValidationError(`cover_hp of a target must be an integer from 1 to ${COVER_HP_MAX}`);
          return { name: name as string, ...(dodge === undefined ? {} : { dodge }), ...(cover_hp === undefined ? {} : { cover_hp }), ...(interpose === undefined ? {} : { interpose }) };
        });
      };
      const names = (v: unknown, field: string): string[] | undefined => {
        if (v === undefined) return undefined;
        if (!Array.isArray(v) || v.length < 1 || v.length > COMBATANT_LIMITS.combatants) throw new ValidationError(`${field} must list 1 to ${COMBATANT_LIMITS.combatants} combatants`);
        for (const t of v as unknown[]) {
          validateString(t, 'Target', 100);
          if (t === '') throw new ValidationError('Target must have a name');
        }
        return v as string[];
      };
      if (weapon !== undefined) validateString(weapon, 'Weapon', 100);
      if (dv !== undefined && (typeof dv !== 'number' || !Number.isInteger(dv) || dv < 1 || dv > 30)) throw new ValidationError('dv must be an integer from 1 to 30');
      res.json(await service.setDefense(campaignId, { architecture, defense, triggered, off, combatant, target, targets: there(targets), dv, weapon, dodge, interpose, perceived, spikes, off_it: names(off_it, 'off_it') }));
    } catch (error) {
      next(error);
    }
  });

  // POST /defense-action/:campaignId - a character counters a Defense in Meatspace, or runs a countered one with an Agent (#581)
  router.post('/defense-action/:campaignId', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { architecture, defense, action } = (req.body ?? {}) as Record<string, unknown>;
      validateString(architecture, 'Architecture', 100);
      if (typeof defense !== 'string' || !DEFENSE_ID_RE.test(defense)) throw new ValidationError('Invalid Defense ID format');
      if (action !== 'counter' && !isDefenseOrder(action)) throw new ValidationError('action must be counter, on, off or use');
      res.json(await service.defenseAction(campaignId, architecture, defense, action));
    } catch (error) {
      next(error);
    }
  });

  // POST /abilities/:ability/:campaignId - an Interface Ability, rolled here; `interface_check` is the GM's own check
  router.post('/abilities/:ability/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId, ability } = req.params;
      validateCampaignId(campaignId);
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (ability === 'interface_check') {
        const playerRoll = validateTotal(body.playerRoll, 'playerRoll', CHECK_TOTAL);
        const targetRoll = validateTotal(body.targetRoll, 'targetRoll', CHECK_TOTAL);
        res.json(await service.resolveInterfaceCheck(campaignId, playerRoll, targetRoll));
        return;
      }
      if (!isFloorAbility(ability)) return res.status(400).json({ error: 'Invalid ability' });
      if (body.playerRoll !== undefined || body.targetRoll !== undefined) throw new ValidationError(SERVER_ROLLS);
      const { netrun, ...result } = await service.useAbility(campaignId, ability);
      res.json({ result, netrun_state: netrun });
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

  // POST /restore-programs/:campaignId - what the Backup Drive holds goes back on the deck (a Meat Action, #571)
  router.post('/restore-programs/:campaignId', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      res.json(await service.restorePrograms(campaignId));
    } catch (error) {
      next(error);
    }
  });

  // POST /unlock-deck/:campaignId - one check against somebody else's DNA Lock, rolled here (#571)
  router.post('/unlock-deck/:campaignId', byPlayer, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { campaignId } = req.params;
      validateCampaignId(campaignId);
      const { deck } = req.body as { deck?: unknown };
      if (typeof deck !== 'string' || !isValidUUID(deck)) throw new ValidationError('Invalid cyberdeck ID format');
      res.json(await service.unlockDeck(campaignId, deck));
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
        'camera_bypass', 'file_copy', 'file_modify', 'ice_derezzed', 'ice_bypassed', // the server writes the others itself (#574)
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
      await service.editJournal(req.params.campaignId, (pages) => { pages[pageName] = content; });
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
      await service.editJournal(req.params.campaignId, (pages) => { delete pages[pageName]; });
      res.json({ ok: true });
    } catch (error) { next(error); }
  });

  // TODO SEC-7: Add authentication middleware to protect all netrunning routes

  return router;
}
