import type { MechanicsBlock, StateMutation, PlayerRollBlock, RollRequestBlock } from '@shared/types/chat';

type MutationHandler = (mutations: StateMutation[]) => void;
const handlers = new Map<string, MutationHandler>();

// Browser-safe prototype-pollution check (no Ajv / new Function required)
function hasDangerousKeys(obj: unknown): boolean {
  if (typeof obj !== 'object' || obj === null) return false;
  const keys = Object.keys(obj);
  return keys.includes('__proto__') || keys.includes('constructor') || keys.includes('prototype');
}

// Browser-safe MechanicsBlock validator.
// Ajv is server-only — it calls new Function() which is blocked by the app's
// script-src 'self' CSP. This manual check replaces it in the renderer.
function isValidMechanicsBlock(block: unknown): block is MechanicsBlock {
  if (typeof block !== 'object' || block === null || Array.isArray(block)) return false;
  const b = block as Record<string, unknown>;
  const allowed = new Set(['roll', 'damage', 'state_mutations']);
  if (Object.keys(b).some((k) => !allowed.has(k))) return false;
  if (b.roll !== undefined) {
    if (typeof b.roll !== 'object' || b.roll === null) return false;
    const r = b.roll as Record<string, unknown>;
    if (typeof r.skill !== 'string' || typeof r.base !== 'number' || typeof r.dv !== 'number') return false;
    if (!['HIT', 'MISS', 'CRITICAL'].includes(String(r.result))) return false;
  }
  if (b.damage !== undefined) {
    if (typeof b.damage !== 'object' || b.damage === null) return false;
    if (hasDangerousKeys(b.damage)) return false;
    const d = b.damage as Record<string, unknown>;
    if (typeof d.amount !== 'number' || !Number.isFinite(d.amount)) return false;
    if (typeof d.location !== 'string') return false;
    if (typeof d.armor_remaining !== 'number' || !Number.isFinite(d.armor_remaining)) return false;
  }
  if (b.state_mutations !== undefined) {
    if (!Array.isArray(b.state_mutations)) return false;
    for (const m of b.state_mutations) {
      if (typeof m !== 'object' || m === null) return false;
      if (hasDangerousKeys(m)) return false;
      const mut = m as Record<string, unknown>;
      if (typeof mut.field !== 'string') return false;
      if (mut.delta !== undefined && (typeof mut.delta !== 'number' || !Number.isFinite(mut.delta as number))) return false;
      if (mut.value !== undefined && !['string', 'number', 'boolean'].includes(typeof mut.value) && mut.value !== null) return false;
    }
  }
  return true;
}

export const mechanicsDispatcher = {
  register: (namespace: string, handler: MutationHandler) => handlers.set(namespace, handler),

  dispatch: (block: MechanicsBlock) => {
    // Two-layer defense: dangerous key check first, then structural validation
    if (hasDangerousKeys(block)) {
      console.warn('[mechanicsDispatcher] Rejected block with dangerous keys');
      return;
    }
    if (!isValidMechanicsBlock(block)) {
      console.warn('[mechanicsDispatcher] Invalid MechanicsBlock schema');
      return;
    }

    const mutations = block.state_mutations ?? [];

    // Deduplicate by namespace — each handler called once per namespace
    const seen = new Set<string>();
    for (const mutation of mutations) {
      const ns = mutation.field.split('.')[0];
      if (!ns || seen.has(ns)) continue;
      seen.add(ns);
      handlers.get(ns)?.(mutations.filter((m) => m.field.startsWith(ns + '.')));
    }
  },

  /** Parse a mechanics fence from LLM response text. Returns null if not present or malformed. */
  parseFence: (text: string): MechanicsBlock | null => {
    const match = text.match(/<!--MECHANICS[\s\n]+([\s\S]*?)[\s\n]+MECHANICS-->/);
    if (!match?.[1]) return null;
    try {
      return JSON.parse(match[1]) as MechanicsBlock;
    } catch {
      return null;
    }
  },

  /** Strip the mechanics fence from display text. */
  stripFence: (text: string): string =>
    text.replace(/<!--MECHANICS[\s\n]+[\s\S]*?[\s\n]+MECHANICS-->/g, '').trim(),
};

const PLAYER_ROLL_RE = /<!--PLAYER_ROLL[\s\n]+([\s\S]*?)[\s\n]+PLAYER_ROLL-->/;
const ROLL_REQUEST_RE = /<!--ROLL_REQUEST[\s\n]+([\s\S]*?)[\s\n]+ROLL_REQUEST-->/;

export function parsePlayerRollFence(text: string): PlayerRollBlock | null {
  const m = text.match(PLAYER_ROLL_RE);
  if (!m) return null;
  try {
    const parsed = JSON.parse(m[1]);
    if (hasDangerousKeys(parsed)) return null;
    return parsed as PlayerRollBlock;
  } catch { return null; }
}

export function stripPlayerRollFence(text: string): string {
  return text.replace(PLAYER_ROLL_RE, '').trim();
}

export function parseRollRequestFence(text: string): RollRequestBlock | null {
  const m = text.match(ROLL_REQUEST_RE);
  if (!m) return null;
  try {
    const parsed = JSON.parse(m[1]);
    if (hasDangerousKeys(parsed)) return null;
    return parsed as RollRequestBlock;
  } catch { return null; }
}

export function stripRollRequestFence(text: string): string {
  return text.replace(ROLL_REQUEST_RE, '').trim();
}
