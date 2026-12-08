// #50 Phase 1/2: expected values from .omc/02_plans/resolved/issue-50.md.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { mapDir, mapPngPath, removeMapsFor, sweepOrphans } from './mapStore.js';
import { DatabaseService } from '../database/sqlite.js';
import { mapsDir } from '../sourcebooks/dirs.js';

const SHA = 'a'.repeat(64);
const RID = '0123456789abcdef'.repeat(4);

describe('mapStore (#50)', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mapstore-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('rejects a sha or region id that is not 64 lowercase hex', () => {
    // mapPngPath('../x', <64 hex>) throws; mapPngPath(<64 hex>, 'a/b') throws
    expect(() => mapPngPath(tmp, '../x', RID)).toThrow();
    expect(() => mapPngPath(tmp, SHA, 'a/b')).toThrow();
    expect(() => mapPngPath(tmp, SHA, `../${RID}`)).toThrow();
    expect(() => mapPngPath(tmp, SHA.toUpperCase(), RID)).toThrow();
    expect(() => mapPngPath(tmp, SHA, RID.slice(1))).toThrow();
    expect(() => mapDir(tmp, '..')).toThrow();
    expect(() => mapDir(tmp, '')).toThrow();
  });

  it('builds paths under <DATA_DIR>/maps/<sha>/<regionId>.png', () => {
    const dir = mapsDir();
    expect(process.env.DATA_DIR).toBeTruthy();
    expect(dir).toBe(path.resolve(process.env.DATA_DIR as string, 'maps'));
    expect(mapDir(dir, SHA)).toBe(path.join(dir, SHA));
    expect(mapPngPath(dir, SHA, RID)).toBe(path.join(dir, SHA, `${RID}.png`));
  });

  it('removeMapsFor removes <mapsDir>/<sha>/ and never throws (bad sha, missing dir)', () => {
    const d = mapDir(tmp, SHA);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(mapPngPath(tmp, SHA, RID), 'png');
    const other = 'b'.repeat(64);
    fs.mkdirSync(mapDir(tmp, other));
    expect(() => removeMapsFor(tmp, 'bad')).not.toThrow();
    expect(() => removeMapsFor(tmp, '../..')).not.toThrow();
    expect(fs.existsSync(d)).toBe(true);
    removeMapsFor(tmp, SHA);
    expect(fs.existsSync(d)).toBe(false);
    expect(fs.existsSync(mapDir(tmp, other))).toBe(true);
    expect(() => removeMapsFor(tmp, SHA)).not.toThrow();
    expect(() => removeMapsFor(path.join(tmp, 'missing'), SHA)).not.toThrow();
  });

  it('sweepOrphans removes an unreferenced 64-hex dir, keeps a referenced one, ignores a symlink and a non-hex name', () => {
    const db = new DatabaseService(path.join(tmp, 'test.sqlite'));
    try {
      const live = 'b'.repeat(64);
      const orphan = 'c'.repeat(64);
      const linked = 'd'.repeat(64);
      db.getDatabase().prepare(`INSERT INTO documents (id, scope, campaign_id, source_name, filename, file_hash, uploaded_at, status, pdf_source_hash)
        VALUES ('d1', 'global', NULL, 'src', 'book.md', 'h', '2026-01-01T00:00:00.000Z', 'ready', ?)`).run(live);
      const maps = path.join(tmp, 'maps');
      for (const sha of [live, orphan]) {
        fs.mkdirSync(mapDir(maps, sha), { recursive: true });
        fs.writeFileSync(mapPngPath(maps, sha, RID), 'png');
      }
      // A symlink named like an unreferenced sha pointing at a directory outside maps/, and a non-hex directory.
      const target = path.join(tmp, 'outside');
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, 'keep.txt'), 'x');
      fs.symlinkSync(target, path.join(maps, linked));
      fs.mkdirSync(path.join(maps, 'not-a-sha'));
      fs.writeFileSync(path.join(maps, 'e'.repeat(64)), 'a file, not a dir');

      sweepOrphans(maps, db, { refcount: () => 0 });

      expect(fs.existsSync(mapDir(maps, orphan))).toBe(false);
      expect(fs.existsSync(mapPngPath(maps, live, RID))).toBe(true);
      expect(fs.lstatSync(path.join(maps, linked)).isSymbolicLink()).toBe(true);
      expect(fs.existsSync(path.join(target, 'keep.txt'))).toBe(true);
      expect(fs.existsSync(path.join(maps, 'not-a-sha'))).toBe(true);
      expect(fs.existsSync(path.join(maps, 'e'.repeat(64)))).toBe(true);
      expect(() => sweepOrphans(path.join(tmp, 'missing'), db, { refcount: () => 0 })).not.toThrow();
    } finally {
      db.close();
    }
  });

  it('#437: sweepOrphans keeps an unreferenced <sha>/ while the pdfStore refcount is > 0, removes it at 0, keeps it with no refcount (fail-closed)', () => {
    const db = new DatabaseService(path.join(tmp, 'test.sqlite'));
    try {
      const maps = path.join(tmp, 'maps');
      const seed = (): void => {
        fs.mkdirSync(mapDir(maps, SHA), { recursive: true });
        fs.writeFileSync(mapPngPath(maps, SHA, RID), 'png');
      };
      seed();
      sweepOrphans(maps, db, { refcount: () => 1 });
      expect(fs.existsSync(mapDir(maps, SHA))).toBe(true);
      sweepOrphans(maps, db, {});
      expect(fs.existsSync(mapDir(maps, SHA))).toBe(true);
      // a two-argument call (claims missing) fails closed instead of throwing into the sweep's catch
      (sweepOrphans as (m: string, d: DatabaseService) => void)(maps, db);
      expect(fs.existsSync(mapDir(maps, SHA))).toBe(true);
      sweepOrphans(maps, db, { refcount: () => 0 });
      expect(fs.existsSync(mapDir(maps, SHA))).toBe(false);
    } finally {
      db.close();
    }
  });
});
