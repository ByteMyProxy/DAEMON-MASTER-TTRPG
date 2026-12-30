import { useEffect } from 'react';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCombatStore } from '@/state/combatStore';
import { useNpcStore } from '@/state/npcStore';
import { askTreater, isInFight, treaterNumbers, type HelperSkill } from '@shared/combat/care';
import { npcRoleText } from '@shared/data/npcRole';
import type { NpcRow } from '@shared/types/npc';

/** Who helps, and what the player typed for the numbers nobody stored. `id`: an NPC, SELF or '' (not chosen). */
export interface Treater { id: string; tech: string; level: string }
export const SELF = 'self';
export const NO_TREATER: Treater = { id: '', tech: '', level: '' };

const whole = (text: string): number | undefined => (/^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : undefined);

/** #534: the NPCs of the campaign who are not in the fight, those with the Role that does this work first; read from the server when nothing has read them yet. */
export function useTreaters(campaignId: string, first: 'Medtech' | 'Tech' = 'Medtech'): NpcRow[] {
  const { npcs, fetch } = useNpcStore();
  const fighters = useCombatStore((s) => s.encounter?.combatants);
  useEffect(() => {
    const { npcs: known, isLoading } = useNpcStore.getState();
    if (known.length === 0 && !isLoading) void fetch(campaignId);
  }, [campaignId, fetch]);
  return npcs.filter((n) => n.campaign_id === campaignId && !isInFight(n, fighters ?? []))
    .sort((a, b) => Number(b.role === first) - Number(a.role === first) || a.name.localeCompare(b.name));
}

/** Why the button is off; null when this helper can do it. */
export function treaterProblem(treater: Treater, npc: NpcRow | undefined, skill: HelperSkill): string | null {
  if (treater.id === SELF) return null; // the server knows the character's own numbers
  if (!npc) return 'Choose who helps';
  const ask = askTreater(npc, skill);
  if (ask.tech && !(Number(whole(treater.tech) ?? 0) >= 1 && whole(treater.tech)! <= 20)) return 'Nobody entered their TECH: type it, 1 to 20';
  if (ask.level && !ask.never && !((whole(treater.level) ?? -1) >= 0 && whole(treater.level)! <= 10)) return `Nobody entered their ${skill}: type the level, 0 to 10`;
  const numbers = treaterNumbers(npc, skill, { tech: whole(treater.tech), level: whole(treater.level) });
  return typeof numbers === 'string' ? numbers : null;
}

/** What the request says about the helper: only what nobody stored goes along. */
export function treaterBody(treater: Treater, npc: NpcRow | undefined, skill: HelperSkill): Record<string, unknown> {
  if (treater.id === SELF || !npc) return {};
  const ask = askTreater(npc, skill);
  return { treater_id: npc.id, ...(ask.tech ? { actor_tech: whole(treater.tech) } : {}), ...(ask.level ? { skill_level: whole(treater.level) } : {}) };
}

interface TreaterPickerProps {
  npcs: NpcRow[];
  value: Treater;
  onChange: (next: Treater) => void;
  /** Absent while no Skill is chosen: no numbers are asked for. */
  skill?: HelperSkill;
  /** Whether the character can do it themselves. */
  self: boolean;
}

/** Who treats, stabilizes or repairs: the character, or an NPC of the campaign with the numbers stored for them. */
export function TreaterPicker({ npcs, value, onChange, skill, self }: TreaterPickerProps) {
  const npc = npcs.find((n) => n.id === value.id);
  const ask = npc && skill ? askTreater(npc, skill) : null;
  return (
    <div className="space-y-2">
      <Select value={value.id} onValueChange={(id) => onChange({ id, tech: '', level: '' })}>
        <SelectTrigger aria-label="Who helps"><SelectValue placeholder="Who helps" /></SelectTrigger>
        <SelectContent>
          {self && <SelectItem value={SELF}>Yourself</SelectItem>}
          {npcs.map((n) => <SelectItem key={n.id} value={n.id}>{[n.name, npcRoleText(n)].filter(Boolean).join(', ')}</SelectItem>)}
        </SelectContent>
      </Select>
      {npcs.length === 0 && <p className="text-xs text-muted-foreground">Anybody else who helps has to be in your NPC list (NPCs window).</p>}
      {ask && (ask.tech || (ask.level && !ask.never)) && (
        <div className="grid grid-cols-2 gap-2">
          {ask.tech && <Input value={value.tech} inputMode="numeric" maxLength={2} onChange={(e) => onChange({ ...value, tech: e.target.value })} placeholder="Their TECH" aria-label="Their TECH" />}
          {ask.level && !ask.never && <Input value={value.level} inputMode="numeric" maxLength={2} onChange={(e) => onChange({ ...value, level: e.target.value })} placeholder={`Their ${skill}`} aria-label={`Their ${skill} level`} />}
        </div>
      )}
    </div>
  );
}
