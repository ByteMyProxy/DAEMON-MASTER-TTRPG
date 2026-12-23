/**
 * #486: the starting kit of a guided character in the wizard. Weapons, armor and outfit are derived from the choices
 * (`withKit`), so the state's own lists hold bought items only; the cyberware is placed in the build (`placeKitCyberware`),
 * because bought options go into it.
 */
import {
  getAmmunition, getArmor, getCyberware, getFashion, getGear, getNetrunnerPrograms, getRoleTemplates, getWeapons,
} from '@shared/data/GameDataLoader';
import { cachedCyberwareLookup, limbKindOf, type CyberwareLookup } from '@shared/data/cyberwareInstall';
import {
  emptyKitChoices, KIT_PARTS, KIT_UNPICKED, kitItems, kitPicks, roleKit, type KitChoices, type KitItem, type RoleKit,
} from '@shared/data/roleKits';
import { CREATION_AMMO_CATEGORY } from '@shared/data/creationPurchases';
import { isPatronInstall } from '@shared/data/patron';
import { isShield } from '@shared/data/shields';
import type { CharacterArmor, CharacterCyberware, GearItem } from '@shared/types/character';
import type { Cyberware } from '@shared/types/gamedata';
import { parseDiceExpression } from './diceUtils';
import { programSlots } from './slotCount';
import { activeGuidedMethod, type WizardState } from './wizardState';

/** A cyberware entry of the build that came with the kit. The mark stays in the wizard (`savedCyberware`). */
export type WizardCyberware = CharacterCyberware & { fromKit?: true };

export const isKitPiece = (c: string | CharacterCyberware): boolean => typeof c !== 'string' && (c as WizardCyberware).fromKit === true;

/** The cyberware as saved: without the wizard's kit mark. */
export function savedCyberware(cyberware: WizardState['character']['cyberware']): WizardState['character']['cyberware'] {
  return cyberware?.map((c) => {
    if (typeof c === 'string') return c;
    const { fromKit: _kit, ...rest } = c as WizardCyberware;
    return rest;
  });
}

/** The last kit read; a hydrate replaces the snapshot's arrays, so a new snapshot reads the kit again. */
let lastKit: { weapons: unknown; role: unknown; kit: RoleKit | undefined } | undefined;

/** The kit of a guided character's role; undefined for the Complete Package, in edit mode, or when the catalog lacks it. */
export function wizardKit(state: Pick<WizardState, 'character' | 'editing'>): RoleKit | undefined {
  const { role } = state.character;
  if (!activeGuidedMethod(state) || !role) return undefined;
  const weapons = getWeapons();
  if (lastKit?.weapons !== weapons || lastKit.role !== role) {
    lastKit = {
      weapons, role,
      kit: roleKit(getRoleTemplates(), role, {
        weapons, armor: getArmor(), cyberware: getCyberware(), gear: getGear(), fashion: getFashion(),
        programs: getNetrunnerPrograms(), ammunition: getAmmunition(),
      }),
    };
  }
  return lastKit.kit;
}

/** The choices made for a kit; an entry without a usable choice is open. */
function choicesFor(kit: RoleKit, made: KitChoices | undefined): KitChoices {
  const choices = emptyKitChoices(kit);
  for (const part of KIT_PARTS) {
    const picks = kitPicks(kit, part);
    choices[part] = picks.map((options, i) => {
      const at = made?.[part].length === picks.length ? made[part][i] : KIT_UNPICKED;
      return at < options.length ? at : KIT_UNPICKED;
    });
  }
  return choices;
}

/** Every kit item chosen so far. */
export function chosenKitItems(state: WizardState): KitItem[] {
  const kit = wizardKit(state);
  if (!kit) return [];
  const choices = choicesFor(kit, state.character.kit_choices);
  return KIT_PARTS.flatMap((part) => kitItems(kit, choices, part));
}

