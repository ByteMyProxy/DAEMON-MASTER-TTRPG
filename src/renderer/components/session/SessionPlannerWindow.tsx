import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useBeatChartStore } from '@/state/beatChartStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useSessionStore } from '@/state/sessionStore';
import { IDEA_MAX, SESSION_HOURS, beatsFor } from '@shared/rules/beatChart';
import type { BeatChart } from '@shared/types/session';
import { BeatEditor } from './BeatEditor';
import { BEAT_LABELS } from './beatLabels';

const LENGTHS = Array.from({ length: (SESSION_HOURS.max - SESSION_HOURS.min) * 2 + 1 }, (_, i) => SESSION_HOURS.min + i / 2);

/** Asks the model for a chart. `replaces`: there is one already, which goes. */
function GenerateForm({ replaces, onDone }: { replaces: boolean; onDone?: () => void }) {
  const { sessionId, generating, planning, working, generate } = useBeatChartStore();
  const [hours, setHours] = useState('4');
  const [idea, setIdea] = useState('');
  const busy = sessionId !== null && generating.has(sessionId);
  const writing = busy || (sessionId !== null && planning.has(sessionId)); // #24: a job was taken

  return (
    <div className="space-y-3 border border-border p-3">
      <div>
        <span id="planner-hours" className="text-xs text-text-muted">How long will you play?</span>
        <Select value={hours} onValueChange={setHours} disabled={busy}>
          <SelectTrigger aria-labelledby="planner-hours" className="mt-1"><SelectValue /></SelectTrigger>
          <SelectContent>{LENGTHS.map((h) => <SelectItem key={h} value={String(h)}>{`${h} hours (${beatsFor(h)} beats)`}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <label htmlFor="planner-idea" className="block text-xs text-text-muted">
        What should it be about? (optional)
        <textarea
          id="planner-idea"
          className="mt-1 w-full border border-border bg-surface px-3 py-2 text-sm text-text"
          rows={3}
          maxLength={IDEA_MAX}
          value={idea}
          disabled={busy}
          onChange={(e) => setIdea(e.target.value)}
        />
      </label>
      <p className="text-xs text-text-muted">The GM also takes your character and the missions under way into account. The chart shows everything that is planned.</p>
      {replaces && <p className="text-xs text-warning">The new chart takes the place of the one you have.</p>}
      <div className="flex justify-end gap-2">
        {onDone && <Button size="sm" variant="ghost" disabled={busy} onClick={onDone}>Cancel</Button>}
        <Button size="sm" disabled={writing || working} onClick={() => { void generate(Number(hours), idea).then((done) => { if (done) onDone?.(); }); }}>
          {writing ? 'Writing the chart...' : replaces ? 'Replace the chart' : 'Generate'}
        </Button>
      </div>
    </div>
  );
}

function ChartView({ chart, onEdit, onReplace }: { chart: BeatChart; onEdit: () => void; onReplace: () => void }) {
  const { working, move, finish } = useBeatChartStore();
  const { beats, current_index: now } = chart;
  const last = now === beats.length - 1;
  const over = last && beats[now].completed;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-text-muted mr-auto">{over ? 'All beats played' : `Beat ${now + 1} of ${beats.length}`}</span>
        {over
          ? <Button size="sm" variant="outline" disabled={working} onClick={() => void finish(false)}>Open again</Button>
          : <Button size="sm" variant="outline" disabled={working || now === 0} onClick={() => void move(-1)}>Step back</Button>}
        {!over && (last
          ? <Button size="sm" disabled={working} onClick={() => void finish(true)}>Mark as done</Button>
          : <Button size="sm" disabled={working} onClick={() => void move(1)}>Next beat</Button>)}
      </div>
      <ol className="space-y-2">
        {beats.map((beat, i) => {
          const current = i === now && !over;
          return (
            <li key={i} aria-current={current ? 'step' : undefined} className={`border p-3 ${current ? 'border-neon-cyan bg-neon-cyan/5' : 'border-border'} ${beat.completed && !current ? 'opacity-70' : ''}`}>
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-text-muted w-6 shrink-0">{i + 1}</span>
                <span className="text-sm font-semibold text-text">{BEAT_LABELS[beat.type]}{beat.kind ? `: ${beat.kind}` : ''}</span>
                <div className="ml-auto flex gap-1">
                  {beat.completed && <Badge variant="outline">Done</Badge>}
                  {current && <Badge>Current</Badge>}
                </div>
              </div>
              <p className="mt-1 text-sm text-text break-words">{beat.subtype}</p>
              <p className="text-sm text-text-muted break-words">{beat.summary}</p>
            </li>
          );
        })}
      </ol>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" disabled={working} onClick={onReplace}>Generate a new chart</Button>
        <Button size="sm" variant="outline" disabled={working} onClick={onEdit}>Edit</Button>
      </div>
    </div>
  );
}

/** The planner of one session; its key is the session's id, so a draft never moves to another one. */
function Planner({ sessionId }: { sessionId: string }) {
  const { sessionId: loaded, chart, loading, unread, generating, error, load } = useBeatChartStore();
  const [mode, setMode] = useState<'view' | 'edit' | 'generate'>('view');
  const busy = generating.has(sessionId);
  useEffect(() => { void load(sessionId); }, [sessionId, load]);

  if (loaded !== sessionId || loading) return <p className="text-sm text-text-muted">Loading...</p>;
  if (unread) {
    return (
      <div className="space-y-2">
        <p role="alert" className="text-sm text-danger">{error}</p>
        <Button size="sm" variant="outline" onClick={() => void load(sessionId)}>Try again</Button>
      </div>
    );
  }
  if (mode === 'edit' && !busy) return <BeatEditor onClose={() => setMode('view')} />;
  return (
    <div className="space-y-4">
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {chart && mode === 'view' && !busy && <ChartView chart={chart} onEdit={() => setMode('edit')} onReplace={() => setMode('generate')} />}
      {(!chart || mode === 'generate' || busy) && <GenerateForm replaces={chart !== null} onDone={chart ? () => setMode('view') : undefined} />}
      {!chart && !busy && <Button size="sm" variant="outline" onClick={() => setMode('edit')}>Write it yourself</Button>}
    </div>
  );
}

/** #632: the Beat Chart of the running session (Core PDF p.396-408). */
export function SessionPlannerWindow() {
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id);
  const { currentSession: running, error, fetchActiveSession } = useSessionStore();
  const currentSession = running?.campaign_id === campaignId ? running : null;
  const [starting, setStarting] = useState(false);
  const [asked, setAsked] = useState(false);

  async function begin(id: string) {
    setStarting(true);
    useSessionStore.setState({ error: null }); // an older error is not this one's
    await fetchActiveSession(id);
    setAsked(true);
    setStarting(false);
  }

  return (
    <div className="p-4 space-y-4 h-full overflow-y-auto">
      <div>
        <h2 className="text-lg font-bold text-text">Session Planner</h2>
        <p className="text-xs text-text-muted">The Beat Chart paces your session. The GM reads it and moves on when the story does.</p>
      </div>
      {!campaignId && <p className="text-sm text-text-muted">Activate a campaign first.</p>}
      {campaignId && !currentSession && (
        <div className="space-y-2">
          <p className="text-sm text-text-muted">No session is running.</p>
          {asked && error && <p role="alert" className="text-sm text-danger">The session could not be started.</p>}
          <Button size="sm" disabled={starting} onClick={() => void begin(campaignId)}>Begin a session</Button>
        </div>
      )}
      {campaignId && currentSession && <Planner key={currentSession.id} sessionId={currentSession.id} />}
    </div>
  );
}
