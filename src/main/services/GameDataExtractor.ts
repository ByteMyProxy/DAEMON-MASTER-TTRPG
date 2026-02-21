import fs from 'fs/promises';
import path from 'path';
import Ajv from 'ajv';
import type { DatabaseService } from './database/sqlite.js';
import type { LLMClient } from './llm/LLMClient.js';
import type {
  ExtractionCategoryMetadata,
  ExtractionCategoryStatus,
  ExtractionMetadata,
} from '../../shared/types/rag.js';

export type ValidCategory = 'weapons' | 'cyberware' | 'gear' | 'armor' | 'fashion';

const VALID_CATEGORIES: ValidCategory[] = ['weapons', 'cyberware', 'gear', 'armor', 'fashion'];

// Each staging file is ~33KB; 200KB provides chunking headroom for larger sourcebooks.
// Matches extractionLlmClient.maxPromptBytes configured in server.ts.
const MAX_CHUNK_BYTES = 200 * 1024;

const EXPANSIONS_DIR = './data/expansions';
const EXPANSIONS_DIR_RESOLVED = path.resolve(EXPANSIONS_DIR);
const STAGING_DIR_RESOLVED = path.resolve('./data/expansions/staging');

// Maximum items per category — prevents resource exhaustion from crafted sourcebooks (A08 mitigation).
const MAX_ITEMS_PER_CATEGORY = 500;

/** Strip control characters from log values to prevent log injection (A09 mitigation) */
function sanitizeLog(value: string): string {
  return value.replace(/[\r\n\x00-\x1f\x7f]/g, '_');
}

// ── Availability enum shared across all gamedata types ───────────────────────
const AVAILABILITY_ENUM = [
  'cheap', 'everyday', 'costly', 'premium', 'expensive',
  'very_expensive', 'luxury', 'super_luxury',
];

// ── Ajv schemas derived from src/shared/types/gamedata.ts interfaces ─────────
// SEC: additionalProperties: false is the primary defense against LLM prompt
// injection — any extra fields hallucinated or injected by crafted PDF content
// are silently dropped rather than written to the expansion JSON catalog.

const WEAPON_SCHEMA = {
  type: 'object',
  required: ['name', 'type', 'damage', 'rof', 'cost', 'skill', 'concealable', 'availability'],
  properties: {
    name: { type: 'string', maxLength: 200 },
    type: { type: 'string', enum: ['melee', 'ranged', 'exotic'] },
    damage: { type: 'string', maxLength: 50 },
    rof: { type: 'number', minimum: 0 },
    magazine: { type: 'number', minimum: 0 },
    cost: { type: 'number', minimum: 0 },
    skill: { type: 'string', maxLength: 100 },
    concealable: { type: 'boolean' },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    quality: { type: 'string', enum: ['poor', 'average', 'excellent'] },
    notes: { type: 'string', maxLength: 1000 },
    description: { type: 'string', maxLength: 2000 },
    flavorText: { type: 'string', maxLength: 2000 },
  },
  additionalProperties: false,
};

const ARMOR_SCHEMA = {
  type: 'object',
  required: ['name', 'sp', 'penalty', 'covers', 'cost', 'availability'],
  properties: {
    name: { type: 'string', maxLength: 200 },
    sp: { type: 'number', minimum: 0 },
    penalty: { type: 'number', minimum: 0 },
    covers: { type: 'array', items: { type: 'string', enum: ['head', 'body'] }, maxItems: 2 },
    cost: { type: 'number', minimum: 0 },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    notes: { type: 'string', maxLength: 1000 },
    description: { type: 'string', maxLength: 2000 },
    flavorText: { type: 'string', maxLength: 2000 },
  },
  additionalProperties: false,
};

