import { createElement, Fragment, type ReactElement } from 'react';
import { CombatantDetails } from '@/components/combat/board/CombatantDetails';
import { ContactCards } from '@/components/combat/board/ContactCards';
import { FightSetup } from '@/components/combat/board/FightSetup';
import { LastResult } from '@/components/combat/board/LastResult';
import { StatusBar } from '@/components/combat/board/StatusBar';
import { TurnOrder } from '@/components/combat/board/TurnOrder';
import { useCombatStore } from '@/state/combatStore';
import type { EncounterView } from '@shared/types/combat';

/** The frame of the Combat Board around the forms, for the store's fight or a given one. */
export function Board({ campaignId, encounter, name = '[EXAMPLE] V' }: { campaignId: string; encounter?: EncounterView; name?: string }): ReactElement {
  const s = useCombatStore();
  const view = encounter ?? s.encounter;
  return createElement(Fragment, null,
    createElement(StatusBar, { campaignId, name, status: s.status?.armor ? s.status : null, encounter: view }),
    createElement(FightSetup, { campaignId, name, encounter: view }),
    view && createElement(TurnOrder, { encounter: view }),
    createElement(ContactCards, { campaignId, encounter: view }));
}

/** What the details dialog shows, for everybody at once. */
export const allDetails = (campaignId: string, encounter: EncounterView): ReactElement => createElement(Fragment, null,
  ...encounter.combatants.map((c) => createElement(CombatantDetails, { key: c.id, campaignId, encounter, id: c.id, status: null, close: () => {} })));

/** The store shows the fight a form is drawn for, as it always does in the app: results of any other are dropped. */
export function inFight<T extends ReactElement>(form: T): T {
  const { encounter } = form.props as { encounter?: EncounterView | null };
  if (encounter) useCombatStore.setState({ logFor: encounter.id });
  return form;
}

/** A form with the Last result panel next to it, as on the board. */
export const withResult = (campaignId: string, form: ReactElement): ReactElement => createElement(Fragment, null, inFight(form), createElement(LastResult, { campaignId }));

/** Nobody chosen, nothing done yet. */
export const resetBoard = (): void => {
  localStorage.clear();
  useCombatStore.setState({ encounter: null, actorId: null, targetId: null, last: null, combatLog: [], logFor: null });
};

export const logText = (): string => useCombatStore.getState().combatLog.map((l) => l.text).join('\n');
