// #24: the Mission Board: ask for a gig, take it, follow it and settle it. What a mission still hides is never here, only how much.
import { useEffect, useRef } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useWindowContext } from '@/components/layout/WindowFrame';
import { GigForm } from '@/components/missions/GigForm';
import { MissionDetail } from '@/components/missions/MissionDetail';
import { TYPE_LABELS, aboutText, endText } from '@/components/missions/missionLabels';
import { Button } from '@/components/ui/button';
import { useCampaignStore } from '@/state/campaignStore';
import { useGMContextStore } from '@/state/gmContextStore';
import { useMissionStore } from '@/state/missionStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import type { MissionView } from '@shared/rules/missions';

interface MissionsPageProps {
  missionId?: string;
  /** Changes with every link that is pressed, so the same link works again. */
  opened?: string;
}

const LIST = 'list';
const DETAIL = 'mission:';

function Group({ title, missions, about, empty, onChoose }: { title: string; missions: MissionView[]; about: (m: MissionView) => string; empty?: string; onChoose: (id: string) => void }) {
  if (missions.length === 0 && !empty) return null;
  return (
    <section aria-label={title}>
      <h3 className="text-xs font-semibold text-neon-cyan/80 uppercase tracking-wider border-b border-border pb-1.5">{title}</h3>
      {missions.length === 0 ? <p className="py-2 text-sm text-text-muted">{empty}</p> : (
        <ul>
          {missions.map((m) => (
            <li key={m.id}>
              <button type="button" onClick={() => onChoose(m.id)} className="w-full text-left px-2 py-2 hover:bg-neon-cyan/5 transition-colors">
                <span className="block text-sm text-text break-words">{m.name}</span>
                <span className="block text-xs text-text-muted">{TYPE_LABELS[m.type]} · {about(m)}</span>
                {m.objectives.length > 0 && <span className="block text-xs text-text line-clamp-2 break-words">{m.objectives[0].text}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function MissionsPage({ missionId, opened }: MissionsPageProps) {
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id);
  const { campaignId: held, board: stored, unread, note, load, clearNote } = useMissionStore();
  const board = held === campaignId ? stored : null;
  const { windowId, pushHistory, navigateHistory } = useWindowContext();
  const go = (to: string) => { clearNote(); pushHistory(to); };
  const route = useWindowManagerStore((s) => {
    const w = s.windows.find((win) => win.id === windowId);
    return w && w.historyIndex >= 0 ? w.history[w.historyIndex] ?? null : null;
  });

  useEffect(() => { if (campaignId) void load(campaignId); }, [campaignId, load]);

  // The first entry only of a new window: a restored one has its history. Asked for now, since a link may have been followed by then
  useEffect(() => {
    const w = useWindowManagerStore.getState().windows.find((win) => win.id === windowId);
    if (!w || w.historyIndex < 0) pushHistory(LIST);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const all = board ? [...board.open, ...board.under_way, ...board.ended] : [];
  const shown = route?.startsWith(DETAIL) ? all.find((m) => m.id === route.slice(DETAIL.length)) : undefined;

  // A link opens its job once, as soon as the board is there; one that is not on it leaves the list
  const followed = useRef<string | undefined>(undefined);
  useEffect(() => {
    const link = missionId && `${missionId}/${opened ?? ''}`;
    if (!board || !link || followed.current === link) return;
    followed.current = link;
    if (shown?.id !== missionId && all.some((m) => m.id === missionId)) go(`${DETAIL}${missionId}`);
  }); // `all` is new in every render

  // The GM is told which gig or job is open, by its id; the server looks the rest up
  const reading = shown && (shown.status === 'available' || shown.status === 'active') ? shown.id : undefined;
  useEffect(() => {
    const { registerContext, unregisterContext } = useGMContextStore.getState();
    if (!reading) return;
    registerContext('missions', { reading });
    return () => unregisterContext('missions');
  }, [reading]);

  const said = note && <p role={note.failed ? 'alert' : 'status'} className={`text-sm ${note.failed ? 'text-danger' : 'text-text'}`}>{note.text}</p>;
  const failedRead = unread && (
    <div className="flex items-center gap-2">
      <p role="alert" className="text-sm text-danger">The Mission Board could not be read.</p>
      <Button size="sm" variant="outline" onClick={() => { if (campaignId) void load(campaignId); }}>Try again</Button>
    </div>
  );

  return (
    <div className="p-4 space-y-4 h-full overflow-y-auto">
      <h2 className="text-lg font-bold text-text">Mission Board</h2>
      {!campaignId && <p className="text-sm text-text-muted">Activate a campaign first.</p>}
      {campaignId && failedRead}
      {campaignId && said}
      {campaignId && !board && !unread && <p className="text-sm text-text-muted">Loading...</p>}
      {campaignId && board && (shown ? (
        <>
          <button type="button" onClick={() => go(LIST)} className="flex items-center gap-1 text-xs text-neon-cyan"><ArrowLeft className="h-3 w-3" /> Back to the board</button>
          <MissionDetail key={shown.id} mission={shown} onGone={() => navigateHistory(-1)} />
        </>
      ) : (
        <>
          <Group title="Under way" missions={board.under_way} about={aboutText} onChoose={(id) => go(`${DETAIL}${id}`)} />
          <Group title="Open gigs" missions={board.open} about={aboutText} empty="No gigs on the board." onChoose={(id) => go(`${DETAIL}${id}`)} />
          <GigForm />
          <Group title="Finished" missions={board.ended} about={endText} onChoose={(id) => go(`${DETAIL}${id}`)} />
        </>
      ))}
    </div>
  );
}
