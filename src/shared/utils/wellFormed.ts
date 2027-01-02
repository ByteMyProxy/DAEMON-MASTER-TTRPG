/**
 * #460: half a surrogate pair becomes U+FFFD; whole characters are never touched (with the `u` flag a pair is one code
 * point). ChromaDB and TEI refuse a whole request over one such half, so text on its way to them goes through this.
 */
export function wellFormed(text: string): string {
  return text.replace(/\p{Surrogate}/gu, '\uFFFD');
}

/** #460: `pos`, or one unit before it when it lies inside a surrogate pair. O(1), no allocation. */
export function safeCut(text: string, pos: number): number {
  return pos > 0 && (text.charCodeAt(pos) & 0xfc00) === 0xdc00 && (text.charCodeAt(pos - 1) & 0xfc00) === 0xd800 ? pos - 1 : pos;
}

/** #460: the first `max` units of a text, one less when the cut would split a pair. */
export function cutText(text: string, max: number): string {
  return text.slice(0, safeCut(text, max));
}
