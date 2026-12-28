// #25: the background reader against real SQLite, the CLI replaced by a function. Invented [EXAMPLE] text only.
import { createHash, randomUUID } from 'crypto';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { _resetGmActivity, gmActivityBegin } from '../llm/gmActivity.js';
import { beginDelete, beginIngest, endDelete, endIngest } from '../../utils/extractionGuard.js';
import { BATCH_CHARS, READ_EVERY_MS, WORLD_READ_VERSION, WorldReader } from './WorldReader.js';
import { WORLD_LIMITS } from '../../../shared/world/entries.js';

let db: DatabaseService;
let now: number;
let prompts: Array<{ known: string[]; passages: Array<{ passage: number; text: string }> }>;
let answer: (passages: string[], call: number) => unknown;
let busy: boolean;
let reader: WorldReader;
const raw = () => db.getDatabase();
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Every "Name<n>" word of a passage is a person. */
const people = (passages: string[]) => ({
  entries: passages.flatMap((text, i) => (text.match(/Person\w+/g) ?? []).map((name) => ({ passage: i + 1, name, type: 'npc', description: `[EXAMPLE] ${name}` }))),
});
const long = (name: string) => `${name} lives here. ${'word '.repeat(500)}`; // about 2,500 characters: 3 a call

function addBook(name = `book-${randomUUID()}`, texts: string[] = [], over: { enabled?: 0 | 1 } = {}): string {
  const id = randomUUID();
  raw().prepare(`INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, enabled)
    VALUES (?, 'global', ?, 'b.pdf', ?, ?, 'ready', ?)`).run(id, name, `h-${id}`, `2026-01-01T00:00:0${raw().prepare('SELECT COUNT(*) FROM documents').pluck().get()}`, over.enabled ?? 1);
  addChunks(id, texts);
  return id;
}
function addChunks(id: string, texts: string[], type: string | null = 'lore', hash: (t: string) => string | null = sha): void {
  const add = raw().prepare(`INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, content_type, parent_chunk_id, content_hash)
    VALUES (?, ?, ?, ?, 1, 1, 1, ?, ?, ?)`);
  const from = raw().prepare('SELECT COUNT(*) FROM text_chunks WHERE document_id = ?').pluck().get(id) as number;
  texts.forEach((t, i) => add.run(randomUUID(), id, from + i, t, type, null, hash(t)));
}
const reindex = (id: string, texts: string[], type: string | null = 'lore') => {
  raw().prepare('DELETE FROM text_chunks WHERE document_id = ?').run(id);
  addChunks(id, texts, type);
};
const names = (id?: string) => raw().prepare(`SELECT name FROM entities WHERE read_version IS NOT NULL ${id ? 'AND document_id = ?' : ''} ORDER BY name`).pluck().all(...(id ? [id] : [])) as string[];
const attempts = () => raw().prepare('SELECT attempts FROM world_reads WHERE attempts > 0').pluck().all();
const later = (ms = READ_EVERY_MS) => { now += ms; };

beforeEach(() => {
  db = new DatabaseService(path.join(process.env.DATA_DIR!, `${randomUUID()}.sqlite`));
  now = Date.parse('2026-05-01T08:00:00Z');
  prompts = [];
  answer = people;
  busy = false;
  _resetGmActivity();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  reader = new WorldReader({
    db, now: () => now, busy: () => busy,
    llm: {
      complete: async (_s: string, user: string) => {
        prompts.push(JSON.parse(user));
        const a = answer(prompts.at(-1)!.passages.map((p) => p.text), prompts.length);
        return { text: typeof a === 'string' ? a : JSON.stringify(await a) } as never;
      },
      parseJSON: (t: string) => JSON.parse(t),
    },
  });
});
afterEach(() => { reader.stop(); vi.unstubAllEnvs(); vi.restoreAllMocks(); db.close(); });

