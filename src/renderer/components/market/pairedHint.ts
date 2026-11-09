const PER_PART: ReadonlyMap<string, string> = new Map([['cybereye', 'eye'], ['cyberleg', 'leg'], ['cyberarm', 'arm']]);

/** Cart hint for a paired cyberware line, worded from the piece it requires (unknown parent -> 'one per side'). */
export function pairedHint(requires: string | null | undefined): string {
  const part = requires ? PER_PART.get(requires.toLowerCase()) : undefined;
  return `paired: one per ${part ?? 'side'}`;
}
