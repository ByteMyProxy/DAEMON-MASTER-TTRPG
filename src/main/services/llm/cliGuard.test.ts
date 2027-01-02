import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { LLMClient } from './LLMClient.js';

// #449: the guard of vitest.setup.ts. Only a run that asked for the real CLI goes without it.
describe.runIf(process.env.RUN_LIVE_LLM_TESTS !== '1')('the Claude CLI in the test suite', () => {
  const standIn = () => execFileSync('which', ['claude'], { encoding: 'utf8' }).trim();
  const calls = () => path.join(path.dirname(standIn()), 'calls');

  // These calls are on purpose: without this the guard would fail the file.
  afterEach(() => { fs.rmSync(calls(), { force: true }); });

  it('is a stand-in of this test file', () => {
    expect(fs.realpathSync(standIn()).startsWith(fs.realpathSync(process.env.DAEMON_TEST_ROOT!) + path.sep)).toBe(true);
    expect(fs.readFileSync(path.join(path.dirname(standIn()), 'file'), 'utf8')).toMatch(/cliGuard\.test\.ts$/);
  });

  it('fails a completion at once, without a retry, and notes it', async () => {
    await expect(new LLMClient().complete('[EXAMPLE] system', '[EXAMPLE] user')).rejects.toThrow('must not call the Claude CLI');
    expect(fs.readFileSync(calls(), 'utf8')).toBe('call\n');
  });

  it('fails a stream and notes it', async () => {
    await expect(new LLMClient().completeStream('[EXAMPLE] system', '[EXAMPLE] user', () => undefined).promise).rejects.toThrow('must not call the Claude CLI');
    expect(fs.readFileSync(calls(), 'utf8')).toBe('call\n');
  });
});
