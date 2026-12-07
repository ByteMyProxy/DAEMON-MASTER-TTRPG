// #340 security gate: compose passes only the variables listed under the service's `environment:` (no env_file), so a
// spend cap documented in .env.example but not forwarded is silently ignored in the container (the code default
// applies even when the owner sets 0). Every LLM_/OCR_ cap in .env.example must be forwarded by both compose files.
import fs from 'fs';
import path from 'path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const read = (f: string): string => fs.readFileSync(path.join(root, f), 'utf8'); // nosemgrep: path-join-resolve-traversal -- f is a literal repo file name in this test

describe('spend caps reach the container (#340)', () => {
  const caps = read('.env.example').split('\n')
    .map((l) => /^((?:LLM|OCR)_[A-Z_]+)=/.exec(l)?.[1])
    .filter((k): k is string => k !== undefined);

  it('.env.example documents the five caps', () => {
    expect(caps).toEqual(expect.arrayContaining([
      'LLM_ASSIST_MAX_ASKS_PER_DOC', 'LLM_ASSIST_MAX_ASKS_PER_DAY',
      'LLM_CLASSIFY_MAX_CALLS_PER_IMPORT', 'LLM_CLASSIFY_MAX_CALLS_PER_DAY', 'OCR_MAX_REGIONS_PER_BOOK',
    ]));
  });

  for (const file of ['docker-compose.yml', 'docker-compose.worktree.yml']) {
    it(`${file} forwards every LLM_/OCR_ cap as \${NAME:-} (empty = code default)`, () => {
      const text = read(file);
      for (const k of caps) expect(text, k).toContain(`- ${k}=\${${k}:-}`);
    });
  }
});
