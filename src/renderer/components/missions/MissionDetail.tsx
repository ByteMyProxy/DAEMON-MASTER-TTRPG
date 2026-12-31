import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { BEAT_LABELS } from '@/components/session/beatLabels';
import { useBeatChartStore } from '@/state/beatChartStore';
import { useMissionStore } from '@/state/missionStore';
import { useSessionStore } from '@/state/sessionStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import type { MissionView, ObjectiveView } from '@shared/rules/missions';
import { Settle } from './Settle';
import { TYPE_LABELS, aboutText, endText, moreText } from './missionLabels';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2">
      <h4 className="text-xs font-semibold text-neon-cyan/80 uppercase tracking-wider border-b border-border pb-1">{title}</h4>
      {children}
    </section>
  );
}

const More = ({ n }: { n: number }) => (n > 0 ? <p className="text-xs text-text-muted italic">{moreText(n)}</p> : null);

/** One objective; the player can tick it while the job is under way. */
function Objective({ missionId, objective: { n, text, status }, live }: { missionId: string; objective: ObjectiveView; live: boolean }) {
  const { writing, setObjective } = useMissionStore();
  const [done, failed] = [status === 'completed', status === 'failed'];
  return (
    <li className="flex items-start gap-2 text-sm">
      {live
        ? <label className="flex items-start gap-2 flex-1 min-w-0 text-text">
            <input type="checkbox" className="mt-1 accent-neon-cyan" checked={done} disabled={writing !== null} onChange={() => void setObjective(missionId, n, done ? 'pending' : 'completed')} />
            <span className={`break-words min-w-0 ${done ? 'line-through text-text-muted' : ''}`}>{text}</span>
          </label>
        : <span className="flex-1 min-w-0 break-words text-text">{text}</span>}
      {(failed || (!live && done)) && <span className={`text-xs ${failed ? 'text-danger' : 'text-neon-green'}`}>{failed ? 'Failed' : 'Done'}</span>}
      {live && !done && (
        <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={writing !== null} aria-label={`${failed ? 'Open again' : 'Mark as failed'}: ${text}`} onClick={() => void setObjective(missionId, n, failed ? 'pending' : 'failed')}>
          {failed ? 'Open again' : 'Mark failed'}
        </Button>
      )}
    </li>
  );
}

/** #632: where the running session is on its Beat Chart. */
function ThisSession({ sessionId }: { sessionId: string }) {
  const { sessionId: loaded, chart, loading, unread, planning, generating, load } = useBeatChartStore();
  const openWindow = useWindowManagerStore((s) => s.openWindow);
  useEffect(() => { if (useBeatChartStore.getState().sessionId !== sessionId) void load(sessionId); }, [sessionId, load]);
  const beat = chart?.beats[chart.current_index];
  const text = planning.has(sessionId) || generating.has(sessionId) ? 'Writing the Beat Chart...'
    : loaded !== sessionId || loading ? 'Loading...'
      : unread ? 'The Beat Chart could not be read.'
        : chart && beat ? `Beat ${chart.current_index + 1} of ${chart.beats.length}: ${BEAT_LABELS[beat.type]}` : 'This session has no Beat Chart.';
  return (
    <Section title="This session">
      <div className="flex items-center gap-2">
        <p className="text-sm text-text mr-auto">{text}</p>
        <Button size="sm" variant="outline" onClick={() => openWindow('sessionPlanner')}>Session Planner</Button>
      </div>
    </Section>
  );
}

export function MissionDetail({ mission, onGone }: { mission: MissionView; onGone: () => void }) {
  const { campaignId, writing, accept, decline } = useMissionStore();
  const session = useSessionStore((s) => s.currentSession);
  const [sure, setSure] = useState(false);
  const { status, people, complications, rewards, objectives } = mission;
  const [open, live] = [status === 'available', status === 'active'];

  return (
    <article className="space-y-4">
      <div>
        <h3 className="text-lg font-semibold text-text break-words">{mission.name}</h3>
        <p className="text-xs text-text-muted">{TYPE_LABELS[mission.type]} · {aboutText(mission)}</p>
        {!open && !live && <p className="text-sm text-text">{endText(mission)}</p>}
      </div>
      <Section title="Objectives">
        <ul className="space-y-1.5">{objectives.map((o) => <Objective key={o.n} missionId={mission.id} objective={o} live={live} />)}</ul>
        <More n={mission.objectives_unknown} />
      </Section>
      {people.length > 0 && (
        <Section title="People">
          <ul className="space-y-2">
            {people.map((p, i) => (
              <li key={i} className="text-sm">
                <p className="text-text break-words"><span className="font-semibold">{p.name}</span>{p.role && <span className="text-text-muted"> · {p.role}</span>}</p>
                {p.known.length > 0 && <ul className="list-disc pl-5 text-text-muted">{p.known.map((fact, k) => <li key={k} className="break-words">{fact}</li>)}</ul>}
                <More n={p.unknown} />
              </li>
            ))}
          </ul>
        </Section>
      )}
      {complications.length > 0 && <Section title="What went wrong"><ul className="list-disc pl-5 text-sm text-text">{complications.map((c, i) => <li key={i} className="break-words">{c}</li>)}</ul></Section>}
      {rewards.length > 0 && <Section title="On top of the pay"><ul className="list-disc pl-5 text-sm text-text">{rewards.map((r, i) => <li key={i} className="break-words">{r}</li>)}</ul></Section>}
      {live && session && !session.ended_at && session.campaign_id === campaignId && <ThisSession sessionId={session.id} />}
      {live && <Settle job={mission} />}
      {open && (
        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
          {sure && <p className="text-xs text-warning mr-auto self-center">It leaves the board for good.</p>}
          {sure && <Button size="sm" variant="ghost" disabled={writing !== null} onClick={() => setSure(false)}>Keep it</Button>}
          <Button size="sm" variant="outline" disabled={writing !== null} onClick={() => { if (sure) void decline(mission.id).then((gone) => { if (gone) onGone(); }); else setSure(true); }}>Turn it down</Button>
          <Button size="sm" disabled={writing !== null} onClick={() => void accept(mission.id)}>Take the job</Button>
        </div>
      )}
    </article>
  );
}
