/**
 * #460: half a surrogate pair becomes U+FFFD; whole characters are never touched (with the `u` flag a pair is one code
 * point). ChromaDB and TEI refuse a whole request over one such half, so text on its way to them goes through this.
 */
export function wellFormed(text: string): string {
  return text.replace(/\p{Surrogate}/gu, '\uFFFD');
}
