import { useState } from 'react';
import { ChevronDown, ChevronUp, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { addBeat, canMove, draftOf, moveBeat, removeBeat, setBeat, type DraftBeat } from '@/lib/beatDraft';
import { useBeatChartStore } from '@/state/beatChartStore';
import { BEAT_KINDS, BEAT_LIMITS, MAX_BEATS } from '@shared/rules/beatChart';
import type { BeatType } from '@shared/types/session';
import { BEAT_LABELS } from './beatLabels';

/** #632: the player changes the chart, or writes one. The rules are the server's: what it refuses stays here to be put right. */
export function BeatEditor({ onClose }: { onClose: () => void }) {
  const { working, error, save } = useBeatChartStore();
  const [draft, setDraft] = useState<DraftBeat[]>(() => draftOf(useBeatChartStore.getState().chart));

  const row = (beat: DraftBeat, i: number) => {
    const id = `beat-${beat.key}`;
    const kinds = BEAT_KINDS[beat.type];
    const middle = beat.type === 'development' || beat.type === 'cliffhanger';
    const change = (what: Parameters<typeof setBeat>[2]) => setDraft((now) => setBeat(now, beat.key, what));
    return (
      <li key={beat.key} className="border border-border p-3 space-y-2">
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-text-muted w-6 shrink-0">{i + 1}</span>
          {middle ? (
            <Select value={beat.type} onValueChange={(type) => change({ type: type as BeatType })} disabled={working}>
              <SelectTrigger aria-label={`Type of beat ${i + 1}`} className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(['development', 'cliffhanger'] as const).map((type) => <SelectItem key={type} value={type}>{BEAT_LABELS[type]}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : <span className="text-sm font-semibold text-text">{BEAT_LABELS[beat.type]}</span>}
          {kinds && (
            <Select value={beat.kind} onValueChange={(kind) => change({ kind })} disabled={working}>
              <SelectTrigger aria-label={`Kind of ${BEAT_LABELS[beat.type]}`} className="w-52"><SelectValue placeholder="Choose a kind" /></SelectTrigger>
              <SelectContent>{kinds.map((kind) => <SelectItem key={kind} value={kind}>{kind}</SelectItem>)}</SelectContent>
            </Select>
          )}
          {middle && (
            <div className="ml-auto flex gap-1">
              <Button size="sm" variant="ghost" aria-label={`Move beat ${i + 1} up`} disabled={working || !canMove(draft, beat.key, -1)} onClick={() => setDraft(moveBeat(draft, beat.key, -1))}><ChevronUp className="w-4 h-4" /></Button>
              <Button size="sm" variant="ghost" aria-label={`Move beat ${i + 1} down`} disabled={working || !canMove(draft, beat.key, 1)} onClick={() => setDraft(moveBeat(draft, beat.key, 1))}><ChevronDown className="w-4 h-4" /></Button>
              <Button size="sm" variant="ghost" aria-label={`Remove beat ${i + 1}`} disabled={working} onClick={() => setDraft(removeBeat(draft, beat.key))}><Trash2 className="w-4 h-4" /></Button>
            </div>
          )}
        </div>
        <label htmlFor={`${id}-label`} className="block text-xs text-text-muted">
          Label
          <Input id={`${id}-label`} className="mt-1" value={beat.subtype} maxLength={BEAT_LIMITS.subtype} disabled={working} onChange={(e) => change({ subtype: e.target.value })} />
        </label>
        <label htmlFor={`${id}-summary`} className="block text-xs text-text-muted">
          What happens
          <textarea
            id={`${id}-summary`}
            className="mt-1 w-full border border-border bg-surface px-3 py-2 text-sm text-text"
            rows={2}
            value={beat.summary}
            maxLength={BEAT_LIMITS.summary}
            disabled={working}
            onChange={(e) => change({ summary: e.target.value })}
          />
        </label>
      </li>
    );
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-text-muted">Developments and Cliffhangers take turns between the Hook and the Climax. A beat is about half an hour of play.</p>
      <ol className="space-y-2">{draft.map(row)}</ol>
      <Button size="sm" variant="outline" disabled={working || draft.length >= MAX_BEATS} onClick={() => setDraft(addBeat(draft))}>Add a beat</Button>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={working} onClick={() => { useBeatChartStore.setState({ error: null }); onClose(); }}>Cancel</Button>
        <Button size="sm" disabled={working} onClick={() => { void save(draft).then((saved) => { if (saved) onClose(); }); }}>{working ? 'Saving...' : 'Save'}</Button>
      </div>
    </div>
  );
}
