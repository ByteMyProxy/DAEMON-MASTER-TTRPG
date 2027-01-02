import { AUDIENCES, type Audience } from '@shared/types/gamedata';
import { ACT_TEXT, AUDIENCE_TEXT, dislikes, IMPACT_ACTS, impactResult, type ImpactAct, type ImpactRequest, type impactDvs } from '@shared/rules/charismaticImpact';
import { impactPeople } from '@/lib/impact';
import type { NpcRow } from '@shared/types/npc';

interface ImpactPickerProps {
  value: ImpactRequest;
  onChange: (value: ImpactRequest) => void;
  dvs: ReturnType<typeof impactDvs>;
  npcs: readonly NpcRow[];
  disabled?: boolean;
}

const SELECT = 'w-full bg-void border border-border px-2 py-1 text-xs text-text-primary focus:outline-none focus:border-neon-green/50';

/** What a Charismatic Impact check is for (#504): who it is aimed at gives the DV. */
export function ImpactPicker({ value, onChange, dvs, npcs, disabled }: ImpactPickerProps) {
  const { act, audience, npc_id } = value;
  const audienceText = (a: Audience): string => {
    const row = dvs?.[a];
    return `${AUDIENCE_TEXT[a]}${row?.up_to ? ` (up to ${row.up_to})` : ''}${row ? `, DV ${row.dv}` : ''}`;
  };
  const people = impactPeople(act, npcs);
  const person = people.find((n) => n.id === npc_id);
  return (
    <div className="space-y-2" role="group" aria-label="Charismatic Impact">
      <select aria-label="What for" value={act} disabled={disabled} className={SELECT} onChange={(e) => onChange({ act: e.target.value as ImpactAct, audience })}>
        {IMPACT_ACTS.map((a) => <option key={a} value={a}>{ACT_TEXT[a]}</option>)}
      </select>
      <select aria-label="Audience" value={audience} disabled={disabled} className={SELECT} onChange={(e) => onChange({ act, audience: e.target.value as Audience })}>
        {AUDIENCES.map((a) => <option key={a} value={a}>{audienceText(a)}</option>)}
      </select>
      {audience === 'single' && (
        <select aria-label="Who" value={person?.id ?? ''} disabled={disabled} className={SELECT} onChange={(e) => onChange({ act, audience, ...(e.target.value ? { npc_id: e.target.value } : {}) })}>
          <option value="">{act === 'favor' ? 'A fan who is not on the list' : 'Somebody who is not on the list'}</option>
          {people.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
        </select>
      )}
      {act === 'win' && person && dislikes(person) && <p className="text-xs text-danger">{impactResult({ act, dislikes: true }, false, person.name)}</p>}
      <p className="text-xs text-text-muted">{act === 'favor' ? 'Only fans do favors. The GM says who is a fan, and whether the favor is within your rank.' : 'Whoever is won over is a fan from then on.'}</p>
    </div>
  );
}
