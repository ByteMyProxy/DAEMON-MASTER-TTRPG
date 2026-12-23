/**
 * #486: the starting kit of a role for the guided creation methods (Core Rulebook PDF p.99 weapons and armor, p.104
 * outfit, p.118 cyberware). The import stores the printed cell text (`role-templates`, kinds `kit-*`); this module reads
 * it against the catalog when it is used. Pure and Ajv-free, shared by the wizard and the server.
 *
 * The printed cells run their items together: `or` joins the item before and the item after into one pick-one entry,
 * `xN` counts the item before. Weapons, armor and cyberware must read completely, else the role has no kit; an outfit
 * item the catalog lacks keeps its printed name (seeded unpriced). Nothing is guessed (#252).
 */
import { ammoRoundsPerPurchase, type AmmoType } from './ammoUnit.js';
import { fashionSlotKey } from './fashion.js';
import { isShield } from './shields.js';
import { humanityLossAverage } from '../rules/humanity.js';
import { CHECKOUT_MAX_QUANTITY } from '../schemas/checkoutLimits.js';
import type {
  Ammunition, Armor, Cyberware, Fashion, Gear, NetrunnerProgram, RoleTemplate, Weapon,
} from '../types/gamedata.js';

export const KIT_PARTS = ['weapons', 'outfit', 'cyberware'] as const;
export type KitPart = (typeof KIT_PARTS)[number];

/** Index of the chosen option for each pick-one entry of a part, in printed order. */
export type KitChoices = Record<KitPart, number[]>;

export interface KitItem {
  category: 'weapons' | 'armor' | 'cyberware' | 'gear' | 'fashion' | 'programs' | 'ammunition';
  /** Catalog name; the printed name for an outfit item the catalog lacks. */
  name: string;
  /** Purchases, as the shop counts them (ammunition: lots). */
  quantity: number;
  ammo_type?: AmmoType;
  /** Printed text of an ammunition entry: it names the weapon, which the catalog row does not. */
  label?: string;
  /** Worn location of a head or body armor piece. */
  slot?: 'head' | 'body';
}

/** The options of one kit entry; one option means there is nothing to pick. */
export type KitEntry = readonly KitItem[];
export type RoleKit = Record<KitPart, readonly KitEntry[]>;

export interface KitCatalog {
  weapons: readonly Weapon[];
  armor: readonly Armor[];
  cyberware: readonly Cyberware[];
  gear: readonly Gear[];
  fashion: readonly Fashion[];
  programs: readonly NetrunnerProgram[];
  ammunition: readonly Ammunition[];
}

/** Longest catalog name tried, in words. */
const MAX_NAME_WORDS = 8;
const COUNT_RE = /^x(\d{1,3})$/i;
const SP_RE = /^\(SP(\d{1,2})\)$/i;
const DECK_SLOTS_RE = /^\((\d{1,2})slots?\)$/i;

/** Names meet on their letters and digits: `Tech Hair` / `Techhair`, `Radio Scanner/Music Player`. */
const key = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '');
const wordKeys = (text: string): string[] => text.split(/[\s/]+/).map(key).filter((w) => w !== '');

function index<T extends { name: string }>(rows: readonly T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const r of rows) {
    const k = key(r.name);
    if (k !== '' && !map.has(k)) map.set(k, r);
  }
  return map;
}

/** Whether every word of `part` starts a word of `whole`, in order (`Pocket Amp` in `Pocket Amplifier`). */
function abbreviates(part: readonly string[], whole: readonly string[]): boolean {
  let at = 0;
  for (const w of whole) if (at < part.length && w.startsWith(part[at])) at++;
  return part.length > 0 && at === part.length;
}

/** The one row a shortened name can mean; undefined when none or several fit. */
function byAbbreviation<T extends { name: string }>(rows: readonly T[], words: readonly string[]): T | undefined {
  const wanted = words.map(key).filter((w) => w !== '');
  const fits = rows.filter((r) => abbreviates(wanted, wordKeys(r.name)));
  return fits.length === 1 ? fits[0] : undefined;
}

/** The type an ammunition entry means by its weapon or round words. */
function ammoTypeOf(words: readonly string[]): AmmoType | undefined {
  const has = (...names: string[]): boolean => words.some((w) => names.includes(key(w)));
  if (has('grenade')) return 'grenade';
  if (has('rocket')) return 'rocket';
  if (has('arrow', 'arrows')) return 'arrow';
  if (has('slug', 'slugs')) return 'slug';
  if (has('shell', 'shells')) return 'shell';
  return has('pistol', 'rifle', 'smg') ? 'bullet' : undefined;
}

