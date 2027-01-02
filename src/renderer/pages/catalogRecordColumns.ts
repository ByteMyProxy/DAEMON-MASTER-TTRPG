/**
 * Column definitions for SourcebookCatalogPage's generic record table (the #259 categories and lifepath).
 * Pure module (no React): cells are plain strings, rendered by the page as React text only.
 */
import { groupText } from '@shared/combat/encounters';
import type { CatalogCategory, EncounterRow, NpcStatBlockRow, RangeBand, SpecialMoveRow } from '@shared/types/gamedata';
import { ammoUnitSummary } from '@shared/data/ammoUnit';

export type RecordCategory = 'skills' | 'critical-injuries' | 'ammunition' | 'weapon-attachments' | 'lifepath' | 'situational-modifiers' | 'role-templates' | 'net-architecture' | 'item-repair' | 'medical-services' | 'range-table' | 'special-moves' | 'economy' | 'hazards' | 'npc-stat-blocks' | 'encounters' | 'role-abilities' | 'vehicles';

/** Whether anybody of a printed name is in the catalog (#637). */
export type KnownName = (printed: string) => boolean;

export type RecordColumn = {
  header: string;
  field: string;
  /** Visual style hint for the cell. */
  tone: 'name' | 'mono' | 'cost' | 'text';
  /** Optional derived cell text from the whole record (own-property object); used instead of `field` when set. */
  text?: (rec: Record<string, unknown>, known?: KnownName) => string;
};

const EMPTY = '—';

