/** Normalises a filename to slug form (lowercase, hyphen-separated). Hint matching lives in `sourcebookRegistry.ts`. */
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