const CYBERWARE_SCHEMA = {
  type: 'object',
  required: ['name', 'type', 'humanity_loss', 'cost', 'description', 'install'],
  properties: {
    name: { type: 'string', maxLength: 200 },
    type: {
      type: 'string',
      enum: ['neuralware', 'cyberoptics', 'cyberaudio', 'internal', 'external', 'fashionware', 'borgware', 'cyberlimbs'],
    },
    humanity_loss: { type: 'string', maxLength: 50 },
    cost: { type: 'number', minimum: 0 },
    description: { type: 'string', maxLength: 2000 },
    install: { type: 'string', enum: ['mall', 'clinic', 'hospital'] },
    foundational: { type: 'boolean' },
    slots_provided: { type: 'number', minimum: 0 },
    requires: { type: 'string', maxLength: 200 },
    slot_cost: { type: 'number', minimum: 0 },
    paired: { type: 'boolean' },
    meat_limb: { type: 'boolean' },
    cross_slots: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 10 },
    max_per_character: { type: 'number', minimum: 0 },
    limb_type: { type: 'string', enum: ['arm', 'leg', 'both', 'covering'] },
    chipware: { type: 'boolean' },
    chipware_socket: { type: 'boolean' },
    notes: { type: 'string', maxLength: 1000 },
  },
  additionalProperties: false,
};

const GEAR_SCHEMA = {
  type: 'object',
  required: ['name', 'category', 'cost', 'availability'],
  properties: {
    name: { type: 'string', maxLength: 200 },
    category: { type: 'string', maxLength: 100 },
    cost: { type: 'number', minimum: 0 },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    description: { type: 'string', maxLength: 2000 },
    special_requirements: { type: 'string', maxLength: 1000 },
    skill_bonus: {
      type: 'object',
      required: ['skills', 'bonus'],
      properties: {
        skills: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 50 },
        bonus: { type: 'number' },
        notes: { type: 'string', maxLength: 500 },
      },
      additionalProperties: false,
    },
    quality: { type: 'string', enum: ['poor', 'standard', 'excellent'] },
    notes: { type: 'string', maxLength: 1000 },
  },
  additionalProperties: false,
};

const FASHION_SCHEMA = {
  type: 'object',
  required: ['name', 'category', 'style', 'cost', 'availability'],
  properties: {
    name: { type: 'string', maxLength: 200 },
    category: { type: 'string', maxLength: 100 },
    style: { type: 'string', maxLength: 100 },
    cost: { type: 'number', minimum: 0 },
    availability: { type: 'string', enum: AVAILABILITY_ENUM },
    style_descriptors: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 20 },
    description: { type: 'string', maxLength: 2000 },
  },
  additionalProperties: false,
};

// ── Type interfaces ──────────────────────────────────────────────────────────
interface ExpansionJson {
  sourcebook: string;
  version: string;
  extraction_metadata: ExtractionMetadata;
  weapons: unknown[];
  cyberware: unknown[];
  gear: unknown[];
  armor: unknown[];
  fashion: unknown[];
}

interface CategoryResult {
  metadata: ExtractionCategoryMetadata;
  items: unknown[];
}

// ── Compile Ajv validators once at module load ────────────────────────────────
const ajv = new Ajv({ allErrors: false });
const VALIDATORS: Record<ValidCategory, ReturnType<typeof ajv.compile>> = {
  weapons: ajv.compile(WEAPON_SCHEMA),
  armor: ajv.compile(ARMOR_SCHEMA),
  cyberware: ajv.compile(CYBERWARE_SCHEMA),
  gear: ajv.compile(GEAR_SCHEMA),
  fashion: ajv.compile(FASHION_SCHEMA),
};

