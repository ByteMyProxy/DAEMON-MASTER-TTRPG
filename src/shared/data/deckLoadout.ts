/**
 * The programs of a stored deck loadout entry the character still owns, in stored order: each owned row covers one
 * entry of its name, so a sold program (or a sold second copy) is left out. Names match trimmed and case-insensitively.
 */
export function ownedLoadout(programs: readonly string[], ownedNames: readonly string[]): string[] {
  const key = (name: string) => name.trim().toLowerCase();
  const left = new Map<string, number>();
  for (const name of ownedNames) left.set(key(name), (left.get(key(name)) ?? 0) + 1);
  return programs.filter((name) => {
    const n = left.get(key(name)) ?? 0;
    if (n === 0) return false;
    left.set(key(name), n - 1);
    return true;
  });
}