describe('reading', () => {
  it('reads a book of two batches with 2 calls, then never again', async () => {
    const id = addBook('a', ['PersonA', 'PersonB', 'PersonC', 'PersonD'].map(long));
    expect(reader.status()).toEqual({ state: 'waiting', parts_left: 4 });
    await reader.tick();
    expect(prompts.map((p) => p.passages.length)).toEqual([3, 1]);
    expect(prompts.every((p) => p.passages.reduce((n, x) => n + x.text.length, 0) <= BATCH_CHARS)).toBe(true);
    expect(names(id)).toEqual(['PersonA', 'PersonB', 'PersonC', 'PersonD']);
    expect(reader.status()).toEqual({ state: 'idle', parts_left: 0 });
    later();
    await reader.tick();
    expect(prompts).toHaveLength(2);
  });

  it('reads only lore of enabled books that nothing is working on', async () => {
    addBook('off', ['PersonOff'], { enabled: 0 });
    const rules = addBook('rules');
    addChunks(rules, ['PersonRule'], 'rule');
    addChunks(rules, ['PersonOpen'], null);
    const busyBook = addBook('importing', ['PersonBusy']);
    const going = addBook('going', ['PersonGoing']);
    beginIngest(busyBook, 'importing');
    beginDelete(going, 'going');
    await reader.tick();
    expect(prompts).toHaveLength(0);
    endIngest(busyBook);
    endDelete(going, 'going');
    await reader.tick();
    expect(names()).toEqual(['PersonBusy', 'PersonGoing']);
  });

  it('two ticks at once pay once', async () => {
    addBook('a', ['PersonA']);
    await Promise.all([reader.tick(), reader.tick()]);
    expect(prompts).toHaveLength(1);
  });

  it('one row per name: the longer description wins, missing facts are filled, the first type stays', async () => {
    const id = addBook('a', ['PersonA', 'The PersonA', 'PersonA again', 'PersonA later'].map(long));
    const texts = [
      [{ passage: 1, name: 'PersonA', type: 'npc', description: 'Short.', role: 'Boss' }],
      [{ passage: 1, name: 'PersonA', type: 'npc', description: 'A longer text.', role: 'Other', affiliation: 'Crew' }],
    ];
    answer = (_, n) => ({ entries: texts[n - 1] });
    await reader.tick();
    const rows = () => raw().prepare('SELECT entity_type AS type, description, properties FROM entities WHERE document_id = ?').all(id);
    expect(rows()).toEqual([{ type: 'npc', description: 'A longer text.', properties: '{"role":"Boss","affiliation":"Crew"}' }]);
    expect(prompts[1].known).toEqual(['PersonA']);
    reindex(id, ['PersonA', 'PersonA the company']);
    answer = () => ({ entries: [{ passage: 1, name: 'PersonA', type: 'corporation', description: 'A much, much longer text.' }] });
    await reader.tick();
    expect(rows()).toEqual([{ type: 'npc', description: 'A longer text.', properties: '{"role":"Boss","affiliation":"Crew"}' }]);
  });

  it('takes over a row of the older extract route with the same name', async () => {
    const id = addBook('a', ['PersonA']);
    raw().prepare("INSERT INTO entities (id, document_id, name, entity_type, description, source_text, created_at) VALUES ('old', ?, 'PersonA', 'npc', 'old', '', 'x')").run(id);
    await reader.tick();
    expect(raw().prepare('SELECT id, description, read_version FROM entities').all()).toEqual([{ id: 'old', description: '[EXAMPLE] PersonA', read_version: WORLD_READ_VERSION }]);
  });

  it('ends at the bound of entries', async () => {
    const id = addBook('a', [long('PersonA'), long('PersonB'), long('PersonC'), long('PersonD')]);
    const add = raw().prepare("INSERT INTO entities (id, document_id, chunk_id, name, entity_type, description, source_text, created_at, read_version) VALUES (?, ?, (SELECT id FROM text_chunks LIMIT 1), ?, 'npc', 'x', '', 'x', ?)");
    raw().transaction(() => { for (let i = 1; i < WORLD_LIMITS.entriesPerBook; i++) add.run(randomUUID(), id, `Filler ${i}`, WORLD_READ_VERSION); })();
    await reader.tick();
    expect(prompts).toHaveLength(1);
    expect(names(id)).toHaveLength(WORLD_LIMITS.entriesPerBook);
  });

  it('a new version reads again; its text wins and what it does not find goes', async () => {
    const id = addBook('a', ['PersonA and PersonB']);
    await reader.tick();
    raw().prepare('UPDATE entities SET read_version = 0, description = description || ?').run(' with a long old text');
    raw().prepare('UPDATE world_reads SET version = 0').run();
    answer = () => ({ entries: [{ passage: 1, name: 'PersonA', type: 'npc', description: 'New.' }] });
    await reader.tick();
    expect(raw().prepare('SELECT name, description FROM entities WHERE document_id = ?').all(id)).toEqual([{ name: 'PersonA', description: 'New.' }]);
  });
});

