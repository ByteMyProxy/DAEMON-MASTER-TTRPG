import { createContext, useContext } from 'react';
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis';
import { useCombatStore } from '@/state/combatStore';

/** #557: whether the GM plays the character of the sheet around it. A library character is always the player's. */
export const GmControlContext = createContext(false);
export const useGmControlledSheet = (): boolean => useContext(GmControlContext);

/** #557: whether the GM plays the campaign's character, from its combat status. */
export const useGmControlled = (campaignId: string | null | undefined): boolean =>
  useCombatStore((s) => campaignId != null && s.statusFor === campaignId && s.status?.gm_controlled === true);

/** Says why the buttons of the character are off (Core PDF p.232-233). */
export function GmControlNotice({ controlled }: { controlled: boolean }) {
  if (!controlled) return null;
  return (
    <div role="status" className="rounded-sm border border-danger/50 bg-danger/10 px-3 py-2 text-sm text-danger">
      {CONTROL_ERRORS.GM}. Humanity fell below 0. Therapy that brings it back above 0 gives you control again.
    </div>
  );
}
