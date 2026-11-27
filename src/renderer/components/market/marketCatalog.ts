import {
  getArmor, getCyberware, getFashion, getGear, getNetrunnerPrograms, getWeapons,
} from '@shared/data/GameDataLoader';

export interface CatalogEntry {
  itemKey: string;
  name: string;
  cost: number;
  category: string;
  availability?: string;
  covers?: ('head' | 'body')[];
  is_set?: boolean;
  // stat fields (category-dependent)
  description?: string;
  damage?: string;
  rof?: number;
  sp?: number;
  hp?: number;
  humanity_loss?: string;
  install?: string;
  cyberware_type?: string;
  foundational?: boolean;
  slots_provided?: number;
  slot_cost?: number;
  requires?: string;
  max_per_character?: number;
  paired?: boolean;
  /** Catalog source tag; 'template' marks a #258 example row. */
  source?: string;
}

export interface CatalogData {
  [category: string]: Array<Record<string, unknown>>;
}

// Catalog categories that have a cost field and are purchaseable
export const PURCHASEABLE_CATEGORIES = [
  'weapons', 'armor', 'gear', 'cyberware', 'programs', 'fashion',
];

/** #254: the purchasable categories of the shared, validated catalog snapshot (no separate /api/catalog fetch). */
export function snapshotCategories(): CatalogData {
  const rows = (items: readonly object[]) => items as unknown as Array<Record<string, unknown>>;
  return {
    weapons: rows(getWeapons()),
    armor: rows(getArmor()),
    gear: rows(getGear()),
    cyberware: rows(getCyberware()),
    programs: rows(getNetrunnerPrograms()),
    fashion: rows(getFashion()),
  };
}

/* ── Data utilities ─────────────────────────────────────────────────────────── */

function normalizeCost(item: Record<string, unknown>): number {
  const cost = item.cost;
  if (typeof cost === 'number' && Number.isFinite(cost)) return cost;
  return 0;
}

function normalizeAvailability(item: Record<string, unknown>): string | undefined {
  const av = item.availability;
  if (typeof av === 'string') return av.replace(/_/g, ' ');
  return undefined;
}

export function buildCatalogEntries(catalogData: CatalogData): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  const seen = new Set<string>();
  for (const [category, items] of Object.entries(catalogData)) {
    if (!PURCHASEABLE_CATEGORIES.includes(category)) continue;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const name = item.name as string;
      if (!name) continue;
      const cost = normalizeCost(item);
      if (cost <= 0) continue;
      const itemKey = `${category}:${name.toLowerCase()}`;
      if (seen.has(itemKey)) continue;
      seen.add(itemKey);
      const covers = category === 'armor' && Array.isArray(item.covers)
        ? (item.covers as unknown[]).filter((v): v is 'head' | 'body' => v === 'head' || v === 'body')
        : undefined;
      const is_set = category === 'armor' && item.is_set === true ? true : undefined;
      const description = typeof item.description === 'string' ? item.description : undefined;
      entries.push({
        itemKey,
        name,
        cost,
        category,
        ...(typeof item.source === 'string' ? { source: item.source } : {}),
        availability: normalizeAvailability(item),
        covers,
        is_set,
        description,
        // weapons
        ...(category === 'weapons' && {
          damage: typeof item.damage === 'string' ? item.damage : undefined,
          rof: typeof item.rof === 'number' ? item.rof : undefined,
        }),
        // armor
        ...(category === 'armor' && {
          sp: typeof item.sp === 'number' ? item.sp : undefined,
          hp: typeof item.hp === 'number' ? item.hp : undefined,
        }),
        // cyberware
        ...(category === 'cyberware' && {
          humanity_loss: typeof item.humanity_loss === 'string' ? item.humanity_loss : undefined,
          install: typeof item.install === 'string' ? item.install : undefined,
          cyberware_type: typeof item.type === 'string' ? item.type : undefined,
          foundational: item.foundational === true ? true : undefined,
          slots_provided: typeof item.slots_provided === 'number' ? item.slots_provided : undefined,
          slot_cost: typeof item.slot_cost === 'number' ? item.slot_cost : undefined,
          requires: typeof item.requires === 'string' ? item.requires : undefined,
          max_per_character: typeof item.max_per_character === 'number' ? item.max_per_character : undefined,
          paired: item.paired === true ? true : undefined,
        }),
      });
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}