/** Pick-one entries still open. */
export function openKitChoices(state: WizardState): number {
  const kit = wizardKit(state);
  if (!kit) return 0;
  const choices = choicesFor(kit, state.character.kit_choices);
  return KIT_PARTS.reduce((n, part) => n + choices[part].filter((c) => c === KIT_UNPICKED).length, 0);
}

const byName = <T extends { name: string }>(rows: readonly T[], name: string): T | undefined => rows.find((r) => r.name === name);
const copies = <T>(item: KitItem, entry: T): T[] => Array.from({ length: item.quantity }, () => entry);

/** The state with the chosen weapons, armor and outfit of the kit in its lists, before the bought items. */
export function withKit(state: WizardState): WizardState {
  const items = chosenKitItems(state);
  if (items.length === 0) return state;
  const weapons: NonNullable<WizardState['character']['weapons']> = [];
  const gear: GearItem[] = [];
  const fashionItems: WizardState['fashionItems'] = [];
  const programSelections: WizardState['programSelections'] = [];
  const armorSelections = { ...state.armorSelections };
  const bought = state.character.armor as CharacterArmor | undefined;
  const sp = { head: bought?.head_sp ?? { current: 0, max: 0 }, body: bought?.body_sp ?? { current: 0, max: 0 } };

  for (const item of items) {
    switch (item.category) {
      case 'weapons': {
        const row = byName(getWeapons(), item.name);
        weapons.push(...copies(item, { name: item.name, type: row?.type ?? 'melee', damage: row?.damage ?? '', ammo: row?.magazine, equipped: true }));
        break;
      }
      case 'armor': {
        const row = byName(getArmor(), item.name);
        const slot = row && isShield(row) ? 'shield' : item.slot;
        // Bought armor is the worn piece; the kit's then goes into the gear.
        if (slot && !armorSelections[slot]) {
          armorSelections[slot] = item.name;
          if (slot !== 'shield') sp[slot] = { current: row?.sp ?? 0, max: row?.sp ?? 0 };
        } else gear.push({ name: item.name, cost: row?.cost ?? 0, category: 'Armor', quantity: item.quantity });
        break;
      }
      case 'ammunition':
        gear.push({
          name: item.name, cost: byName(getAmmunition(), item.name)?.cost ?? 0, category: CREATION_AMMO_CATEGORY,
          quantity: item.quantity, ammo_type: item.ammo_type,
        });
        break;
      case 'gear':
        gear.push({ name: item.name, cost: byName(getGear(), item.name)?.cost ?? 0, category: 'Gear', quantity: item.quantity });
        break;
      case 'fashion':
        fashionItems.push(...copies(item, { name: item.name, cost: byName(getFashion(), item.name)?.cost ?? 0 }));
        break;
      case 'programs': {
        const row = byName(getNetrunnerPrograms(), item.name);
        programSelections.push(...copies(item, {
          name: item.name, cost: row?.cost ?? 0, type: row?.type ?? 'unknown', slot_cost: row ? programSlots(row) : 1,
        }));
        break;
      }
      case 'cyberware': // placed in the build already
        break;
    }
  }
  const { head, body, shield } = armorSelections;
  return {
    ...state,
    armorSelections,
    fashionItems: [...fashionItems, ...state.fashionItems],
    programSelections: [...programSelections, ...state.programSelections],
    character: {
      ...state.character,
      weapons: [...weapons, ...(state.character.weapons ?? [])],
      gear: [...gear, ...(state.character.gear ?? [])],
      armor: head || body || shield
        ? { head_sp: sp.head, body_sp: sp.body, head_name: head, body_name: body, shield_name: shield }
        : undefined,
    },
  };
}

/** The `installed_in` key a foundation gives its options. */
const hostKey = (c: CharacterCyberware): string => (c.location ? `${c.name}:${c.location}` : c.name);
/** Foundations worn on a side: eyes and limbs. */
const isSided = (row: Cyberware): boolean =>
  !!row.foundational && (row.type === 'cyberoptics' || limbKindOf(row.name) !== undefined || (row.max_per_character ?? 0) >= 2);

