import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import type { CatalogAvailability } from '@/components/catalog/catalogAvailability';
import type { NpcTemplate } from '@shared/combat/statBlocks';
import type { NpcTier } from '@shared/types/gamedata';

const TIER_TEXT: Readonly<Record<NpcTier, string>> = { mook: 'Mooks', lieutenant: 'Lieutenants', mini_boss: 'Mini Bosses', boss: 'Bosses' };

interface Props {
  templates: readonly NpcTemplate[];
  availability: CatalogAvailability;
  /** The name of a block, or the value of one of `also`; '' for none. */
  value: string;
  onChange: (value: string) => void;
  /** Text of the choice that stands for none. */
  none: string;
  also?: { label: string; options: readonly { value: string; label: string }[] };
}

/** #634: a stock opponent by name, grouped by how dangerous they are. */
export function StatBlockPicker({ templates, availability, value, onChange, none, also }: Props) {
  const groups = [
    ...(also && also.options.length > 0 ? [also] : []),
    ...(Object.keys(TIER_TEXT) as NpcTier[]).map((tier) => ({ label: TIER_TEXT[tier], options: templates.filter((t) => t.tier === tier).map((t) => ({ value: t.name, label: t.name })) })),
    { label: 'Others', options: templates.filter((t) => !t.tier).map((t) => ({ value: t.name, label: t.name })) },
  ].filter((g) => g.options.length > 0);
  if (groups.length === 0) return <CatalogNotice availability={availability === 'ready' ? 'empty' : availability} label="stat blocks" />;
  return (
    <select
      aria-label="Stat block" value={value} onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-sm border border-border bg-muted px-2 py-1.5 text-sm text-text-primary focus:border-neon-cyan/40 focus:outline-none"
    >
      <option value="">{none}</option>
      {groups.map((g) => (
        <optgroup key={g.label} label={g.label}>
          {g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </optgroup>
      ))}
    </select>
  );
}