/** What was read at a position: the items and the number of words they took. */
type Read = { items: KitItem[]; length: number };

class CellReader {
  private readonly entries: KitItem[][] = [];
  /** Words no catalog name starts at, waiting for the next item, `or` or count. */
  private gap: string[] = [];
  private last: KitItem | undefined;
  /** An item (not a count or `or`) ended right before the gap. */
  private touching = false;
  private joinNext = false;
  private counted = false;
  private program = false;

  constructor(private readonly part: KitPart, private readonly catalog: KitCatalog) {}

  read(text: string): KitItem[][] | undefined {
    const words = text.split(/\s+/).map((w) => w.replace(/,$/, '')).filter((w) => w !== '');
    const at = this.reader();
    for (let i = 0; i < words.length;) {
      const word = words[i];
      const count = COUNT_RE.exec(word);
      if (count) {
        if (!this.closeGap() || !this.last || this.counted || this.joinNext) return undefined;
        this.last.quantity = Number(count[1]);
        this.counted = true;
        this.touching = false;
        i++;
      } else if (word.toLowerCase() === 'or') {
        if (!this.closeGap() || !this.last || this.joinNext) return undefined;
        this.joinNext = true;
        this.touching = false;
        i++;
      } else if (this.part === 'outfit' && word.toLowerCase() === 'program:') {
        if (!this.closeGap()) return undefined;
        this.program = true;
        i++;
      } else {
        const found = at(words, i);
        if (found === null) return undefined;
        if (!found) { this.gap.push(word); i++; continue; }
        if (!this.closeGap()) return undefined;
        for (const item of found.items) this.add(item);
        i += found.length;
      }
    }
    if (!this.closeGap() || this.joinNext || this.entries.length === 0) return undefined;
    const counts = this.entries.flat().map((item) => item.quantity);
    return counts.every((n) => n >= 1 && n <= CHECKOUT_MAX_QUANTITY) ? this.entries : undefined;
  }

  private add(item: KitItem): void {
    if (this.joinNext) this.entries[this.entries.length - 1].push(item);
    else {
      this.entries.push([item]);
      if (item.category !== 'programs') this.program = false;
    }
    this.joinNext = false;
    this.last = item;
    this.counted = item.category === 'ammunition' && item.ammo_type !== 'grenade';
    this.touching = true;
  }

  /** Turns the waiting words into an item; false when they cannot be read. */
  private closeGap(): boolean {
    if (this.gap.length === 0) return true;
    const words = this.gap;
    this.gap = [];
    if (this.part === 'cyberware') {
      // A word of the item's own printed text after its name (`<Name> Speedware`) is not another item.
      const row = this.touching ? this.catalog.cyberware.find((c) => c.name === this.last?.name) : undefined;
      const own = new Set(row ? wordKeys(`${row.description ?? ''} ${row.name}`) : []);
      if (row && words.every((w) => own.has(key(w)))) return true;
    }
    const lists: [KitItem['category'], readonly { name: string }[]][] = this.part === 'outfit'
      ? [...(this.program ? [['programs', this.catalog.programs] as [KitItem['category'], readonly { name: string }[]]] : []), ['gear', this.catalog.gear]]
      : this.part === 'weapons' ? [['weapons', this.catalog.weapons]] : [['cyberware', this.catalog.cyberware]];
    for (const [category, rows] of lists) {
      const row = byAbbreviation(rows, words);
      if (row) { this.add({ category, name: row.name, quantity: 1 }); return true; }
    }
    if (this.part !== 'outfit' || this.program) return false;
    this.add({ category: 'gear', name: words.join(' '), quantity: 1 });
    return true;
  }