/** The chosen kit cyberware as installed: foundations first, sided pieces on the right (then the left), options in their host. */
function kitPieces(state: WizardState, others: readonly CharacterCyberware[], lookup: CyberwareLookup): WizardCyberware[] {
  const items = chosenKitItems(state).filter((i) => i.category === 'cyberware')
    .flatMap((i) => { const row = byName(getCyberware(), i.name); return row ? copies(i, row) : []; });
  const pieces: WizardCyberware[] = [];
  const all = (): CharacterCyberware[] => [...pieces, ...others];
  for (const row of [...items.filter((r) => r.foundational), ...items.filter((r) => !r.foundational)]) {
    const piece: WizardCyberware = {
      name: row.name, type: row.type, humanity_cost: parseDiceExpression(row.humanity_loss).preset, active: true, fromKit: true,
    };
    const rules = lookup(row.name);
    if (isSided(row)) {
      piece.location = pieces.some((p) => p.name === row.name && p.location === 'right') ? 'left' : 'right';
    } else if (rules?.natural_limb) {
      const kind = rules.natural_limb;
      const limb = all().find((c) => limbKindOf(c.name) === kind && c.location === 'right');
      const key = limb ? hostKey(limb) : `natural-${kind}:right`;
      piece.installed_in = !limb && pieces.some((p) => p.installed_in === key) ? `natural-${kind}:left` : key;
    } else {
      const host = all().find((c) => rules?.hosts?.some((h) => h === c.name) && !pieces.some((p) => p.name === row.name && p.installed_in === hostKey(c)));
      if (host) piece.installed_in = hostKey(host);
    }
    pieces.push(piece);
  }
  return pieces;
}

const samePlace = (a: CharacterCyberware, b: CharacterCyberware): boolean =>
  a.name === b.name && a.location === b.location && a.installed_in === b.installed_in;

/**
 * Replaces the kit's cyberware in the build. Bought pieces stay, except a copy of a kit piece in the same place and
 * everything whose host went with the old kit (#704: at any depth, a chip goes with its socket).
 */
function placeKitCyberware(state: WizardState): WizardState {
  const current = (state.character.cyberware ?? []) as (string | WizardCyberware)[];
  // A patron's Neural Link stays when it had come with the old kit (#483).
  const bought = (savedCyberware(current.filter((c) => !isKitPiece(c)
    || (state.character.patron !== undefined && isPatronInstall((c as WizardCyberware).name)))) ?? []) as (string | CharacterCyberware)[];
  const entries = bought.filter((c): c is CharacterCyberware => typeof c !== 'string');
  const pieces = kitPieces(state, entries, cachedCyberwareLookup(getCyberware()));
  let kept = bought.filter((c) => typeof c === 'string' || !pieces.some((p) => samePlace(p, c)));
  for (let before = -1; before !== kept.length;) {
    before = kept.length;
    const hosts = new Set([...pieces, ...kept].flatMap((c) => (typeof c === 'string' ? [] : [hostKey(c)])));
    kept = kept.filter((c) => typeof c === 'string' || !c.installed_in || c.installed_in.startsWith('natural-') || hosts.has(c.installed_in));
  }
  return {
    ...state,
    character: {
      ...state.character,
      cyberware: [...pieces, ...kept],
    },
  };
}

/** Reads the kit of the current role: `keep` holds the choices that still fit, else every pick is open again. */
export function syncKit(state: WizardState, keep: boolean): WizardState {
  if (state.editing) return state;
  const kit = wizardKit(state);
  const kit_choices = kit && choicesFor(kit, keep ? state.character.kit_choices : undefined);
  if (!kit && !(state.character.cyberware ?? []).some(isKitPiece)) {
    return state.character.kit_choices ? { ...state, character: { ...state.character, kit_choices } } : state;
  }
  return placeKitCyberware({ ...state, character: { ...state.character, kit_choices } });
}
