import { qualityName } from '@shared/data/weaponQuality';
import { patronText } from '@shared/data/patron';
import type { WizardState } from './wizardState';

export type PurchaseStep = 3 | 4 | 5;

const POINTER = 'Chosen at creation; this is not the current inventory. To buy or sell items, use the Market and';

type Group = { title: string; items: string[] };

const nameOf = (entry: string | { name: string }): string => (typeof entry === 'string' ? entry : entry.name);

function groupsFor(state: WizardState, step: PurchaseStep): Group[] {
  const { character } = state;
  if (step === 3) {
    return [
      { title: 'Weapons', items: (character.weapons ?? []).map((w) => (typeof w === 'string' ? w : qualityName(w.name, w.quality))) },
      {
        title: 'Gear',
        items: (character.gear ?? []).map((g) =>
          typeof g !== 'string' && (g.quantity ?? 1) > 1 ? `${g.name} x${g.quantity}` : nameOf(g)),
      },
      { title: 'Programs and cyberdecks', items: state.programSelections.map(nameOf) },
      { title: 'Fashion', items: state.fashionItems.map(nameOf) },
    ];
  }
  if (step === 4) {
    // A legacy armor object holds one `name` for both locations.
    const legacy = (character.armor as { name?: string } | undefined)?.name;
    const { head, body, shield } = state.armorSelections;
    const one = (name: string | undefined) => (name ? [name] : []);
    return [
      { title: 'Head', items: one(head ?? legacy) },
      { title: 'Body', items: one(body ?? legacy) },
      { title: 'Shield', items: one(shield) },
    ];
  }
  const patron = patronText(character.patron);
  return [...(patron ? [{ title: 'Patron', items: [patron] }] : []), {
    title: 'Cyberware',
    items: (character.cyberware ?? []).map((c) => {
      if (typeof c === 'string') return c;
      const where = [c.location, c.installed_in && `in ${c.installed_in}`].filter(Boolean).join(', ');
      return where ? `${c.name} (${where})` : c.name;
    }),
  }];
}

/** #658: edit mode offers no purchase changes. Read-only list of what the character bought at creation. */
export function PurchasedItems({ state, step }: { state: WizardState; step: PurchaseStep }) {
  return (
    <div className="space-y-4">
      <p className="border border-border bg-surface px-3 py-2 text-sm text-text-muted">
        {POINTER} {step === 5 ? 'Cyberware' : 'Gear'} tabs of the character sheet.
      </p>
      {groupsFor(state, step).map(({ title, items }) => (
        <div key={title}>
          <h3 className="text-sm font-semibold text-neon-cyan uppercase tracking-wider mb-1">{title}</h3>
          {items.length === 0 ? (
            <p className="text-sm text-text-muted">None</p>
          ) : (
            <ul className="text-sm text-text space-y-0.5">
              {items.map((item, i) => <li key={i}>{item}</li>)}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
