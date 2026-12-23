import { useId } from 'react';
import type { KitItem, KitPart } from '@shared/data/roleKits';
import { KIT_MISSING_TEXT } from './compliance';
import { chosenKitItems, wizardKit } from './kitState';
import { activeGuidedMethod } from './wizardState';
import type { StepProps } from './WizardShell';

const TITLES: Record<KitPart, string> = { weapons: 'Weapons and armor', outfit: 'Outfit', cyberware: 'Cyberware' };
const PAGES: Record<KitPart, number> = { weapons: 99, outfit: 104, cyberware: 118 };

/** An ammunition entry shows its printed text: it names the weapon the rounds are for. */
export function kitItemText(item: KitItem): string {
  if (item.label) return item.label;
  return `${item.name}${item.slot ? ` (${item.slot})` : ''}${item.quantity > 1 ? ` x${item.quantity}` : ''}`;
}

/** #486: the starting kit of a guided character's role: the fixed items and one radio group per pick-one entry. */
export function KitPanel({ state, dispatch, parts }: Pick<StepProps, 'state' | 'dispatch'> & { parts: readonly KitPart[] }) {
  const id = useId();
  if (!activeGuidedMethod(state)) return null;
  const { role } = state.character;
  const kit = wizardKit(state);
  if (!role || !kit) {
    return (
      <p role="status" className="text-warning text-sm">
        {role ? `${KIT_MISSING_TEXT}.` : 'Pick a role in Basics first: the starting kit comes from it.'}
      </p>
    );
  }
  return (
    <section aria-label="Starting kit" className="rounded-none border border-neon-cyan/40 bg-surface px-3 py-2 space-y-3 text-sm">
      <div>
        <h3 className="font-bold text-text">Starting kit: {role}</h3>
        <p className="text-xs text-text-muted">
          Free, and yours in full. What you add below is paid from your extra cash. Selling kit items gives no money.
        </p>
      </div>
      {parts.map((part) => {
        let pick = 0;
        const fixed = kit[part].filter((e) => e.length === 1).map(([item]) => kitItemText(item));
        return (
          <div key={part} className="space-y-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-text-muted">
              {TITLES[part]} <span className="normal-case">(Core PDF p.{PAGES[part]})</span>
            </h4>
            {fixed.length > 0 && <p className="text-text">{fixed.join(', ')}</p>}
            {kit[part].filter((e) => e.length > 1).map((options) => {
              const entry = pick++;
              const chosen = state.character.kit_choices?.[part][entry] ?? -1;
              return (
                <fieldset key={entry} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <legend className={`float-left text-xs ${chosen < 0 ? 'text-warning' : 'text-text-muted'}`}>Pick one:</legend>
                  {options.map((option, i) => (
                    <label key={i} className="flex items-center gap-1.5 text-text cursor-pointer">
                      <input
                        type="radio"
                        name={`${id}-${part}-${entry}`}
                        checked={chosen === i}
                        onChange={() => dispatch({ type: 'SET_KIT_CHOICE', part, entry, option: i })}
                        className="accent-neon-cyan"
                      />
                      {kitItemText(option)}
                    </label>
                  ))}
                </fieldset>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}

/** The kit's armor on the armor step, where only bought armor is picked. */
export function KitArmorNote({ state }: Pick<StepProps, 'state'>) {
  const armor = chosenKitItems(state).filter((i) => i.category === 'armor').map(kitItemText);
  if (armor.length === 0) return null;
  return (
    <p className="rounded-none border border-neon-cyan/40 bg-surface px-3 py-2 text-sm text-text">
      Your starting kit already has {armor.join(', ')}. Armor you buy here is worn instead; the kit piece goes into your gear.
    </p>
  );
}
