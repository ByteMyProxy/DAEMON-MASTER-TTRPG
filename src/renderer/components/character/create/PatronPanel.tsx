import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { PATRON_INSTALL, PATRON_KINDS, PATRON_NAME_MAX } from '@shared/data/patron';
import type { PatronKind } from '@shared/data/patron';
import type { Cyberware } from '@shared/types/gamedata';
import { PATRON_CYBERWARE_BUDGET, findCatalogByName } from './compliance';
import { parseDiceExpression } from './diceUtils';
import type { StepProps } from './WizardShell';

const NONE = 'none';

/** #483 (Core PDF p.119-120): opt in to a patron who pays for cyberware. `catalog` is the unfiltered cyberware list. */
export function PatronPanel({ state, dispatch, catalog }: Pick<StepProps, 'state' | 'dispatch'> & { catalog: readonly Cyberware[] }) {
  const { patron } = state.character;
  const link = findCatalogByName(catalog, PATRON_INSTALL);

  const pick = (value: string) => {
    if (value === NONE) {
      dispatch({ type: 'SET_PATRON', patron: null });
      return;
    }
    dispatch({
      type: 'SET_PATRON',
      patron: { ...patron, kind: value as PatronKind },
      install: link && { name: link.name, type: link.type, humanity_cost: parseDiceExpression(link.humanity_loss).preset, active: true },
    });
  };

  return (
    <div className="rounded-none border border-border bg-surface px-3 py-2 space-y-2 text-sm">
      <div className="flex items-center gap-2 flex-wrap">
        <span id="patron-label" className="text-text-muted">Patron</span>
        <Select value={patron?.kind ?? NONE} onValueChange={pick}>
          <SelectTrigger aria-labelledby="patron-label" className="h-8 w-60"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>No patron</SelectItem>
            {PATRON_KINDS.map((k) => <SelectItem key={k.id} value={k.id} disabled={!link}>{k.label}</SelectItem>)}
          </SelectContent>
        </Select>
        {patron && (
          <Input
            aria-label="Patron name"
            placeholder="Name (optional)"
            className="h-8 w-60"
            maxLength={PATRON_NAME_MAX}
            value={patron.name ?? ''}
            onChange={(e) => dispatch({ type: 'SET_PATRON', patron: { ...patron, name: e.target.value } })}
          />
        )}
      </div>
      <p className={`text-xs ${patron ? 'text-warning' : 'text-text-muted'}`}>
        A patron pays for {PATRON_CYBERWARE_BUDGET}eb of cyberware and a mandatory {PATRON_INSTALL}. In return you work for them
        with no end date, and they hold something over you that you may not know about (Core PDF p.119-120). You cannot undo
        this after creation. Money they don't spend is lost, and selling what they paid for gives you nothing.
      </p>
      {!link && <p className="text-xs text-text-muted">{PATRON_INSTALL} is not in the catalog, so no patron can be chosen.</p>}
    </div>
  );
}
