import { usePlayerIpStore, type SessionBeatEntry } from '@/state/playerIpStore';

const BEAT_STYLES: Record<SessionBeatEntry['type'], { label: string; dot: string; text: string }> = {
  goal_set:      { label: 'Goal Set',   dot: 'bg-neon-cyan',   text: 'text-neon-cyan' },
  goal_shift:    { label: 'Goal Shift', dot: 'bg-amber-400',   text: 'text-amber-400' },
  beat_resolved: { label: 'Resolved',  dot: 'bg-neon-green',  text: 'text-neon-green' },
};

const OUTCOME_STYLES: Record<NonNullable<SessionBeatEntry['outcome']>, string> = {
  success: 'bg-neon-green/20 text-neon-green border-neon-green/40',
  partial: 'bg-amber-400/20 text-amber-300 border-amber-400/40',
  failure: 'bg-red-900/40 text-red-400 border-red-700/40',
};

const OUTCOME_LABEL: Record<NonNullable<SessionBeatEntry['outcome']>, string> = {
  success: 'Success',
  partial: 'Partial',
  failure: 'Failure',
};

export function ArcTab() {
  const beats = usePlayerIpStore((s) => s.beats);

  if (beats.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-10 px-4 text-center gap-2">
        <p className="text-xs text-text-muted">No arc beats logged this session yet.</p>
        <p className="text-xs text-text-muted/60">The GM will log goals and beats as the story unfolds.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-0 p-4">
      {beats.map((beat, i) => {
        const style = BEAT_STYLES[beat.type];
        return (
          <div key={i} className="flex gap-3">
            {/* Timeline spine */}
            <div className="flex flex-col items-center">
              <div className={`w-2 h-2 rounded-full mt-1 shrink-0 ${style.dot}`} />
              {i < beats.length - 1 && (
                <div className="w-px flex-1 bg-white/10 mt-1" />
              )}
            </div>

            {/* Beat card */}
            <div className={`pb-4 ${i === beats.length - 1 ? '' : ''} flex-1 min-w-0`}>
              <div className="flex items-center gap-2 mb-0.5">
                <span className={`text-xs font-mono uppercase tracking-wider ${style.text}`}>
                  {style.label}
                </span>
                {beat.outcome && (
                  <span className={`text-xs font-mono px-1.5 py-0 rounded border ${OUTCOME_STYLES[beat.outcome]}`}>
                    {OUTCOME_LABEL[beat.outcome]}
                  </span>
                )}
              </div>
              <p className="text-xs text-text-primary leading-relaxed">{beat.description}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
