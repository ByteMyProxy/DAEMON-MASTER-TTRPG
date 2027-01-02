import { useEffect, useState } from 'react';
import { passedText } from '@/lib/livingText';
import { apiClient } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { NO_TREATER, SELF, TreaterPicker, treaterBody, treaterProblem, useTreaters, type Treater } from './TreaterPicker';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ModifierPicker } from '@/components/dice/ModifierPicker';
import { LuckSpinner } from '@/components/dice/LuckSpinner';
import { luckChanged, luckToSpend, useLuckPoints, useLuckPool, withLuck } from '@/lib/luckPool';
import { EMPTY_PICKER, buildRequestTerms } from '@/lib/modifierForm';
import type { ModifierPickerState } from '@/lib/modifierForm';
import { repairDoneText, repairRuleText, repairStartText } from '@/lib/repairText';
import { timePassed } from '@/lib/campaignCharacter';
import { PASS_HOURS_MAX, hoursText } from '@shared/data/itemRepair';
import type { RepairView } from '@shared/data/itemRepair';
import type { CombatStatus, PassTimeResult, RepairResult } from '@shared/types/combat';

interface RepairPanelProps {
  campaignId: string;
  status: CombatStatus | null;
  setLastResult: (result: RepairResult, logEntry: string, campaignId: string) => void;
}

/** Repairing armor, shields, cyberware (#495) and vehicles (#588): the check, the hours of work left and the time that passes. */
export function RepairPanel({ campaignId, status, setLastResult }: RepairPanelProps) {
  const [picked, setPicked] = useState<string | null>(null);
  const [who, setWho] = useState<Treater>({ ...NO_TREATER, id: SELF });
  const helpers = useTreaters(campaignId, 'Tech');
  const helper = helpers.find((n) => n.id === who.id);
  const byOther = who.id !== SELF;
  const [pane, setPane] = useState(0);
  const [picker, setPicker] = useState<ModifierPickerState>(EMPTY_PICKER);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pool = useLuckPool(campaignId);
  const [points, setPoints] = useLuckPoints(campaignId);

  const repairs = status?.repairs ?? [];
  const item: RepairView | undefined = repairs.find((r) => r.inventory_id === picked) ?? repairs[0];
  useEffect(() => setWho((w) => ({ ...w, level: '' })), [item?.skill]); // a typed level is of that skill
  const window = item?.windows ? item.windows.find((w) => w === pane) ?? item.windows[0] : undefined; // #593
  const problem = item?.skill ? treaterProblem(who, helper, item.skill) : null;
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
      await timePassed(campaignId).catch(() => undefined);
      setBusy(false);
    }
  };

  const start = (target: RepairView) => {
    const built = buildRequestTerms(picker.selected, picker.manual);
    if (!built.ok) return setError(built.error);
    const spend = byOther ? 0 : luckToSpend(points, pool);
    void run(async () => {
      try {
        const result = await apiClient.post<RepairResult>('/api/game/repair', withLuck({
          campaign_id: campaignId, inventory_id: target.inventory_id, ...(window === undefined ? {} : { window }), ...(target.skill ? { skill: target.skill, ...treaterBody(who, helper, target.skill) } : {}),
          ...(built.terms.length > 0 ? { modifiers: built.terms } : {}),
        }, spend));
        const text = repairStartText(result);
        setLastResult(result, text, campaignId);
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
      `${hoursText(done.hours)} passed.`, ...done.repairs.map(repairDoneText),
      ...(ended > 0 ? [`${ended} Quick Fix${ended === 1 ? '' : 'es'} ended: the injury is back.`] : []),
      ...(done.stopped || done.exposure || done.stasis_over || done.living?.length ? [passedText(done)] : []), // #618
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
            {r.name}{r.job!.window !== undefined && `, window ${r.job!.window}`}: {hoursText(r.job!.hours)} of work left{r.job!.helper && `, by ${r.job!.helper.name}`}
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

      {!item && <p className="text-sm text-muted-foreground">No damaged armor, shield, cyberware, vehicle or bulletproof glass.</p>}
      {item && (
        <>
          <Select value={item.inventory_id} onValueChange={setPicked}>
            <SelectTrigger aria-label="Item to repair"><SelectValue /></SelectTrigger>
            <SelectContent>
              {repairs.map((r) => <SelectItem key={r.inventory_id} value={r.inventory_id}>{r.name} ({r.state})</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{item.problem ?? repairRuleText(item)}</p>
          {!item.job && !item.problem && item.skill && (
            <>
              {item.windows && item.windows.length > 1 && (
                <label className="flex items-center gap-2 text-sm">
                  Window
                  <select className="bg-transparent border border-border py-1 pl-2 pr-8 text-sm" value={window} disabled={busy} onChange={(e) => setPane(Number(e.target.value))}>
                    {item.windows.map((w) => <option key={w} value={w}>{w}</option>)}
                  </select>
                </label>
              )}
              <TreaterPicker npcs={helpers} value={who} onChange={setWho} skill={item.skill} self />
              {!byOther && <LuckSpinner pool={pool} points={points} onChange={setPoints} disabled={busy} />}
              <ModifierPicker state={picker} onChange={setPicker} />
              {problem && <p className="text-xs text-muted-foreground">{problem}</p>}
              <Button disabled={busy || problem !== null || (!byOther && status?.gm_controlled === true)} onClick={() => start(item)}>{busy ? '…' : 'Roll the repair check'}</Button>
            </>
          )}
        </>
      )}
      {notice && <p className="text-sm" role="status">{notice}</p>}
      {error && <p className="text-danger text-sm" role="alert">{error}</p>}
    </div>
  );
}