const COLUMNS: ReadonlyMap<RecordCategory, readonly RecordColumn[]> = new Map<RecordCategory, readonly RecordColumn[]>([
  ['skills', [
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'Stat', field: 'stat', tone: 'mono' },
    { header: 'Category', field: 'category', tone: 'text' },
  ]],
  ['critical-injuries', [
    { header: 'Location', field: 'location', tone: 'text' },
    { header: 'Roll', field: 'roll', tone: 'mono' },
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'Effect', field: 'effect', tone: 'text' },
    { header: 'Quick Fix', field: 'quick_fix', tone: 'text' },
    { header: 'Treatment', field: 'treatment', tone: 'text' },
  ]],
  ['ammunition', [
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'Cost', field: 'cost', tone: 'cost' },
    // #474: the price unit per purchasable type (Core PDF p.345, p.95), from the shared rule
    { header: 'Unit', field: 'cost_unit', tone: 'text', text: ammoUnitSummary },
    { header: 'Types', field: 'compatible_ammo_types', tone: 'text' },
    { header: 'Effect', field: 'effect', tone: 'text' },
  ]],
  ['weapon-attachments', [
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'Cost', field: 'cost', tone: 'cost' },
    { header: 'Slots', field: 'slot_cost', tone: 'mono' },
    { header: 'Effect', field: 'effect', tone: 'text' },
  ]],
  ['lifepath', [
    { header: 'Table', field: 'table_label', tone: 'name' },
    { header: 'Role', field: 'role', tone: 'text' },
    { header: 'Roll min', field: 'roll_min', tone: 'mono' },
    { header: 'Roll max', field: 'roll_max', tone: 'mono' },
    { header: 'Result', field: 'result', tone: 'text' },
    { header: 'Detail', field: 'detail', tone: 'text' },
  ]],
  ['situational-modifiers', [
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'Value', field: 'value', tone: 'mono' },
    { header: 'Description', field: 'description', tone: 'text' },
  ]],
  ['role-templates', [
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'Role', field: 'role', tone: 'text' },
    { header: 'Rows', field: 'rows', tone: 'text', text: rec => {
      const list = rec.rows ?? rec.skills ?? rec.text;
      return typeof list === 'string' ? list : Array.isArray(list) ? String(list.length) : '';
    } },
  ]],
  ['net-architecture', [
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'Holds', field: 'text', tone: 'text', text: rec => (rec.kind === 'difficulty'
      ? `DV ${rec.dv}, Interface ${rec.rank}${rec.risky_rank === undefined ? '' : ` (risky at ${rec.risky_rank} or less)`}`
      : typeof rec.cost === 'number' ? `${rec.cost}eb${rec.kind === 'price-floors' ? ` per floor, ${rec.portable ? 'portable' : 'not portable'}, Control Nodes: ${rec.max_control_nodes ?? 'any number'}` : ''}`
      : typeof rec.text === 'string' ? rec.text : typeof rec.data === 'string' ? `${rec.kind} Defense: ${rec.data}` : '') },
  ]],
  ['item-repair', [
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'DV', field: 'dv', tone: 'text' },
    { header: 'Hours', field: 'hours', tone: 'text', text: rec => `${rec.hours}${typeof rec.per_eb === 'number' ? ` per ${rec.per_eb}eb` : ''}` },
  ]],
  ['medical-services', [
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'Cost', field: 'cost', tone: 'mono' },
    { header: 'DV', field: 'dv', tone: 'text' },
    { header: 'Materials', field: 'materials', tone: 'text' },
    { header: 'Humanity', field: 'dice', tone: 'text', text: rec => (typeof rec.dice === 'string' ? `+${rec.dice}` : typeof rec.humanity_loss === 'string' ? `-${rec.humanity_loss}` : '') },
    { header: 'Trauma Team', field: 'combat_number', tone: 'text', text: rec => (rec.kind === 'team' ? `Combat Number ${rec.combat_number}, SP ${rec.sp}, HP ${rec.hp}` : rec.kind === 'team-call' ? `1d${rec.sides} Rounds` : '') },
  ]],
  ['range-table', [
    { header: 'Weapon type', field: 'weapon', tone: 'name' },
    { header: 'Attack', field: 'mode', tone: 'text' },
    { header: 'DV by range (m/yds)', field: 'bands', tone: 'mono', text: rec => (Array.isArray(rec.bands) ? (rec.bands as RangeBand[]).map((b) => `${b.from}-${b.to}: ${b.dv ?? 'N/A'}`).join(', ') : '') },
  ]],
  ['special-moves', [
    { header: 'Move', field: 'name', tone: 'name' },
    { header: 'Form', field: 'form', tone: 'text' },
    { header: 'DV', field: 'dv', tone: 'mono' },
    { header: 'Needs', field: 'requires', tone: 'text', text: rec => { const r = rec.requires as SpecialMoveRow['requires']; return r ? `${r.stat} ${r.min}` : ''; } },
    { header: 'Critical Injury', field: 'injury', tone: 'text', text: rec => [rec.injury, rec.head_injury].filter((x) => typeof x === 'string').join(' / ') },
  ]],
  ['hazards', [
    { header: 'Hazard', field: 'name', tone: 'name' },
    { header: 'DV', field: 'dv', tone: 'mono', text: rec => [rec.dv, rec.edge_dv, rec.landing_dv].filter((x) => typeof x === 'number').join(' / ') },
    { header: 'Damage', field: 'dice', tone: 'mono', text: rec => String(rec.dice ?? rec.damage ?? '') },
    { header: 'Effect', field: 'effect', tone: 'text', text: rec => (typeof rec.effect === 'string' ? rec.effect : typeof rec.as === 'string' ? `like a ${rec.as} fire` : typeof rec.per === 'number' ? `per ${rec.per} m/yds from ${String(rec.from)} m/yds` : '') },
  ]],
  ['npc-stat-blocks', [
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'Tier', field: 'tier', tone: 'text', text: rec => (typeof rec.tier === 'string' ? rec.tier.replace('_', ' ') : '') },
    { header: 'HP', field: 'hp', tone: 'mono' },
    { header: 'SP head / body', field: 'armor', tone: 'mono', text: rec => { const a = rec.armor as NpcStatBlockRow['armor']; return `${a.head} / ${a.body}`; } },
    { header: 'Weapons', field: 'weapons', tone: 'text', text: rec => (rec.weapons as NpcStatBlockRow['weapons']).map((w) => `${w.name} ${w.damage}`).join(', ') },
  ]],
  ['encounters', [
    { header: 'Entry', field: 'name', tone: 'name' },
    { header: 'Who', field: 'groups', tone: 'text', text: (rec, known) => (Array.isArray(rec.groups) ? `${(rec.groups as NonNullable<EncounterRow['groups']>).map((g) => groupText(g, known)).join(', ')}${rec.sides === 2 ? ' (on both sides)' : ''}` : EMPTY) },
    { header: 'Second roll', field: 'follow_up', tone: 'text', text: rec => { const f = rec.follow_up as EncounterRow['follow_up']; return f ? `1d10${f.each_side ? ' for each side' : ''}` : EMPTY; } },
  ]],
  ['role-abilities', [
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'Kind', field: 'kind', tone: 'text', text: rec => (rec.kind === 'team-member' ? 'Team Member' : rec.kind === 'backup' ? 'Backup' : rec.kind === 'impact' ? 'Charismatic Impact' : rec.kind === 'awareness' ? 'Combat Awareness' : 'Operator') },
    { header: 'Ranks', field: 'from', tone: 'mono', text: rec => (typeof rec.from !== 'number' ? EMPTY : rec.from === rec.to ? String(rec.from) : `${rec.from}-${String(rec.to)}`) },
    { header: 'Notes', field: 'text', tone: 'text', text: rec => (rec.kind === 'backup' ? `${rec.count} with Combat Number ${rec.combat_number}, SP ${rec.sp}, HP ${rec.hp}` : rec.kind === 'impact' ? `DV ${rec.dv}${rec.up_to ? `, up to ${rec.up_to} people` : ''}` : rec.kind === 'awareness' ? `${rec.cost} ${rec.cost === 1 ? 'point' : 'points'} a step${rec.max ? `, at most ${rec.max}` : ''}` : cellText(rec.kind === 'operator' ? rec.haggle : rec.job)) },
  ]],
  ['vehicles', [
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'Category', field: 'category', tone: 'text' },
    { header: 'SDP', field: 'sdp', tone: 'mono' },
    { header: 'Seats', field: 'seats', tone: 'mono', text: rec => (typeof rec.seats === 'number' ? `${rec.seats}${rec.per_room === true ? ' per room' : ''}` : EMPTY) },
    { header: 'MOVE', field: 'combat_move', tone: 'mono' },
    { header: 'Speed', field: 'narrative_mph', tone: 'mono', text: rec => (typeof rec.narrative_mph === 'number' && typeof rec.narrative_kph === 'number' ? `${rec.narrative_mph} MPH / ${rec.narrative_kph} KPH` : EMPTY) },
    { header: 'Cost', field: 'cost', tone: 'cost', text: rec => `${cellText(rec.cost)}${rec.per_room === true ? ` per room${typeof rec.min_rooms === 'number' ? `, at least ${rec.min_rooms}` : ''}` : ''}` },
    { header: 'Availability', field: 'availability', tone: 'text' },
  ]],
  ['economy', [
    { header: 'Name', field: 'name', tone: 'name' },
    { header: 'Kind', field: 'kind', tone: 'text' },
    { header: 'Per month', field: 'cost', tone: 'cost', text: rec => { if (rec.kind === 'service' || rec.kind === 'weapon-quality' || rec.kind === 'vehicle-upgrade') return ''; const v = rec.cost ?? rec.rent; return typeof v === 'number' ? `${v}eb` : rec.corporate === true ? 'From a Corporation' : ''; } },
    { header: 'To buy', field: 'price', tone: 'cost', text: rec => { const v = rec.kind === 'service' || rec.kind === 'weapon-quality' || rec.kind === 'vehicle-upgrade' ? rec.cost : rec.price; return typeof v === 'number' ? `${v}eb` : ''; } },
    { header: 'Notes', field: 'description', tone: 'text', text: rec => (rec.kind === 'start' ? `${rec.housing}, ${rec.lifestyle}` : Array.isArray(rec.homes) ? rec.homes.join(' or ') : rec.kind === 'operator' ? [typeof rec.reach === 'string' && `Sources up to ${rec.reach.replace('_', ' ')}`, rec.night_market === true && 'Night Market', typeof rec.haggle_percent === 'number' && `Haggle ${rec.haggle_percent}%`].filter(Boolean).join(', ') : Array.isArray(rec.vehicles) ? rec.vehicles.join(', ') : rec.kind === 'vehicle-upgrade' ? `Moto Rank ${rec.rank}. ${rec.description}` : rec.kind === 'weapon-quality' ? `Poor ${rec.poor}eb, Excellent ${rec.excellent}eb` : rec.kind === 'job-pay' ? `${rec.pay}eb per person. ${rec.description}` : rec.kind === 'hustle' ? (rec.results as { text: string; pay: number[] }[]).map((r, i) => `${i + 1} ${r.text} ${r.pay.join('/')}eb`).join(', ') : Array.isArray(rec.entries) ? rec.entries.map((e: { from: number; to: number; text: string }) => `${e.from}-${e.to} ${e.text}`).join(', ') : typeof rec.description === 'string' ? rec.description : '') },
  ]],
]);

export function isRecordCategory(category: CatalogCategory): category is RecordCategory {
  return COLUMNS.has(category as RecordCategory);
}

export function recordColumns(category: RecordCategory): readonly RecordColumn[] {
  return COLUMNS.get(category) ?? [];
}

/** Display text of one cell value: primitives as text, arrays of primitives joined, anything else a dash. */
export function cellText(value: unknown): string {
  if (typeof value === 'string') return value.length > 0 ? value : EMPTY;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : EMPTY;
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) {
    const parts = value.filter(v => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))).map(String);
    return parts.length > 0 ? parts.join(', ') : EMPTY;
  }
  return EMPTY;
}

/** Cell texts of one item for the given columns; own properties only, non-objects give dashes. */
export function recordRow(item: unknown, columns: readonly RecordColumn[], known?: KnownName): string[] {
  const rec = item !== null && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : null;
  return columns.map(col => {
    if (col.text) return rec ? col.text(rec, known) : EMPTY;
    return cellText(rec && Object.hasOwn(rec, col.field) ? rec[col.field] : undefined);
  });
}
