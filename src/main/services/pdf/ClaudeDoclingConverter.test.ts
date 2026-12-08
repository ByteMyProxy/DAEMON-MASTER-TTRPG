// Issue #265 (security review L3): the Docling-via-Claude converter spawns the CLI with the same hardening as LLMClient.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';

const execFileMock = vi.hoisted(() => vi.fn());
/** #436: the CLI's stderr in the mocked spawn result. */
const cliOut = vi.hoisted(() => ({ stderr: '' }));
vi.mock('child_process', async (orig) => {
  const actual = await orig<typeof import('child_process')>();
  const fn = Object.assign(
    (...a: unknown[]) => { const cb = a[a.length - 1] as (e: null, r: { stdout: string; stderr: string }) => void; execFileMock(...a.slice(0, -1)); cb(null, { stdout: '# md', stderr: cliOut.stderr }); },
    { [Symbol.for('nodejs.util.promisify.custom')]: (...a: unknown[]) => { execFileMock(...a); return Promise.resolve({ stdout: '# md', stderr: cliOut.stderr }); } },
  );
  return { ...actual, execFile: fn };
});

describe('ClaudeDoclingConverter spawn hardening (#265 L3)', () => {
  beforeEach(() => {
    execFileMock.mockClear();
    vi.resetModules();
    vi.stubEnv('UPLOAD_TEMP_DIR', '/tmp/dm-up');
    vi.stubEnv('ADMIN_TOKEN', 'x'.repeat(8));
    vi.stubEnv('CHROMADB_TOKEN', 'y'.repeat(8));
    vi.stubEnv('PATH', '/usr/bin');
    vi.stubEnv('HOME', '/home/appuser');
  });
  afterEach(() => { vi.unstubAllEnvs(); cliOut.stderr = ''; });

  it('passes the hardening flags, an allowlisted env and an empty private cwd', async () => {
    const { ClaudeDoclingConverter } = await import('./ClaudeDoclingConverter.js');
    await new ClaudeDoclingConverter().convert(path.join('/tmp/dm-up', 'a.pdf'));
    const [cmd, args, opts] = execFileMock.mock.calls[0] as [string, string[], { env: NodeJS.ProcessEnv; cwd: string }];
    expect(cmd).toBe('claude');
    for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--settings', '--mcp-config']) {
      expect(args).toContain(flag);
    }
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
    expect(opts.env.ADMIN_TOKEN).toBeUndefined();
    expect(opts.env.CHROMADB_TOKEN).toBeUndefined();
    expect(opts.env.PATH).toBe('/usr/bin');
    expect(path.basename(opts.cwd)).toMatch(/^daemon-master-cli-/);
  });

  it('embeds an absolute path in the prompt for a relative upload path, and keeps UV_CACHE_DIR / UV_NO_CONFIG', async () => {
    vi.stubEnv('UPLOAD_TEMP_DIR', 'temp-uploads'); // relative, like the default
    vi.stubEnv('UV_CACHE_DIR', '/app/.uv-cache');
    const { ClaudeDoclingConverter } = await import('./ClaudeDoclingConverter.js');
    await new ClaudeDoclingConverter().convert('temp-uploads/x.pdf');
    const [, args, opts] = execFileMock.mock.calls[0] as [string, string[], { env: NodeJS.ProcessEnv }];
    const prompt = args[args.length - 1];
    expect(prompt).toContain(`File path: ${path.resolve('temp-uploads/x.pdf')}`);
    expect(path.isAbsolute(args[args.indexOf('--mcp-config') + 1])).toBe(true);
    expect(opts.env.UV_CACHE_DIR).toBe('/app/.uv-cache');
    expect(opts.env.UV_NO_CONFIG).toBe('1');
  });

  it('#436: CLI stderr is logged as fixed text only (no stderr text, no newline)', async () => {
    cliOut.stderr = 'warning from cli\nINJECTED [server] fake line';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ClaudeDoclingConverter } = await import('./ClaudeDoclingConverter.js');
    await new ClaudeDoclingConverter().convert(path.join('/tmp/dm-up', 'a.pdf'));
    const calls = warn.mock.calls.filter((c) => String(c[0]).includes('[ClaudeDoclingConverter]'));
    warn.mockRestore();
    expect(calls).toHaveLength(1);
    const args = calls[0].map(String);
    expect(args.some((a) => a.includes('INJECTED'))).toBe(false);
    expect(args.some((a) => a.includes('\n'))).toBe(false);
  });
});