  /**
   * Reads the item that starts at a word: undefined when no catalog name starts there, null when one does but its printed
   * details do not fit the catalog.
   */
  private reader(): (words: readonly string[], i: number) => Read | undefined | null {
    const { catalog, part } = this;
    const longest = <T,>(map: ReadonlyMap<string, T>, words: readonly string[], i: number): { row: T; length: number } | undefined => {
      let best: { row: T; length: number } | undefined;
      let joined = '';
      for (let n = 1; n <= MAX_NAME_WORDS && i + n <= words.length; n++) {
        const w = words[i + n - 1];
        if (w.toLowerCase() === 'or' || COUNT_RE.test(w)) break;
        joined += key(w);
        const row = map.get(joined);
        if (row !== undefined) best = { row, length: n };
      }
      return best;
    };
    const plain = (category: KitItem['category'], map: ReadonlyMap<string, { name: string }>) =>
      (words: readonly string[], i: number): Read | undefined => {
        const hit = longest(map, words, i);
        return hit && { items: [{ category, name: hit.row.name, quantity: 1 }], length: hit.length };
      };

    if (part === 'cyberware') return plain('cyberware', index(catalog.cyberware));

    if (part === 'weapons') {
      const armor = index(catalog.armor);
      const ammunition = index(catalog.ammunition);
      const weapon = plain('weapons', index(catalog.weapons));
      return (words, i) => {
        const ammo = ammunition.get(`${key(words[i])}ammunition`) as (Ammunition & Record<string, unknown>) | undefined;
        if (ammo) {
          if (key(words[i + 1] ?? '') === 'grenade') {
            return ammoRoundsPerPurchase(ammo, 'grenade') === 1
              ? { items: [{ category: 'ammunition', name: ammo.name, quantity: 1, ammo_type: 'grenade' }], length: 2 } : null;
          }
          const end = words.slice(i + 1, i + MAX_NAME_WORDS).findIndex((w) => key(w) === 'ammunition');
          if (end !== -1) {
            const type = ammoTypeOf(words.slice(i + 1, i + 1 + end));
            const rounds = Number(COUNT_RE.exec(words[i + end + 2] ?? '')?.[1]);
            const unit = ammoRoundsPerPurchase(ammo, type);
            if (!type || unit === null || !Number.isInteger(rounds / unit)) return null;
            return { items: [{ category: 'ammunition', name: ammo.name, quantity: rounds / unit, ammo_type: type, label: words.slice(i, i + end + 3).join(' ') }], length: end + 3 };
          }
        }
        const piece = longest(armor, words, i);
        if (piece) {
          let { length } = piece;
          const where = key(words[i + length] ?? '');
          const slot = (where === 'head' || where === 'body') && key(words[i + length + 1] ?? '') === 'armor' ? where : undefined;
          if (slot) length += 2;
          const sp = SP_RE.exec(words[i + length] ?? '');
          if (sp) length++;
          if (sp && Number(sp[1]) !== piece.row.sp) return null;
          return { items: [{ category: 'armor', name: piece.row.name, quantity: 1, ...(slot ? { slot } : {}) }], length };
        }
        return weapon(words, i);
      };
    }

    const styles = new Map<string, Fashion[]>();
    for (const f of catalog.fashion) {
      const k = key(f.style ?? '');
      if (k === '') continue;
      const rows = styles.get(k);
      if (rows) rows.push(f);
      else styles.set(k, [f]);
    }
    const programs = plain('programs', index(catalog.programs));
    const gear = plain('gear', index(catalog.gear));
    const slotOf = (rows: readonly Fashion[], text: string): Fashion | undefined => {
      const k = fashionSlotKey(text);
      return k.length < 3 ? undefined
        : rows.find((r) => fashionSlotKey(r.category ?? '') === k) ?? rows.find((r) => fashionSlotKey(r.category ?? '').startsWith(k));
    };
    return (words, i) => {
      // `<Style>: <Slot> [xN], <Slot> [xN] ...`
      const style = longest(styles, words, i);
      if (style) {
        const items: KitItem[] = [];
        let at = i + style.length;
        for (;;) {
          const two = at + 1 < words.length ? slotOf(style.row, `${words[at]}${words[at + 1]}`) : undefined;
          const row = two ?? (at < words.length ? slotOf(style.row, words[at]) : undefined);
          if (!row) break;
          at += two ? 2 : 1;
          const count = COUNT_RE.exec(words[at] ?? '');
          if (count) at++;
          items.push({ category: 'fashion', name: row.name, quantity: count ? Number(count[1]) : 1 });
        }
        if (items.length > 0) return { items, length: at - i };
      }
      const slots = key(words[i]) === 'cyberdeck' ? DECK_SLOTS_RE.exec(`${words[i + 1] ?? ''}${words[i + 2] ?? ''}`) : null;
      if (slots) {
        const decks = catalog.programs.filter((p) => p.type === 'cyberdeck' && p.slots === Number(slots[1]));
        return decks.length === 1 ? { items: [{ category: 'programs', name: decks[0].name, quantity: 1 }], length: 3 } : null;
      }
      return (this.program ? programs(words, i) : undefined) ?? gear(words, i);
    };
  }
}

