import { getDataDir } from './dataDir.js';

describe('getDataDir', () => {
  const original = process.env.DATA_DIR;

  afterEach(() => {
    if (original === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = original;
  });

  it('defaults to ./data when DATA_DIR is unset', () => {
    delete process.env.DATA_DIR;
    expect(getDataDir()).toBe('./data');
  });

  it('defaults to ./data when DATA_DIR is empty or whitespace', () => {
    process.env.DATA_DIR = '';
    expect(getDataDir()).toBe('./data');
    process.env.DATA_DIR = '   ';
    expect(getDataDir()).toBe('./data');
  });

  it('returns DATA_DIR when set', () => {
    process.env.DATA_DIR = '/tmp/some-data-dir';
    expect(getDataDir()).toBe('/tmp/some-data-dir');
  });
});

describe('test-suite data isolation', () => {
  // Guards against a misconfigured vitest globalSetup: the suite must never run against the
  // developer's real ./data directory (security review finding, #250).
  it('runs the suite with DATA_DIR pointing at a throwaway temp dir', () => {
    expect(process.env.DATA_DIR).toContain('daemon-master-test-data-');
  });
});
