// #430 Phase 6 (plan .omc/02_plans/resolved/issue-430.md A12; milestone advisories Adv-6, A, B, C): the Docling hang
// record. Expected values come from the plan; DATA_DIR is the per-file temp dir (vitest.setup.ts).
import fs from 'fs';
import path from 'path';
import { vi } from 'vitest';
import { getDataDir } from '../../utils/dataDir.js';
import {
  doclingHangSeen,
  endCarriedHang,
  loadDoclingHang,
  noteDoclingAnswered,
  recordDoclingTimeout,
  resetDoclingHangForTest,
} from './doclingHang.js';

const file = (): string => path.resolve(getDataDir(), 'docling-hang.json');
const tmpFile = (): string => path.resolve(getDataDir(), 'docling-hang.json.tmp');

function clean(): void {
  resetDoclingHangForTest();
  for (const p of [file(), tmpFile()]) fs.rmSync(p, { recursive: true, force: true });
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fs.mkdirSync(getDataDir(), { recursive: true });
  clean();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  warn.mockRestore();
  clean();
});

const logged = (): string[] => warn.mock.calls.map((c) => String(c[0]));

describe('Docling hang record (#430 A12)', () => {
  it('record -> file {"v":1,"at":N}, mode 0600, seen', () => {
    expect(doclingHangSeen()).toBe(false);
    const before = Date.now();
    recordDoclingTimeout();
    expect(doclingHangSeen()).toBe(true);
    const text = fs.readFileSync(file(), 'utf8');
    const parsed = JSON.parse(text) as { v: number; at: number };
    expect(Object.keys(parsed).sort()).toEqual(['at', 'v']);
    expect(parsed.v).toBe(1);
    expect(parsed.at).toBeGreaterThanOrEqual(before);
    expect(parsed.at).toBeLessThanOrEqual(Date.now());
    expect(text).toBe(`{"v":1,"at":${parsed.at}}`);
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
    expect(fs.existsSync(tmpFile())).toBe(false);
  });

  it('a valid record from a previous boot -> seen after load, with the carried log line', () => {
    fs.writeFileSync(file(), `{"v":1,"at":${Date.now() - 1000}}`);
    loadDoclingHang();
    expect(doclingHangSeen()).toBe(true);
    expect(logged()).toContain('[docling] hang record carried; restart the docling container if conversions keep timing out');
  });

  it('no record -> not seen, nothing logged', () => {
    loadDoclingHang();
    expect(doclingHangSeen()).toBe(false);
    expect(logged()).toEqual([]);
  });

  const invalid: Array<[string, () => void]> = [
    ['corrupt JSON', () => fs.writeFileSync(file(), '{"v":1,')],
    ['an extra key', () => fs.writeFileSync(file(), `{"v":1,"at":${Date.now()},"x":1}`)],
    ['v: 2', () => fs.writeFileSync(file(), `{"v":2,"at":${Date.now()}}`)],
    ['a string at', () => fs.writeFileSync(file(), `{"v":1,"at":"${Date.now()}"}`)],
    ['a negative at', () => fs.writeFileSync(file(), '{"v":1,"at":-5}')],
    ['a future at', () => fs.writeFileSync(file(), `{"v":1,"at":${Date.now() + 3_600_000}}`)],
    ['an array', () => fs.writeFileSync(file(), '[1,2]')],
    ['65+ bytes', () => fs.writeFileSync(file(), `{"v":1,"at":${Date.now()}}${' '.repeat(60)}`)],
    ['a symlink', () => {
      const target = path.resolve(getDataDir(), 'hang-target.json');
      fs.writeFileSync(target, `{"v":1,"at":${Date.now()}}`);
      fs.symlinkSync(target, file());
    }],
    ['a directory', () => fs.mkdirSync(file())],
  ];
  for (const [label, seed] of invalid) {
    it(`${label} -> not seen, no throw, removed, fixed log`, () => {
      seed();
      expect(() => loadDoclingHang()).not.toThrow();
      expect(doclingHangSeen()).toBe(false);
      expect(fs.existsSync(file())).toBe(false);
      expect(logged()).toContain('[docling] hang record ignored');
      if (label === 'a symlink') expect(fs.existsSync(path.resolve(getDataDir(), 'hang-target.json'))).toBe(true);
      fs.rmSync(path.resolve(getDataDir(), 'hang-target.json'), { force: true });
    });
  }

  it('noteDoclingAnswered clears memory and the file (this process and carried)', () => {
    recordDoclingTimeout();
    noteDoclingAnswered();
    expect(doclingHangSeen()).toBe(false);
    expect(fs.existsSync(file())).toBe(false);

    resetDoclingHangForTest();
    fs.writeFileSync(file(), `{"v":1,"at":${Date.now() - 1000}}`);
    loadDoclingHang();
    expect(doclingHangSeen()).toBe(true);
    noteDoclingAnswered();
    expect(doclingHangSeen()).toBe(false);
    expect(fs.existsSync(file())).toBe(false);
  });

  it('endCarriedHang removes a record whose at matches the carried one, and ends the carried state', () => {
    fs.writeFileSync(file(), `{"v":1,"at":${Date.now() - 1000}}`);
    loadDoclingHang();
    endCarriedHang();
    expect(doclingHangSeen()).toBe(false);
    expect(fs.existsSync(file())).toBe(false);
  });

  it('endCarriedHang keeps a newer record written by this process (seen stays true)', () => {
    const carried = Date.now() - 5000;
    fs.writeFileSync(file(), `{"v":1,"at":${carried}}`);
    loadDoclingHang();
    recordDoclingTimeout(); // an import timeout this boot
    endCarriedHang();
    expect(doclingHangSeen()).toBe(true);
    const parsed = JSON.parse(fs.readFileSync(file(), 'utf8')) as { at: number };
    expect(parsed.at).toBeGreaterThan(carried);
  });

  it('loadDoclingHang is a no-op once loaded or once this process recorded', () => {
    loadDoclingHang();
    fs.writeFileSync(file(), `{"v":1,"at":${Date.now() - 1000}}`);
    loadDoclingHang();
    expect(doclingHangSeen()).toBe(false);

    resetDoclingHangForTest();
    recordDoclingTimeout();
    noteDoclingAnswered();
    fs.writeFileSync(file(), `{"v":1,"at":${Date.now() - 1000}}`);
    recordDoclingTimeout();
    loadDoclingHang(); // thisProcessAt is set: no load
    expect(logged()).not.toContain('[docling] hang record carried; restart the docling container if conversions keep timing out');
  });

  it('write failure (a directory at the tmp path) -> in-memory seen, fixed log, no throw', () => {
    fs.mkdirSync(tmpFile());
    fs.writeFileSync(path.join(tmpFile(), 'x'), 'x'); // a non-empty directory cannot be unlinked or replaced
    expect(() => recordDoclingTimeout()).not.toThrow();
    expect(doclingHangSeen()).toBe(true);
    expect(fs.existsSync(file())).toBe(false);
    expect(logged()).toContain('[docling] hang record not written');
  });

  it('endCarriedHang never throws when the record cannot be removed (fixed log)', () => {
    fs.writeFileSync(file(), `{"v":1,"at":${Date.now() - 1000}}`);
    loadDoclingHang();
    const unlink = vi.spyOn(fs, 'unlinkSync').mockImplementation(() => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); });
    try {
      expect(() => endCarriedHang()).not.toThrow();
    } finally {
      unlink.mockRestore();
    }
    expect(doclingHangSeen()).toBe(false);
    expect(logged()).toContain('[docling] hang record not removed');
  });
});