it('older entries go at the next look, too, when the book was read to the end before they could', async () => {
  const id = addBook('a', ['PersonA']);
  await reader.tick();
  raw().prepare("INSERT INTO entities (id, document_id, chunk_id, name, entity_type, description, source_text, created_at, read_version) VALUES ('old', ?, (SELECT id FROM text_chunks LIMIT 1), 'Older', 'npc', '', '', 'x', 0)").run(id);
  await reader.tick();
  expect(names()).toEqual(['PersonA']);
  expect(prompts).toHaveLength(1);
});

describe('what stops it', () => {
  it('waits for a quiet GM', async () => {
    addBook('a', ['PersonA']);
    const end = gmActivityBegin();
    await reader.tick();
    expect(prompts).toHaveLength(0);
    expect(reader.status()).toEqual({ state: 'waiting', parts_left: 1 });
    end();
    _resetGmActivity();
    await reader.tick();
    expect(prompts).toHaveLength(1);
  });

  it('waits while something else goes first', async () => {
    addBook('a', ['PersonA']);
    busy = true;
    await reader.tick();
    expect(prompts).toHaveLength(0);
  });

  it('is off with a cap of 0', async () => {
    vi.stubEnv('LLM_ASSIST_MAX_ASKS_PER_DAY', '0');
    addBook('a', ['PersonA']);
    await reader.tick();
    expect(prompts).toHaveLength(0);
    expect(reader.status()).toEqual({ state: 'off', parts_left: 1 });
  });

  it('leaves a quarter of the day to the region assist', async () => {
    vi.stubEnv('LLM_ASSIST_MAX_ASKS_PER_DAY', '4');
    addBook('a', Array.from({ length: 15 }, (_, i) => long(`Person${i}`)));
    await reader.tick();
    expect(prompts).toHaveLength(3);
    later(24 * 60 * 60_000);
    await reader.tick();
    expect(prompts).toHaveLength(5);
    expect(reader.status().state).toBe('idle');
  });
});

describe('calls that fail', () => {
  const texts = (from: string) => ['1', '2', '3'].map((n) => long(`Person${from}${n}`));

  it('a batch that always fails does not hold up the rest, and in the end only the bad passage is given up', async () => {
    const id = addBook('a', [...texts('A'), ...texts('B')]);
    addBook('b', texts('C'));
    answer = (p) => { if (p.some((t) => t.includes('PersonA2'))) throw new Error('refused'); return people(p); };
    await reader.tick();
    // the failed batch is tried again last, then passage by passage
    expect(prompts.slice(0, 4).map((p) => p.passages.map((x) => x.text.slice(0, 8)))).toEqual(
      ['A', 'B', 'C', 'A'].map((b) => [`Person${b}1`, `Person${b}2`, `Person${b}3`]));
    for (let i = 0; i < 12; i++) { later(6 * 60 * 60_000); await reader.tick(); }
    expect(names(id)).toEqual(['PersonA1', 'PersonA3', 'PersonB1', 'PersonB2', 'PersonB3']);
    expect(raw().prepare('SELECT chunk_hash, attempts, done FROM world_reads WHERE done = 0').all()).toEqual([{ chunk_hash: sha(long('PersonA2')), attempts: 3, done: 0 }]);
    expect(reader.status()).toEqual({ state: 'idle', parts_left: 0 });
    const paid = prompts.length;
    later(24 * 60 * 60_000);
    await reader.tick();
    expect(prompts).toHaveLength(paid);
  });

  it.each([['an error', () => { throw new Error('down'); }], ['prose', () => 'Usage limit reached.'], ['other JSON', () => ({ error: 'limit' })]])(
    'an outage with %s counts against nothing, pauses longer each time, and afterwards costs one call per batch', async (_, down) => {
      addBook('a', [...texts('A'), ...texts('B'), ...texts('C')]);
      answer = down as never;
      const calls: number[] = [];
      for (let i = 0; i < 12; i++) { await reader.tick(); calls.push(prompts.length); later(); }
      expect(calls).toEqual([2, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 5]);
      expect(attempts()).toEqual([]);
      expect(reader.status()).toEqual({ state: 'waiting', parts_left: 9 });
      answer = people;
      const before = prompts.length;
      later(6 * 60 * 60_000);
      await reader.tick();
      expect(prompts.length - before).toBe(3);
      expect(names()).toHaveLength(9);
      expect(attempts()).toEqual([]);
    });
});