/** An armor piece printed without a location goes to the one location the rest leaves empty; false when that is unclear. */
function placeArmor(entries: readonly KitItem[][], armor: readonly Armor[]): boolean {
  const shields = new Set(armor.filter((a) => isShield(a)).map((a) => a.name));
  const worn = entries.filter((e) => e.some((o) => o.category === 'armor' && !shields.has(o.name)));
  if (worn.some((e) => e.length > 1)) return false;
  const pieces = worn.flat();
  const open = (['head', 'body'] as const).filter((s) => !pieces.some((p) => p.slot === s));
  const loose = pieces.filter((p) => p.slot === undefined);
  if (loose.length === 0) return true;
  if (loose.length > 1 || open.length !== 1) return false;
  [loose[0].slot] = open;
  return true;
}

/** Whether every choice of cyberware costs the Humanity the book prints for the role. */
function lossMatches(entries: readonly KitEntry[], cyberware: readonly Cyberware[], printed: number): boolean {
  let total = 0;
  for (const options of entries) {
    const losses = options.map((o) => {
      const loss = humanityLossAverage(cyberware.find((c) => c.name === o.name)?.humanity_loss);
      return loss === null ? null : loss * o.quantity;
    });
    const [first] = losses;
    if (first === null || losses.some((l) => l !== first)) return false;
    total += first;
  }
  return total === printed;
}

/** The kit of a role; undefined when a table is missing from the catalog or cannot be read completely. */
export function roleKit(rows: readonly RoleTemplate[], role: unknown, catalog: KitCatalog): RoleKit | undefined {
  const kit: Partial<Record<KitPart, KitItem[][]>> = {};
  for (const part of KIT_PARTS) {
    const row = rows.find((r) => r.role === role && r.kind === `kit-${part}`);
    if (!row || !('text' in row)) return undefined;
    const entries = new CellReader(part, catalog).read(row.text);
    if (!entries) return undefined;
    if (part === 'weapons' && !placeArmor(entries, catalog.armor)) return undefined;
    if (part === 'cyberware' && !lossMatches(entries, catalog.cyberware, row.humanity_loss ?? NaN)) return undefined;
    kit[part] = entries;
  }
  return kit as RoleKit;
}

/** Pick-one entries of a part, in printed order. */
export const kitPicks = (kit: RoleKit, part: KitPart): KitEntry[] => kit[part].filter((e) => e.length > 1);

/** A choice not made yet (wizard only; never valid in a saved character). */
export const KIT_UNPICKED = -1;

export const emptyKitChoices = (kit: RoleKit): KitChoices =>
  Object.fromEntries(KIT_PARTS.map((p) => [p, kitPicks(kit, p).map(() => KIT_UNPICKED)])) as KitChoices;

/** The items of a part: the fixed ones and the picked options, in printed order. A choice out of range picks nothing. */
export function kitItems(kit: RoleKit, choices: KitChoices, part: KitPart): KitItem[] {
  let pick = 0;
  return kit[part].flatMap((entry) => {
    const item = entry.length === 1 ? entry[0] : entry[choices[part][pick++]];
    return item ? [item] : [];
  });
}

/** Every item of the kit when each pick-one entry has exactly one valid choice; undefined otherwise. Input is untrusted. */
export function completeKit(kit: RoleKit, choices: unknown): KitItem[] | undefined {
  if (choices === null || typeof choices !== 'object') return undefined;
  const own = new Map<string, unknown>(Object.entries(choices));
  for (const part of KIT_PARTS) {
    const picks = kitPicks(kit, part);
    const made = own.get(part);
    if (!Array.isArray(made) || made.length !== picks.length) return undefined;
    if (!picks.every((options, i) => Number.isInteger(made[i]) && made[i] >= 0 && made[i] < options.length)) return undefined;
  }
  return KIT_PARTS.flatMap((part) => kitItems(kit, choices as KitChoices, part));
}
