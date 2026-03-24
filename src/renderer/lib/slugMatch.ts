import registryData from '@shared/data/cyberpunk-red/sourcebook-registry.json';
import type { SourcebookRegistryEntry } from '@shared/types/sourcebook-registry';

const registry = registryData as SourcebookRegistryEntry[];

export function filenameToSlug(filename: string): string {
  return filename
    .replace(/\.pdf$/i, '')
    .replace(/[''`]/g, '')                     // strip apostrophes/possessives
    .replace(/([a-z])([A-Z])/g, '$1-$2')        // camelCase: lowerUpper → lower-Upper
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2') // acronym: REDVol → RED-Vol
    .replace(/([a-zA-Z])(\d)/g, '$1-$2')        // letter→digit: vol1 → vol-1
    .replace(/(\d)([a-zA-Z])/g, '$1-$2')        // digit→letter: 1v → 1-v
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function bestRegistryMatch(filename: string): SourcebookRegistryEntry | null {
  const normalized = filenameToSlug(filename);
  // 1. Exact slug match
  const exact = registry.find(e => e.slug === normalized);
  if (exact) return exact;
  // 2. Normalized string contains a registry slug (the filename is a superset of the slug).
  //    Return the longest (most specific) match to avoid matching 'black-chrome' when
  //    'black-chrome-plus' also matches. We do NOT check the reverse direction
  //    (e.slug.includes(normalized)) because short normalized strings like 'cyberpunk'
  //    would incorrectly match 'cyberpunk-red'.
  const containing = registry.filter(e => normalized.includes(e.slug));
  if (containing.length > 0) {
    return containing.reduce((a, b) => a.slug.length >= b.slug.length ? a : b);
  }
  // 3. Token overlap: require at least 2 matching tokens to avoid false positives
  //    on single common tokens like "cyberpunk" or "red".
  const tokens = normalized.split('-').filter(Boolean);
  let best: SourcebookRegistryEntry | null = null;
  let bestScore = 0;
  for (const entry of registry) {
    const entryTokens = entry.slug.split('-');
    const score = tokens.filter(t => entryTokens.includes(t)).length;
    if (score > bestScore) { bestScore = score; best = entry; }
  }
  return bestScore >= 2 ? best : null;
}
