import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { LuckSpinner } from '@/components/dice/LuckSpinner';
import { ModifierPicker } from '@/components/dice/ModifierPicker';
import { ambushLine, ambushText, canTakePart } from '@/lib/ambush';
import { apiClient } from '@/lib/api';
import { luckChanged, luckToSpend, useLuckPoints, useLuckPool } from '@/lib/luckPool';
import { EMPTY_PICKER, buildRequestTerms, type ModifierPickerState } from '@/lib/modifierForm';
import { useCombatStore } from '@/state/combatStore';
import type { AmbushResult, CombatantView, EncounterView } from '@shared/types/combat';

type Side = 'ambusher' | 'victim' | 'none';

/** #528: an ambush before Initiative (Core PDF p.400, FAQ p.3). Who hides from whom is the player's word; the server rolls and decides. */
export function AmbushPanel({ campaignId, encounter }: { campaignId: string; encounter: EncounterView }) {
  const setLastResult = useCombatStore((s) => s.setLastResult);
  const fetchEncounter = useCombatStore((s) => s.fetchEncounter);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<ReadonlyMap<string, Side>>(new Map());
  const [picker, setPicker] = useState<ModifierPickerState>(EMPTY_PICKER);
  const [luck, setLuck] = useLuckPoints(campaignId);
  const pool = useLuckPool(campaignId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ of: string; text: string } | null>(null);

  const line = ambushLine(encounter);
  const said = done?.of === encounter.id ? done.text : '';
  if (encounter.ambush) {
    return line ? (
      <div className="space-y-1 rounded border border-warning/50 p-2 text-sm" role="status">
        <p>{line}</p>
        {said && <p className="font-mono text-xs text-muted-foreground">{said}</p>}
      </div>
    ) : null;
  }
  const live = encounter.combatants.filter((c) => canTakePart(c, 'victim'));
  if (encounter.round !== null || live.length < 2) return null;

  // Without a choice the player's side hides from everybody else
  const sideOf = (c: CombatantView): Side => {
    const side = picked.get(c.id) ?? (c.kind === 'player' ? 'ambusher' : 'victim');
    return side === 'ambusher' && !canTakePart(c, 'ambusher') ? 'none' : side;
  };
  const on = (side: Side) => live.filter((c) => sideOf(c) === side);
  const [ambushers, victims] = [on('ambusher'), on('victim')];
  const player = live.find((c) => c.kind === 'player');
  const rolls = player !== undefined && sideOf(player) !== 'none' && !player.unconscious;
  const put = (id: string, side: Side, checked: boolean) => setPicked((m) => new Map(m).set(id, checked ? side : 'none'));

  const roll = async () => {
    const built = buildRequestTerms(picker.selected, picker.manual);
    if (!built.ok) { setError(built.error); return; }
    const spend = rolls ? luckToSpend(luck, pool) : 0;
    setBusy(true);
    setError('');
    try {
      const result = await apiClient.post<AmbushResult>(`/api/game/encounter/${encodeURIComponent(campaignId)}/ambush`, {
        ambushers: ambushers.map((c) => c.id), victims: victims.map((c) => c.id),
        ...(rolls && built.terms.length > 0 ? { modifiers: built.terms } : {}), ...(spend > 0 ? { luck_spent: spend } : {}),
      });
      const text = ambushText(result);
      setDone({ of: encounter.id, text });
      setLastResult(null, text, campaignId, encounter.id);
      setPicker(EMPTY_PICKER);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      await fetchEncounter(campaignId).catch(() => undefined);
      if (spend > 0) {
        setLuck(0);
        luckChanged(campaignId);
      }
      setBusy(false);
    }
  };

  const list = (side: 'ambusher' | 'victim', label: string) => (
    <fieldset className="space-y-1 rounded border border-border p-2 text-sm">
      <legend className="px-1 text-xs text-muted-foreground">{label}</legend>
      {live.filter((c) => canTakePart(c, side)).map((c) => (
        <label key={c.id} className="flex items-center gap-2">
          <Checkbox checked={sideOf(c) === side} onCheckedChange={(v) => put(c.id, side, v === true)} aria-label={`${c.name}: ${label}`} />
          {c.name}{c.kind === 'player' ? ' (you)' : ''}
          {side === 'victim' && c.unconscious && <span className="text-xs text-muted-foreground">Unconscious, notices nothing</span>}
        </label>
      ))}
    </fieldset>
  );

  return (
    <div className="space-y-2">
      <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>Ambush…</Button>
      {open && (
        <div className="space-y-2 rounded border border-border p-3">
          <p className="text-xs text-muted-foreground">
            Before Initiative: Stealth of everybody who hides against Perception of everybody they wait for; a tie is noticed. If nobody notices, each of them has one attack that is not dodged. If one does, everybody rolls Initiative.
          </p>
          <div className="grid grid-cols-2 gap-2">
            {list('ambusher', 'Lie in ambush')}
            {list('victim', 'Are ambushed')}
          </div>
          {rolls && (
            <>
              <div className="text-xs"><ModifierPicker state={picker} onChange={setPicker} /></div>
              <LuckSpinner pool={pool} points={luck} onChange={setLuck} disabled={busy} />
              <p className="text-xs text-muted-foreground">Modifiers and Luck go into your own roll.</p>
            </>
          )}
          <Button size="sm" className="w-full" disabled={busy || ambushers.length === 0 || victims.length === 0} onClick={() => void roll()}>{busy ? 'Rolling…' : 'Roll the ambush'}</Button>
          {error && <p className="text-danger text-sm" role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}
