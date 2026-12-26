import { useCombatStore } from '@/state/combatStore';
import type { ShortedView } from '@shared/types/combat';

export function shortedText(list: readonly ShortedView[]): string {
  return `Shorted out: ${list.map((s) => `${s.name}${s.last_round === undefined ? '' : ` (until the end of Round ${s.last_round})`}`).join(', ')}`;
}

/** #555: cyberware an EMP put out of order; the Cyberware tab of the sheet switches it. */
export function ShortedLine({ campaignId }: { campaignId: string }) {
  const shorted = useCombatStore((s) => (s.statusFor === campaignId ? s.status?.shorted : undefined));
  return shorted?.length ? <p className="text-xs text-warning">{shortedText(shorted)}</p> : null;
}