describe('a book that changes', () => {
  it('a re-index with the same text costs nothing and links the entries again, with classification off too', async () => {
    const id = addBook('a', ['PersonA', 'PersonB']);
    await reader.tick();
    reindex(id, ['PersonA', 'PersonB'], null);
    await reader.tick();
    const linked = () => raw().prepare('SELECT e.name, c.content FROM entities e JOIN text_chunks c ON c.id = e.chunk_id ORDER BY e.name').all();
    expect(linked()).toEqual([{ name: 'PersonA', content: 'PersonA' }, { name: 'PersonB', content: 'PersonB' }]);
    reindex(id, ['PersonA', 'PersonB']);
    await reader.tick();
    expect(linked()).toHaveLength(2);
    expect(prompts).toHaveLength(1);
  });

  it('entries whose text is gone go, and come back with it', async () => {
    const id = addBook('a', ['PersonA', 'PersonB']);
    await reader.tick();
    reindex(id, ['PersonA']);
    await reader.tick();
    expect(names()).toEqual(['PersonA']);
    expect(prompts).toHaveLength(1);
    reindex(id, ['PersonA', 'PersonB']);
    await reader.tick();
    expect(names()).toEqual(['PersonA', 'PersonB']);
    expect(prompts[1].passages.map((p) => p.text)).toEqual(['PersonB']);
  });

  it('nothing is dropped while the new chunks are not indexed yet', async () => {
    const id = addBook('a', ['PersonA']);
    await reader.tick();
    raw().prepare('DELETE FROM text_chunks WHERE document_id = ?').run(id);
    await reader.tick();
    addChunks(id, ['Other text'], 'lore', () => null);
    await reader.tick();
    expect(names()).toEqual(['PersonA']);
  });

  it('writes nothing when the text of the book was replaced while it was looked through', async () => {
    const id = addBook('a', [long('PersonA')]);
    await reader.tick();
    reindex(id, Array.from({ length: 150 }, (_, i) => long(`other ${i}`)));
    const run = reader.tick(); // looks through the new text, with pauses
    raw().prepare("UPDATE documents SET file_hash = 'replaced' WHERE id = ?").run(id);
    await run;
    expect(names(id)).toContain('PersonA');
  });

  it('a row of the older extract route is left alone', async () => {
    const id = addBook('a', ['PersonA']);
    raw().prepare("INSERT INTO entities (id, document_id, name, entity_type, description, source_text, created_at) VALUES ('old', ?, 'Gone', 'gear', '', '', 'x')").run(id);
    await reader.tick();
    expect(raw().prepare("SELECT COUNT(*) FROM entities WHERE id = 'old'").pluck().get()).toBe(1);
  });

  it('keeps a paid answer when the book is re-indexed during the call', async () => {
    const id = addBook('a', ['PersonA']);
    answer = (p) => { reindex(id, ['PersonA']); return people(p); };
    await reader.tick();
    expect(names()).toEqual(['PersonA']);
    await reader.tick();
    expect(prompts).toHaveLength(1);
  });

  it('stores nothing for a book that was deleted during the call', async () => {
    const id = addBook('a', ['PersonA']);
    answer = (p) => { raw().prepare('DELETE FROM documents WHERE id = ?').run(id); return people(p); };
    await reader.tick();
    expect(names()).toEqual([]);
    const other = addBook('b', ['PersonB']);
    answer = (p) => { beginDelete(other, 'b'); return people(p); };
    await reader.tick();
    endDelete(other, 'b');
    expect(names()).toEqual([]);
  });
});
