// #439: npm runs only as unprivileged build users, install scripts only for the allowlist and offline, and the runtime stage
// gets root-owned, mode-stripped copies with no build toolchain. Text-level pins over the Dockerfile; each rule also asserts it
// matched at least one instruction, so none can pass on a file without the lines it checks. The parser is self-checked below.
// Limit: this is a lint of an owner-authored file, not a shell parser. It does not try to see through deliberate obfuscation
// (`np''m`, `$(echo npm)`, nested `$(npm ...)`, quoted separators, a flag value given with a space before the subcommand).
import fs from 'fs';
import path from 'path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');

// Claude CLI pin and its x64-musl `bin/claude.exe` sha256. Bump both together with the Dockerfile, and run the CLI re-check in
// CLAUDE.md (LLMClient bullet) after any bump.
const CLI_PIN = '@anthropic-ai/claude-code@2.1.311';
const CLI_SHA256 = 'cd40dd327145ee47aa0deacd571801c1d782388f709d71242eee6b91de8ed11f';

const CLI_DIR = '/usr/local/lib/node_modules/@anthropic-ai/claude-code';
const MODE_GUARD = `out="$(find /app/node_modules ${CLI_DIR} \\( ! -user root -o \\( ! -type l -perm /6022 \\) \\) -print)" && [ -z "$out" ]`;
const ID_GUARD = '[ "$(id -u)" -ne 0 ]';

interface Instr { op: string; args: string; cmd: string; flags: string[]; user: string | null }
interface Stage { name: string | null; from: string; instrs: Instr[] }

const NPM_TOKEN = /\b(npm|npx|node-gyp)\b/;
const INSTALL_CJS = /install\.cjs/;
const TOOLCHAIN = /(^|[\s;&|])(python3|make|g\+\+|build-base)(?=$|[\s;&|])/;

function parseDockerfile(text: string): Stage[] {
  if (text.includes('<<')) throw new Error('heredoc not supported by this parser');
  const lines = text.split('\n').filter((l) => !/^\s*#/.test(l));
  const logical: string[] = [];
  let buf = '';
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.endsWith('\\')) { buf += line.slice(0, -1) + ' '; continue; }
    buf += line;
    if (buf.trim() !== '') logical.push(buf.replace(/\s+/g, ' ').trim());
    buf = '';
  }
  if (buf.trim() !== '') logical.push(buf.replace(/\s+/g, ' ').trim());

  const stages: Stage[] = [];
  let user: string | null = null;
  for (const l of logical) {
    const sp = l.indexOf(' ');
    const op = (sp < 0 ? l : l.slice(0, sp)).toUpperCase();
    const args = sp < 0 ? '' : l.slice(sp + 1);
    if (op === 'FROM') {
      const as = /\sAS\s+(\S+)\s*$/i.exec(args);
      stages.push({ name: as ? as[1] : null, from: args.trim().split(/\s+/)[0], instrs: [] });
      user = null;
      continue;
    }
    if (stages.length === 0) continue; // ARG before the first FROM
    if (op === 'USER') user = args.trim();
    let rest = args;
    const flags: string[] = [];
    if (op === 'RUN' || op === 'COPY') {
      let m: RegExpExecArray | null;
      while ((m = /^(--\S+)\s*/.exec(rest)) !== null) { flags.push(m[1]); rest = rest.slice(m[0].length); }
    }
    stages[stages.length - 1].instrs.push({ op, args, cmd: rest, flags, user });
  }
  return stages;
}

const runs = (s: Stage): Instr[] => s.instrs.filter((i) => i.op === 'RUN');
const allRuns = (stages: Stage[]): Instr[] => stages.flatMap(runs);
const stageByName = (stages: Stage[], name: string): Stage | undefined => stages.find((s) => s.name === name);
const isRootUser = (u: string | null): boolean => u === null || ['root', '0'].includes(u.split(':')[0]);
const flagValue = (i: Instr, name: string): string | undefined =>
  i.flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3);

type Rule = (stages: Stage[]) => string[];

const rule0: Rule = (stages) =>
  JSON.stringify(stages.map((s) => s.name)) === JSON.stringify(['deps', 'cli', null])
    ? [] : [`stages are ${JSON.stringify(stages.map((s) => s.name))}, expected ["deps","cli",null]`];

