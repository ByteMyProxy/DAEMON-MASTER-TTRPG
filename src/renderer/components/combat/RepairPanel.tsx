import { useState } from 'react';
import { apiClient } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ModifierPicker } from '@/components/dice/ModifierPicker';
import { LuckSpinner } from '@/components/dice/LuckSpinner';
import { luckChanged, luckToSpend, useLuckPoints, useLuckPool, withLuck } from '@/lib/luckPool';
import { EMPTY_PICKER, buildRequestTerms } from '@/lib/modifierForm';
import type { ModifierPickerState } from '@/lib/modifierForm';
import { repairDoneText, repairRuleText, repairStartText } from '@/lib/repairText';
import { useInventoryStore } from '@/state/inventoryStore';
import { PASS_HOURS_MAX, hoursText } from '@shared/data/itemRepair';
import type { RepairView } from '@shared/data/itemRepair';
import type { CombatStatus, PassTimeResult, RepairResult } from '@shared/types/combat';

interface RepairPanelProps {
  campaignId: string;
  status: CombatStatus | null;
  setLastResult: (result: RepairResult, logEntry: string) => void;
  fetchStatus: (campaignId: string) => Promise<void>;
}

const intIn = (text: string, min: number, max: number): number | null => {
  const n = Number(text.trim());
  return text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : null;
};

/** Repairing armor, shields and cyberware (#495): the check, the hours of work left and the time that passes. */
export function RepairPanel({ campaignId, status, setLastResult, fetchStatus }: RepairPanelProps) {
  const [picked, setPicked] = useState<string | null>(null);
  const [byOther, setByOther] = useState(false);
  const [tech, setTech] = useState('');
  const [level, setLevel] = useState('');
  const [picker, setPicker] = useState<ModifierPickerState>(EMPTY_PICKER);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pool = useLuckPool(campaignId);
  const [points, setPoints] = useLuckPoints(campaignId);

  const repairs = status?.repairs ?? [];
  const item: RepairView | undefined = repairs.find((r) => r.inventory_id === picked) ?? repairs[0];
  const open = repairs.filter((r) => r.job);

  /** Runs one request, then reads the status again, and the sheet's rows when they are this character's. */
  const run = async (act: () => Promise<string>) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      setNotice(await act());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      await fetchStatus(campaignId).catch(() => undefined);
      const { items, fetchInventory } = useInventoryStore.getState();
      const id = status?.inventory_character_id;
      if (id && items[0]?.character_id === id) await fetchInventory(id).catch(() => undefined);
      setBusy(false);
    }
  };

  const start = (target: RepairView) => {
    const built = buildRequestTerms(picker.selected, picker.manual);
    if (!built.ok) return setError(built.error);
    const helper = byOther ? { actor_tech: intIn(tech, 1, 20), skill_level: intIn(level, 0, 10) } : {};
    if (Object.values(helper).includes(null)) return setError(`TECH must be 1–20 and ${target.skill} 0–10`);
    const spend = byOther ? 0 : luckToSpend(points, pool);
    void run(async () => {
      try {
        const result = await apiClient.post<RepairResult>('/api/game/repair', withLuck({
          campaign_id: campaignId, inventory_id: target.inventory_id, skill: target.skill, ...helper,
          ...(built.terms.length > 0 ? { modifiers: built.terms } : {}),
        }, spend));
        const text = repairStartText(result);
        setLastResult(result, text);
        setPicker(EMPTY_PICKER);
        return text;
      } finally {
        if (spend > 0) {
          setPoints(0);
          luckChanged(campaignId);
        }
      }
    });
  };

  const pass = (hours: number) => void run(async () => {
    const done = await apiClient.post<PassTimeResult>('/api/game/pass-time', { campaign_id: campaignId, hours });
    const ended = done.reverted.length;
    return [
      `${hoursText(hours)} passed.`, ...done.repairs.map(repairDoneText),
      ...(ended > 0 ? [`${ended} Quick Fix${ended === 1 ? '' : 'es'} ended: the injury is back.`] : []),
    ].join(' ');
  });

  const stop = (target: RepairView) => void run(async () => {
    await apiClient.post('/api/game/repair/cancel', { campaign_id: campaignId, inventory_id: target.inventory_id });
    return `Work on ${target.name} stopped. The hours spent are lost.`;
  });

  return (
    <div className="space-y-3">
      {open.map((r) => (
        <div key={r.inventory_id} className="flex flex-wrap items-center gap-2 text-sm">
          <span className="flex-1">
            {r.name}: {hoursText(r.job!.hours)} of work left
            {r.job!.failed && <span className="text-danger"> (the check failed: the work is wasted)</span>}
          </span>
          <Button size="sm" disabled={busy} onClick={() => pass(Math.min(r.job!.hours, PASS_HOURS_MAX))}>Let the time pass</Button>
          {!r.job!.failed && (
            <Button size="sm" variant="outline" disabled={busy} aria-label={`Stop the work on ${r.name}`} onClick={() => stop(r)}>Stop</Button>
          )}
        </div>
      ))}
      {open.length > 0 && (
        <p className="text-xs text-muted-foreground">A rest also counts as a day of work. Passing time alone does not heal.</p>
      )}

      {!item && <p className="text-sm text-muted-foreground">No damaged armor, shield or cyberware.</p>}
      {item && (
        <>
          <Select value={item.inventory_id} onValueChange={setPicked}>
            <SelectTrigger aria-label="Item to repair"><SelectValue /></SelectTrigger>
            <SelectContent>
              {repairs.map((r) => <SelectItem key={r.inventory_id} value={r.inventory_id}>{r.name} ({r.state})</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{item.problem ?? repairRuleText(item)}</p>
          {!item.job && !item.problem && (
            <>
              <Select value={byOther ? 'other' : 'self'} onValueChange={(v) => setByOther(v === 'other')}>
                <SelectTrigger aria-label="Who repairs it"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="self">The character repairs it</SelectItem>
                  <SelectItem value="other">Somebody else repairs it</SelectItem>
                </SelectContent>
              </Select>
              {byOther ? (
                <div className="flex gap-2">
                  <Input value={tech} onChange={(e) => setTech(e.target.value)} placeholder="TECH" aria-label="Repairer's TECH" className="w-24" />
                  <Input value={level} onChange={(e) => setLevel(e.target.value)} placeholder={`${item.skill} level`} aria-label="Repairer's skill level" className="flex-1" />
                </div>
              ) : (
                <LuckSpinner pool={pool} points={points} onChange={setPoints} disabled={busy} />
              )}
              <ModifierPicker state={picker} onChange={setPicker} />
              <Button disabled={busy} onClick={() => start(item)}>{busy ? '…' : 'Roll the repair check'}</Button>
            </>
          )}
        </>
      )}
      {notice && <p className="text-sm" role="status">{notice}</p>}
      {error && <p className="text-danger text-sm" role="alert">{error}</p>}
    </div>
  );
}
