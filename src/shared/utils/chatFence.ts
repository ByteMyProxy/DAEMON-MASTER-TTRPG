import { asObject } from './rawObject.js';

/** What stands in each `<!--NAME ... NAME-->` block, in order. Linear in the text: a regex over the spaces around it is not. */
export function* fenceBodies(text: string, name: string): Generator<string> {
  const [open, close] = [`<!--${name}`, `${name}-->`];
  for (let pos = 0; ;) {
    const start = text.indexOf(open, pos);
    const end = start === -1 ? -1 : text.indexOf(close, start + open.length);
    if (end === -1) return;
    pos = end + close.length;
    yield text.slice(start + open.length, end);
  }
}

/** The first `<!--NAME {json} NAME-->` block `read` accepts; null without one. Linear in the text, never throws on bad JSON. */
export function readFence<T>(text: string, name: string, read: (block: object) => T | null): T | null {
  for (const body of fenceBodies(text, name)) {
    let block: object | null;
    try { block = asObject(JSON.parse(body)); } catch { continue; }
    const value = block ? read(block) : null;
    if (value !== null) return value;
  }
  return null;
}

/** The text without these blocks, unreadable ones too. Linear in the text. */
export function withoutFences(text: string, name: string): string {
  const [open, close] = [`<!--${name}`, `${name}-->`];
  let out = '';
  let pos = 0;
  for (;;) {
    const start = text.indexOf(open, pos);
    const end = start === -1 ? -1 : text.indexOf(close, start + open.length);
    if (end === -1) return (out + text.slice(pos)).trim();
    out += text.slice(pos, start);
    pos = end + close.length;
  }
}

/** The text up to a `<!--NAME` that nothing closes; closed blocks have to be out already (`withoutFences`). */
export function withoutOpenFence(text: string, name: string): string {
  const start = text.indexOf(`<!--${name}`);
  return start === -1 ? text : text.slice(0, start).trimEnd();
}

/** For an answer that is still being written: no block shows, not a closed one, not an open one, not the beginning of one at the very end. Linear. */
export function withoutComments(text: string): string {
  let out = '';
  let pos = 0;
  for (;;) {
    const start = text.indexOf('<!--', pos);
    if (start === -1) return out + text.slice(pos).replace(/<(?:!-?)?$/, '');
    out += text.slice(pos, start);
    const end = text.indexOf('-->', start + 4);
    if (end === -1) return out;
    pos = end + 3;
  }
}