const rule1: Rule = (stages) => {
  const errs: string[] = [];
  let matched = 0;
  for (const i of allRuns(stages)) {
    if (!NPM_TOKEN.test(i.cmd) && !INSTALL_CJS.test(i.cmd)) continue;
    matched++;
    if (isRootUser(i.user)) errs.push(`runs as root: ${i.cmd}`);
    if (!i.cmd.startsWith(ID_GUARD)) errs.push(`no id guard: ${i.cmd}`);
  }
  if (matched === 0) errs.push('no npm/install.cjs RUN found');
  return errs;
};

// npm subcommands (with npm's aliases and typo aliases) that install packages and so run scripts unless told not to.
const NPM_INSTALL_CMDS = new Set(['ci', 'clean-install', 'ic', 'install-clean', 'isntall-clean', 'i', 'in', 'ins', 'inst',
  'insta', 'instal', 'install', 'isnt', 'isnta', 'isntal', 'isntall', 'add', 'update', 'up', 'upgrade', 'udpate']);
const NPM_REBUILD_CMDS = new Set(['rebuild', 'rb']);
const OTHER_PMS = /\b(npx|yarn|pnpm|corepack|bun)\b/;

/** Each `npm ...` invocation in a RUN: its subcommand (first non-flag token, so `npm -g install` is seen) and its tokens. */
const npmCalls = (cmd: string): { sub: string; tokens: string[]; seg: string }[] =>
  [...cmd.matchAll(/\bnpm\b([^&;|]*)/g)].map((m) => {
    const tokens = m[1].trim().split(/\s+/).filter((a) => a !== '');
    return { sub: tokens.find((a) => !a.startsWith('-')) ?? '', tokens, seg: m[0] };
  });

const rule2: Rule = (stages) => {
  const errs: string[] = [];
  let ci = 0;
  let cli = 0;
  for (const i of allRuns(stages)) {
    if (OTHER_PMS.test(i.cmd)) errs.push(`other package manager or npx: ${i.cmd}`);
    for (const { sub, tokens, seg } of npmCalls(i.cmd)) {
      if (NPM_REBUILD_CMDS.has(sub)) continue; // rule 3
      if (!NPM_INSTALL_CMDS.has(sub)) { errs.push(`unexpected npm subcommand '${sub}': ${seg}`); continue; }
      // Exact token only: `--ignore-scripts=false`, `--ignore-scripts false` (npm reads a following true/false as the value)
      // and `--no-ignore-scripts` turn scripts back on.
      const at = tokens.indexOf('--ignore-scripts');
      if (at < 0 || /^(true|false)$/.test(tokens[at + 1] ?? '')
        || tokens.some((a) => /^--(no-)?ignore-scripts=|^--no-ignore-scripts$/.test(a))) {
        errs.push(`no --ignore-scripts: ${seg}`);
      }
      if (['ci', 'clean-install', 'ic', 'install-clean', 'isntall-clean'].includes(sub)) {
        ci++;
        if (!tokens.includes('--omit=dev')) errs.push(`npm ci without --omit=dev: ${seg}`);
      }
      if (seg.includes('@anthropic-ai/claude-code')) {
        cli++;
        if (!tokens.includes('--userconfig=/dev/null')) errs.push(`CLI install without --userconfig=/dev/null: ${seg}`);
      }
    }
  }
  if (ci === 0) errs.push('no npm ci found');
  if (cli === 0) errs.push('no CLI npm install found');
  return errs;
};

const isRebuildRun = (i: Instr): boolean => npmCalls(i.cmd).some((c) => NPM_REBUILD_CMDS.has(c.sub));

const rule3: Rule = (stages) => {
  const calls = allRuns(stages).flatMap((i) => npmCalls(i.cmd).filter((c) => NPM_REBUILD_CMDS.has(c.sub)));
  const errs = calls.filter((c) => c.tokens.filter((a) => !a.startsWith('-')).length < 2)
    .map((c) => `npm rebuild naming no package rebuilds everything: ${c.seg}`);
  const pkgs = calls.flatMap((c) => c.tokens.filter((a) => !a.startsWith('-')).slice(1));
  if (JSON.stringify(pkgs) !== JSON.stringify(['better-sqlite3'])) errs.push(`npm rebuild packages ${JSON.stringify(pkgs)}`);
  return errs;
};