// ── System prompt templates per category ─────────────────────────────────────
const CATEGORY_INTERFACES: Record<ValidCategory, string> = {
  weapons: `interface Weapon {
  name: string;
  type: 'melee' | 'ranged' | 'exotic';
  damage: string;        // e.g., "3d6"
  rof: number;           // Rate of fire
  magazine?: number;     // Ammo capacity (omit for melee)
  cost: number;          // Numeric Eurodollars (e.g., 100 from "100eb")
  skill: string;         // Governing skill name
  concealable: boolean;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  quality?: 'poor' | 'average' | 'excellent';
  notes?: string;
  description?: string;
}`,
  armor: `interface Armor {
  name: string;
  sp: number;            // Stopping Power
  penalty: number;       // REF/DEX penalty (0 for light armor)
  covers: ('head' | 'body')[];
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  notes?: string;
  description?: string;
}`,
  cyberware: `interface Cyberware {
  name: string;
  type: 'neuralware' | 'cyberoptics' | 'cyberaudio' | 'internal' | 'external' | 'fashionware' | 'borgware' | 'cyberlimbs';
  humanity_loss: string; // e.g., "2d6" or "0"
  cost: number;
  description: string;
  install: 'mall' | 'clinic' | 'hospital';
  foundational?: boolean;
  slots_provided?: number;
  requires?: string;     // Parent foundation name
  slot_cost?: number;
  paired?: boolean;
  meat_limb?: boolean;
  cross_slots?: string[];
  max_per_character?: number;
  limb_type?: 'arm' | 'leg' | 'both' | 'covering';
  chipware?: boolean;
  chipware_socket?: boolean;
  notes?: string;
}`,
  gear: `interface Gear {
  name: string;
  category: string;      // e.g., Electronics, Medical, Tools, Netrunning
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  description?: string;
  special_requirements?: string;
  skill_bonus?: { skills: string[]; bonus: number; notes?: string };
  quality?: 'poor' | 'standard' | 'excellent';
  notes?: string;
}`,
  fashion: `interface Fashion {
  name: string;
  category: string;      // Slot: e.g., "Hats", "Tops", "Bottoms"
  style: string;         // Style: e.g., "Bag Lady Chic", "Urbanflash"
  cost: number;
  availability: 'cheap' | 'everyday' | 'costly' | 'premium' | 'expensive' | 'very_expensive' | 'luxury' | 'super_luxury';
  style_descriptors?: string[];
  description?: string;
}`,
};

// ── GameDataExtractor ────────────────────────────────────────────────────────

export class GameDataExtractor {
  constructor(
    private db: DatabaseService,
    private llmClient: LLMClient,
  ) {}

