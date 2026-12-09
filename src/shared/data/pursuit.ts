/** #395: pursuit list bounds (the `pursuing_ice` schema `maxItems`). */
export const PURSUIT_LIST_MAX = 20;

type PursuitNode = { name: string; status: string; pursuing?: boolean };
type PursuitFloor = { ice?: ReadonlyArray<PursuitNode> };

/** #369: an active node flagged as pursuing; every one acts at end of turn (RAW, no cap). */
export function isPursuer(node: PursuitNode): boolean {
  return node.status === 'active' && node.pursuing === true;
}

/** Active pursuing nodes in floor order: the first PURSUIT_LIST_MAX names and the count of the rest (#395; every one still acts). */
export function pursuitSummary(floors: readonly PursuitFloor[]): { names: string[]; more: number } {
  const names: string[] = [];
  let more = 0;
  for (const floor of floors) {
    if (!Array.isArray(floor?.ice)) continue;
    for (const node of floor.ice) {
      if (!isPursuer(node)) continue;
      if (names.length < PURSUIT_LIST_MAX) names.push(node.name);
      else more++;
    }
  }
  return { names, more };
}

/** Banner text: names joined with `, `, then ` +<n> more` when n > 0. */
export function pursuitText(names: readonly string[], more: number): string {
  return names.join(', ') + (more > 0 ? ` +${more} more` : '');
}