const rule4: Rule = (stages) => {
  const errs: string[] = [];
  const rebuild = allRuns(stages).filter(isRebuildRun);
  const install = allRuns(stages).filter((i) => INSTALL_CJS.test(i.cmd));
  if (rebuild.length === 0) errs.push('no npm rebuild RUN');
  if (install.length === 0) errs.push('no install.cjs RUN');
  for (const i of [...rebuild, ...install]) {
    if (flagValue(i, 'network') !== 'none') errs.push(`not --network=none: ${i.cmd}`);
  }
  for (const i of install) {
    if (!i.cmd.includes("grep -qx '2.1.311 (Claude Code)'")) errs.push('install.cjs RUN lacks the version check');
    if (!i.cmd.includes('stat -c %s')) errs.push('install.cjs RUN lacks the size check');
    if (i.cmd.includes('FAIL_ON_MISSING_NATIVE')) errs.push('install.cjs RUN uses FAIL_ON_MISSING_NATIVE');
  }
  return errs;
};

const rule5: Rule = (stages) => {
  const errs: string[] = [];
  const text = stages.flatMap((s) => s.instrs.map((i) => i.args)).join('\n');
  const pins = text.split(CLI_PIN).length - 1;
  if (pins !== 1) errs.push(`CLI pin appears ${pins} times`);
  if (/@anthropic-ai\/claude-code@(?!2\.1\.311(?![\w.-]))/.test(text)) errs.push('another CLI version appears');
  const hashes = text.split(CLI_SHA256).length - 1;
  if (hashes !== 1) errs.push(`CLI sha256 appears ${hashes} times`);
  const final = stages[stages.length - 1];
  if (!final || !runs(final).some((i) => i.cmd.includes(CLI_SHA256) && i.cmd.includes('sha256sum -c'))) {
    errs.push('CLI sha256 not gated by sha256sum -c in the final stage');
  }
  return errs;
};

const rule6: Rule = (stages) => {
  const errs: string[] = [];
  const names = new Set(stages.map((s) => s.name).filter((n): n is string => n !== null));
  const seen = new Set<string>();
  for (const i of stages.flatMap((s) => s.instrs)) {
    const from = i.op === 'COPY' ? flagValue(i, 'from') : undefined;
    if (from === undefined || !names.has(from)) continue;
    seen.add(from);
    const chown = flagValue(i, 'chown');
    if (chown !== '0:0' && chown !== 'root:root') errs.push(`COPY --from=${from} without --chown=0:0`);
  }
  for (const n of ['deps', 'cli']) if (!seen.has(n)) errs.push(`no COPY --from=${n}`);
  return errs;
};

const rule7: Rule = (stages) => {
  const errs: string[] = [];
  const uids: number[] = [];
  for (const name of ['deps', 'cli']) {
    const s = stageByName(stages, name);
    const adds = s ? runs(s).flatMap((i) => [...i.cmd.matchAll(/\badduser\b[^&;|]*/g)].map((m) => m[0])) : [];
    if (adds.length !== 1) { errs.push(`${name}: expected one adduser, found ${adds.length}`); continue; }
    const uid = /\s-u\s+(\d+)\b/.exec(adds[0]);
    if (!uid || Number(uid[1]) < 10000) { errs.push(`${name}: build user has no fixed uid >= 10000`); continue; }
    uids.push(Number(uid[1]));
  }
  if (new Set(uids).size !== uids.length) errs.push('build users share a uid');
  return errs;
};