  /**
   * Extract game data items from a staged markdown sourcebook.
   *
   * Sets game_data_status='extracting' at entry. The try/finally block guarantees
   * status is set to 'extraction_complete' on success or 'error' on any exit path,
   * preventing the document from getting stuck in 'extracting' state.
   *
   * @param sourcebookId - Document UUID in the documents table
   * @param stagingPath - Absolute path to the staged markdown file
   * @param targetCategories - If provided, re-extract only these categories and merge with existing JSON
   */
  async extract(
    sourcebookId: string,
    stagingPath: string,
    targetCategories?: ValidCategory[],
  ): Promise<void> {
    const database = this.db.getDatabase();
    let finalStatus: 'extraction_complete' | 'error' = 'error';

    // Mark as extracting at entry. The re-extract route also sets this atomically
    // before calling extract(), but the main pipeline relies on this write.
    database
      .prepare("UPDATE documents SET game_data_status = 'extracting' WHERE id = ?")
      .run(sourcebookId);

    try {
      // SEC: Path confinement — validate stagingPath is within the staging directory before
      // reading (A01 mitigation). Prevents arbitrary file read if caller passes unvalidated input.
      const resolvedStagingPath = path.resolve(stagingPath); // nosemgrep: path-join-resolve-traversal
      if (!resolvedStagingPath.startsWith(STAGING_DIR_RESOLVED + path.sep)) {
        throw new Error(`[GameDataExtractor] stagingPath escapes staging directory`);
      }
      const markdown = await fs.readFile(resolvedStagingPath, 'utf-8');
      const sourceName = path.basename(resolvedStagingPath, '.md');
      // SEC: path.basename() strips path segments; confinement check below adds defense-in-depth (A01).
      const outputPath = path.resolve(EXPANSIONS_DIR_RESOLVED, `${sourceName}.json`); // nosemgrep: path-join-resolve-traversal
      if (!outputPath.startsWith(EXPANSIONS_DIR_RESOLVED + path.sep)) {
        throw new Error(`[GameDataExtractor] outputPath escapes expansions directory`);
      }
      const categories = targetCategories ?? VALID_CATEGORIES;

      // Initialise category progress counters so the frontend can show N/total in real time.
      const total = categories.length;
      let done = 0;
      database
        .prepare('UPDATE documents SET extraction_categories_done = 0, extraction_categories_total = ? WHERE id = ?')
        .run(total, sourcebookId);

      // Run per-category extraction in parallel — partial failures are first-class.
      // allSettled ensures one failing category doesn't abort the others.
      // Each category increments the done counter immediately on completion (success or fail)
      // so the progress counter reflects real work finished, not just successes.
      const settledResults = await Promise.allSettled(
        categories.map(async (cat) => {
          const result = await this.extractCategory(cat, markdown, sourceName);
          done++;
          database
            .prepare('UPDATE documents SET extraction_categories_done = ? WHERE id = ?')
            .run(done, sourcebookId);
          return result;
        }),
      );

      // Accumulate results — failed categories get error metadata, not a throw.
      const catResults: Partial<Record<ValidCategory, CategoryResult>> = {};
      settledResults.forEach((result, i) => {
        const cat = categories[i];
        if (result.status === 'fulfilled') {
          catResults[cat] = result.value;
        } else {
          const errMsg =
            result.reason instanceof Error
              ? result.reason.message.slice(0, 200)
              : String(result.reason).slice(0, 200);
          catResults[cat] = {
            metadata: { status: 'failed', count: 0, error: errMsg },
            items: [],
          };
        }
      });

      // If targetCategories provided, merge new results into the existing expansion JSON.
      // IMPORTANT: Output uses flat top-level keys — GameDataService.loadAll() checks
      // `if (key in parsed)` at the top level. A nested "categories" wrapper silently
      // produces zero items.
      let expansion: ExpansionJson = {
        sourcebook: sourceName,
        version: '1.0',
        extraction_metadata: {} as ExtractionMetadata,
        weapons: [],
        cyberware: [],
        gear: [],
        armor: [],
        fashion: [],
      };

      if (targetCategories) {
        try {
          const raw = await fs.readFile(outputPath, 'utf-8');
          // SEC: Validate shape before merging to prevent injection of unexpected top-level keys (A08).
          // Explicitly copy only known keys instead of a blind spread of untrusted disk content.
          const parsed = JSON.parse(raw);
          if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
            if (typeof parsed.sourcebook === 'string') expansion.sourcebook = parsed.sourcebook;
            if (typeof parsed.version === 'string') expansion.version = parsed.version;
            if (typeof parsed.extraction_metadata === 'object' && parsed.extraction_metadata !== null) {
              expansion.extraction_metadata = parsed.extraction_metadata as ExtractionMetadata;
            }
            // Preserve untouched categories from the existing file
            for (const cat of VALID_CATEGORIES) {
              if (!categories.includes(cat) && Array.isArray(parsed[cat])) {
                expansion[cat] = parsed[cat] as unknown[];
              }
            }
          }
        } catch {
          // No existing file or invalid JSON — start fresh with all categories empty.
        }
      }

      // Apply new category results.
      for (const cat of categories) {
        expansion[cat] = this.stripConfidence(catResults[cat]!.items);
      }

      // Build extraction_metadata, preserving existing metadata for untouched categories.
      const prevMeta = (expansion.extraction_metadata ?? {}) as Partial<ExtractionMetadata>;
      expansion.extraction_metadata = {
        weapons: catResults.weapons?.metadata ?? prevMeta.weapons ?? { status: 'failed', count: 0 },
        cyberware: catResults.cyberware?.metadata ?? prevMeta.cyberware ?? { status: 'failed', count: 0 },
        gear: catResults.gear?.metadata ?? prevMeta.gear ?? { status: 'failed', count: 0 },
        armor: catResults.armor?.metadata ?? prevMeta.armor ?? { status: 'failed', count: 0 },
        fashion: catResults.fashion?.metadata ?? prevMeta.fashion ?? { status: 'failed', count: 0 },
        extracted_at: new Date().toISOString(),
      };

      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await fs.writeFile(outputPath, JSON.stringify(expansion, null, 2), 'utf-8');

      finalStatus = 'extraction_complete';
    } finally {
      // Guaranteed to run on ALL exit paths — success, throw, or unhandled rejection.
      database
        .prepare('UPDATE documents SET game_data_status = ? WHERE id = ?')
        .run(finalStatus, sourcebookId);
    }
  }

  /**
   * Split a markdown document by `## Page N` markers into chunks that each fit
   * within maxBytes. If the full document already fits, returns a single-element array.
   */
  private chunkDocument(markdown: string, maxBytes: number): string[] {
    if (Buffer.byteLength(markdown, 'utf8') <= maxBytes) {
      return [markdown];
    }

    // Split on ## Page N markers, preserving the header in each chunk.
    const pages = markdown.split(/(?=^## Page \d+)/m);
    const chunks: string[] = [];
    let currentChunk = '';

    for (const page of pages) {
      const combined = currentChunk + page;
      if (Buffer.byteLength(combined, 'utf8') <= maxBytes) {
        currentChunk = combined;
      } else {
        if (currentChunk) {
          chunks.push(currentChunk);
        }
        // Edge case: single page exceeds limit (extremely unlikely given ~500-800 byte pages).
        if (Buffer.byteLength(page, 'utf8') > maxBytes) {
          console.warn(
            `[GameDataExtractor] Single page exceeds maxBytes (${Buffer.byteLength(page, 'utf8')} > ${maxBytes}), sending as oversized chunk`,
          );
          chunks.push(page);
          currentChunk = '';
        } else {
          currentChunk = page;
        }
      }
    }

    if (currentChunk) {
      chunks.push(currentChunk);
    }

    return chunks.length > 0 ? chunks : [markdown];
  }

  /**
   * Extract items of one category from the full document text.
   * Full-document-per-category approach: the LLM simultaneously classifies and extracts.
   * No detectSections() — the ▶/> marker is semantically ambiguous in staged markdown.
   */
  private async extractCategory(
    category: ValidCategory,
    markdown: string,
    sourceName: string,
  ): Promise<CategoryResult> {
    const systemPrompt = this.buildSystemPrompt(category);
    const chunks = this.chunkDocument(markdown, MAX_CHUNK_BYTES);

    // Collect raw items from all chunks.
    const allRaw: unknown[] = [];
    for (const chunk of chunks) {
      try {
        const response = await this.llmClient.complete(systemPrompt, chunk);
        const parsed = this.llmClient.parseJSON(response.text);
        if (Array.isArray(parsed)) {
          // SEC: Cap per category to prevent memory exhaustion from crafted sourcebooks (A08 mitigation).
          const remaining = MAX_ITEMS_PER_CATEGORY - allRaw.length;
          if (remaining <= 0) { break; }
          allRaw.push(...parsed.slice(0, remaining));
          if (allRaw.length >= MAX_ITEMS_PER_CATEGORY) { break; }
        }
      } catch (err) {
        // Chunk-level failure: log and continue with remaining chunks.
        console.warn(
          `[GameDataExtractor] Chunk extraction failed for ${category} in ${sanitizeLog(sourceName)}:`, // nosemgrep: unsafe-formatstring
          err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        );
      }
    }

    // Deduplicate by name, keeping first occurrence (handles chunked multi-page results).
    const seen = new Set<string>();
    const deduplicated: unknown[] = [];
    for (const item of allRaw) {
      const name = (item as { name?: string }).name;
      if (name && !seen.has(name)) {
        seen.add(name);
        deduplicated.push(item);
      }
    }

    // Strip confidence fields before Ajv validation so schemas match interfaces exactly.
    const stripped = this.stripConfidence(deduplicated);

    // Validate against category Ajv schema (additionalProperties: false).
    const { valid, dropped } = this.validateItems(category, stripped);

    // Suspicious detection: LLM returned 0 items but document contains priced items.
    const hasCostLines = markdown.includes('Cost:');
    let status: ExtractionCategoryStatus = 'success';
    let suspicious_reason: string | undefined;

    if (valid.length === 0 && hasCostLines) {
      status = 'suspicious';
      suspicious_reason = '0 items extracted for category that may cover priced items in document';
    } else if (valid.length === 0) {
      // No items, no Cost: lines — not suspicious, just absent from this sourcebook.
      status = 'success';
    }

    const metadata: ExtractionCategoryMetadata = {
      status,
      count: valid.length,
      ...(dropped > 0 ? { dropped_count: dropped } : {}),
      ...(suspicious_reason ? { suspicious_reason } : {}),
    };

    return { metadata, items: valid };
  }

  /**
   * Validate items against the Ajv schema for the given category.
   * Items failing validation are dropped (not written to expansion JSON).
   * SEC: Primary defense against prompt injection from user-uploaded PDFs —
   * extra/malformed fields are rejected even if the LLM was tricked into including them.
   */
  private validateItems(
    category: ValidCategory,
    items: unknown[],
  ): { valid: unknown[]; dropped: number } {
    const validate = VALIDATORS[category];
    const valid: unknown[] = [];
    let warnCount = 0;

    for (const item of items) {
      if (validate(item)) {
        valid.push(item);
      } else {
        if (warnCount < 3 && validate.errors) {
          console.warn(
            `[GameDataExtractor] Ajv validation failed for ${category}:`, // nosemgrep: unsafe-formatstring
            validate.errors
              .slice(0, 3)
              .map((e) => `${e.instancePath || '/'} ${e.message}`)
              .join('; '),
          );
          warnCount++;
        }
      }
    }

    return { valid, dropped: items.length - valid.length };
  }

  /**
   * Build a category-specific system prompt that instructs the LLM to extract
   * only items with a "Cost:" line, returning a JSON array matching the interface.
   */
  private buildSystemPrompt(category: ValidCategory): string {
    return `You are a game data extractor for Cyberpunk Red TTRPG sourcebooks.

Extract only ${category} items from the following text.

CRITICAL RULE: Each item must have a "Cost:" line (e.g., "Cost: 100eb (Everyday)") to qualify as an item.
Ignore rules text, section headers, mechanics blocks, flavor text, and any content that does not describe a purchasable item.

Return a JSON array of objects matching this TypeScript interface:
\`\`\`typescript
${CATEGORY_INTERFACES[category]}
\`\`\`

Rules:
- Return ONLY a valid JSON array, no other text or explanation
- Omit optional fields if not present in the source text
- cost must be a number (extract the numeric value, e.g., 100 from "100eb" or "100 Eurodollars")
- availability must be one of the enum values; map text like "Cheap" → "cheap", "Everyday" → "everyday", "Very Expensive" → "very_expensive"
- Include a "confidence" field (0.0–1.0) on each item indicating your extraction confidence
- Return [] if no ${category} items are found in this text`;
  }

  /**
   * Remove the "confidence" field added by the LLM from each item before writing
   * to the expansion JSON. Confidence is used only for extraction metadata; it is
   * not part of any gamedata TypeScript interface.
   */
  private stripConfidence(items: unknown[]): unknown[] {
    return items.map((item) => {
      if (item !== null && typeof item === 'object') {
        const { confidence: _, ...rest } = item as Record<string, unknown>;
        return rest;
      }
      return item;
    });
  }
}
