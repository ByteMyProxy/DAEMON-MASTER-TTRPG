import { asObject } from './rawObject.js';

/** The first `<!--NAME {json} NAME-->` block `read` accepts; null without one. Linear in the text, never throws on bad JSON. */
export function readFence<T>(text: string, name: string, read: (block: object) => T | null): T | null {
  const [open, close] = [`<!--${name}`, `${name}-->`];
  let pos = 0;
  for (;;) {
    const start = text.indexOf(open, pos);
    const end = start === -1 ? -1 : text.indexOf(close, start + open.length);
    if (end === -1) return null;
    pos = end + close.length;
    let block: object | null;
    try { block = asObject(JSON.parse(text.slice(start + open.length, end))); } catch { continue; }
    const value = block ? read(block) : null;
    if (value !== null) return value;
  }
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