const rule8: Rule = (stages) => {
  const errs: string[] = [];
  const final = stages[stages.length - 1];
  if (!final || final.name !== null) return ['no unnamed final stage'];
  for (const i of final.instrs) if (NPM_TOKEN.test(i.args)) errs.push(`npm token in the final stage: ${i.args}`);
  for (const i of runs(final)) {
    if (TOOLCHAIN.test(i.cmd)) errs.push(`toolchain in the final stage: ${i.cmd}`);
    if (/\bchmod\b/.test(i.cmd)) errs.push(`chmod in the final stage: ${i.cmd}`);
    if (/\bchown\b[^&;|]*\s-R\b/.test(i.cmd)) errs.push(`chown -R in the final stage: ${i.cmd}`);
  }
  const users = final.instrs.filter((i) => i.op === 'USER');
  if (users.length === 0 || users[users.length - 1].args !== 'appuser') errs.push('last USER is not appuser');
  const finalText = runs(final).map((i) => i.cmd).join('\n');
  for (const p of ['libstdc++', 'qpdf', 'util-linux-misc']) if (!finalText.includes(p)) errs.push(`final stage lacks ${p}`);
  const guardIdx = final.instrs.findIndex((i) => i.op === 'RUN' && i.cmd === MODE_GUARD);
  const copyIdx = (n: string): number => final.instrs.findIndex((i) => i.op === 'COPY' && flagValue(i, 'from') === n);
  if (guardIdx < 0) errs.push('final stage lacks the exact mode/ownership guard');
  else if (copyIdx('deps') < 0 || copyIdx('cli') < 0 || guardIdx < copyIdx('deps') || guardIdx < copyIdx('cli')) {
    errs.push('mode/ownership guard is not after both build-stage COPYs');
  }
  if (!runs(final).some((i) => /\bln -s \S*claude\.exe \/usr\/local\/bin\/claude$/.test(i.cmd.split(' && ').pop() ?? ''))) {
    errs.push('no claude symlink into /usr/local/bin');
  }
  const endsWith = (stage: string, test: (i: Instr) => boolean, tail: string): void => {
    const s = stageByName(stages, stage);
    const rs = s ? runs(s).filter(test) : [];
    if (rs.length === 0) errs.push(`${stage}: script RUN does not end with '${tail}'`);
    for (const r of rs) {
      if (!r.cmd.endsWith(`&& ${tail}`)) errs.push(`${stage}: script RUN does not end with '${tail}'`);
      else if (stage === 'cli' && r.cmd.indexOf('grep -qx') > r.cmd.lastIndexOf('chmod')) errs.push('cli: chmod before the version check');
    }
  };
  endsWith('deps', isRebuildRun, 'chmod -R u-s,g-s,go-w /build/node_modules');
  endsWith('cli', (i) => INSTALL_CJS.test(i.cmd), 'chmod -R u-s,g-s,go-w /home/cli/prefix/lib/node_modules/@anthropic-ai/claude-code');
  return errs;
};

const rule9: Rule = (stages) => {
  const errs: string[] = [];
  for (const name of ['deps', 'cli']) {
    const s = stageByName(stages, name);
    const env = s ? s.instrs.filter((i) => i.op === 'ENV').flatMap((i) => i.args.split(' ')) : [];
    for (const kv of ['npm_config_update_notifier=false', 'npm_config_fund=false', 'npm_config_audit=false']) {
      if (!env.includes(kv)) errs.push(`${name}: ENV lacks ${kv}`);
    }
  }
  return errs;
};

// CVE-2026-111497 (Brotli decoder OOB write) is fixed in Node 22.23.4; a floating `node:22-alpine` tag cannot prove the
// patch level, so every stage pins the same exact release at or above it.
const NODE_MIN_PATCHED: [number, number, number] = [22, 23, 4];
const rule11: Rule = (stages) => {
  const errs: string[] = [];
  const tags = new Set<string>();
  for (const s of stages) {
    const m = /^node:(\d+)\.(\d+)\.(\d+)-alpine$/.exec(s.from);
    if (!m) { errs.push(`${s.name ?? 'final'}: base image ${s.from} is not an exact node:X.Y.Z-alpine release`); continue; }
    const v = [Number(m[1]), Number(m[2]), Number(m[3])];
    const [a, b, c] = NODE_MIN_PATCHED;
    if (v[0] !== a || v[1] < b || (v[1] === b && v[2] < c)) errs.push(`${s.name ?? 'final'}: node ${v.join('.')} is below ${NODE_MIN_PATCHED.join('.')}`);
    tags.add(s.from);
  }
  if (stages.length === 0) errs.push('no FROM');
  if (tags.size > 1) errs.push(`stages use different base images: ${[...tags].join(', ')}`);
  return errs;
};

const RULES: [string, Rule][] = [
  ["0: stages are 'deps', 'cli', then an unnamed final stage", rule0],
  ['1: every npm/npx/node-gyp/install.cjs RUN runs as a non-root USER behind the id guard', rule1],
  ['2: npm ci/i/install/add use --ignore-scripts; npm ci keeps --omit=dev; the CLI install has --userconfig=/dev/null', rule2],
  ["3: the npm rebuild allowlist is exactly ['better-sqlite3']", rule3],
  ['4: the rebuild and install.cjs RUNs are offline; install.cjs is checked by size and exact version', rule4],
  ['5: the CLI pin and its sha256 appear once; the hash gates the final stage with sha256sum -c', rule5],
  ['6: every COPY --from a build stage sets --chown=0:0', rule6],
  ['7: build users have fixed, distinct uids >= 10000', rule7],
  ['8: final stage: no npm or toolchain, no chmod, the exact mode guard after both COPYs; build stages strip modes', rule8],
  ['9: build stages turn off npm update-notifier, fund and audit', rule9],
  ['11: every stage uses the same exact node:22 alpine release, at or above the CVE-2026-111497 fix (22.23.4)', rule11],
];

describe('Dockerfile npm install hardening (#439)', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const stages = parseDockerfile(dockerfile);

  for (const [name, rule] of RULES) {
    it(name, () => {
      expect(rule(stages)).toEqual([]);
    });
  }

  describe('10: parser and rule self-checks (bad fixtures)', () => {
    const check = (text: string, rule: Rule): string[] => rule(parseDockerfile(text));
    const mutate = (from: string, to: string): string => {
      expect(dockerfile).toContain(from);
      return dockerfile.replace(from, to);
    };

    it('npm ci before any USER fails rule 1', () => {
      expect(check(mutate('USER builder\n', ''), rule1).join()).toContain('runs as root');
    });
    it('USER root before npm rebuild fails rule 1', () => {
      expect(check(mutate('RUN --network=none [ "$(id -u)" -ne 0 ] \\\n    && npm_config_build_from_source',
        'USER root\nRUN --network=none [ "$(id -u)" -ne 0 ] \\\n    && npm_config_build_from_source'), rule1).join()).toContain('runs as root');
    });
    it('npx with no id guard fails rule 1', () => {
      expect(check(mutate('\n# CLI stage', '\nRUN npx foo\n# CLI stage'), rule1).join()).toContain('no id guard');
    });
    it('npm i without --ignore-scripts fails rule 2', () => {
      expect(check(mutate('\n# CLI stage', `\nRUN ${ID_GUARD} && npm i x\n# CLI stage`), rule2).join()).toContain('no --ignore-scripts');
    });
    it('a second rebuild package fails rule 3', () => {
      expect(check(mutate('npm rebuild better-sqlite3', 'npm rebuild better-sqlite3 sharp'), rule3)).not.toEqual([]);
    });
    it('COPY --from=deps without --chown fails rule 6', () => {
      expect(check(mutate('COPY --from=deps --chown=0:0', 'COPY --from=deps'), rule6).join()).toContain('without --chown');
    });
    it('g++ in the final stage fails rule 8', () => {
      expect(check(mutate('libstdc++ qpdf', 'libstdc++ g++ qpdf'), rule8).join()).toContain('toolchain');
    });
    it('mkdir alone in the final stage passes rule 8 (no false positive)', () => {
      expect(check(mutate('\nUSER appuser\n', '\nRUN mkdir /x\nUSER appuser\n'), rule8)).toEqual([]);
    });
    it('a # npm ci comment line inside a continuation is ignored', () => {
      const text = mutate('RUN apk add --no-cache libstdc++ qpdf util-linux-misc',
        'RUN apk add --no-cache libstdc++ \\\n    # npm ci\n    qpdf util-linux-misc');
      expect(check(text, rule8)).toEqual([]);
      expect(check(text, rule1)).toEqual([]);
    });
    it('a heredoc fails the parser', () => {
      expect(() => parseDockerfile(mutate('\nUSER appuser\n', '\nRUN <<EOF\nnpm ci\nEOF\nUSER appuser\n'))).toThrow(/heredoc/);
    });
    it('a mode guard without the symlink clause fails rule 8', () => {
      expect(check(mutate('\\( ! -user root -o \\( ! -type l -perm /6022 \\) \\)', '\\( ! -user root -o -perm /6022 \\)'), rule8).join())
        .toContain('exact mode/ownership guard');
    });
    it('the old `! find ... | grep -q .` form fails rule 8', () => {
      expect(check(mutate(MODE_GUARD,
        `! find /app/node_modules ${CLI_DIR} \\( ! -user root -o \\( ! -type l -perm /6022 \\) \\) -print | grep -q .`), rule8).join())
        .toContain('exact mode/ownership guard');
    });
    it('a chmod in the final stage fails rule 8', () => {
      expect(check(mutate('\nUSER appuser\n', '\nRUN chmod -R u-s,g-s,go-w /app/node_modules\nUSER appuser\n'), rule8).join())
        .toContain('chmod in the final stage');
    });
    it('a deps rebuild RUN without the trailing chmod fails rule 8', () => {
      expect(check(mutate(' \\\n    && chmod -R u-s,g-s,go-w /build/node_modules', ''), rule8).join()).toContain('deps: script RUN');
    });
    it('a floating node:22-alpine tag fails rule 11', () => {
      expect(check(dockerfile.replace(/^FROM node:22\.23\.5-alpine$/m, 'FROM node:22-alpine'), rule11).join())
        .toContain('not an exact node:X.Y.Z-alpine release');
    });
    it('a release below 22.23.4 fails rule 11, and so does a mismatched stage', () => {
      const errs = check(dockerfile.replace('FROM node:22.23.5-alpine AS cli', 'FROM node:22.23.3-alpine AS cli'), rule11).join();
      expect(errs).toContain('cli: node 22.23.3 is below 22.23.4');
      expect(errs).toContain('different base images');
    });
    it('--ignore-scripts=false, an alias without the flag, a flag before the subcommand and npm exec fail rule 2', () => {
      const ci = 'npm ci --omit=dev --ignore-scripts';
      expect(check(mutate(ci, 'npm ci --omit=dev --ignore-scripts --ignore-scripts=false'), rule2).join()).toContain('no --ignore-scripts');
      expect(check(mutate(ci, 'npm clean-install --omit=dev'), rule2).join()).toContain('no --ignore-scripts');
      expect(check(mutate(ci, 'npm --omit=dev install'), rule2).join()).toContain('no --ignore-scripts');
      expect(check(mutate(ci, `${ci} && npm exec foo`), rule2).join()).toContain("unexpected npm subcommand 'exec'");
      expect(check(mutate(ci, `${ci} && yarn install`), rule2).join()).toContain('other package manager');
    });
    it('--ignore-scripts false and --no-ignore-scripts fail rule 2', () => {
      const ci = 'npm ci --omit=dev --ignore-scripts';
      expect(check(mutate(ci, `${ci} false`), rule2).join()).toContain('no --ignore-scripts');
      expect(check(mutate(ci, `${ci} --no-ignore-scripts`), rule2).join()).toContain('no --ignore-scripts');
    });
    it('a bare online npm rb in deps fails rules 3, 4 and 8', () => {
      const anchor = '&& chmod -R u-s,g-s,go-w /build/node_modules\n';
      const text = mutate(anchor, `${anchor}RUN [ "$(id -u)" -ne 0 ] && npm rb\n`);
      expect(check(text, rule3).join()).toContain('naming no package');
      expect(check(text, rule4).join()).toContain('not --network=none');
      expect(check(text, rule8).join()).toContain('deps: script RUN does not end');
    });
    it('npm rb (rebuild alias) of another package fails rule 3', () => {
      expect(check(mutate('npm rebuild better-sqlite3', 'npm rebuild better-sqlite3 && npm rb sharp'), rule3).join())
        .toContain('sharp');
    });
    it('a single-stage file fails case 0 and the at-least-one parts of rules 6, 7 and 9', () => {
      const single = [
        'FROM node:22-alpine',
        'RUN addgroup --system appgroup && adduser --system --ingroup appgroup appuser',
        'RUN npm ci --omit=dev --ignore-scripts',
        'USER appuser',
      ].join('\n');
      const s = parseDockerfile(single);
      expect(rule0(s)).not.toEqual([]);
      expect(rule6(s)).toEqual(['no COPY --from=deps', 'no COPY --from=cli']);
      expect(rule7(s).join()).toContain('deps: expected one adduser');
      expect(rule9(s)).toHaveLength(6);
    });
  });
});
