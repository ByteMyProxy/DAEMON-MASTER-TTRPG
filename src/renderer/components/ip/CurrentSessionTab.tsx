import { usePlayerIpStore, type IpMomentEntry } from '@/state/playerIpStore';

const PLAYSTYLE_COLORS: Record<IpMomentEntry['playstyle'], string> = {
  warrior:    'bg-red-900/50 text-red-300 border border-red-700/40',
  socializer: 'bg-cyan-900/50 text-cyan-300 border border-cyan-700/40',
  explorer:   'bg-amber-900/50 text-amber-300 border border-amber-700/40',
  roleplayer: 'bg-purple-900/50 text-purple-300 border border-purple-700/40',
};

const PLAYSTYLE_LABEL: Record<IpMomentEntry['playstyle'], string> = {
  warrior:    'Warrior',
  socializer: 'Socializer',
  explorer:   'Explorer',
  roleplayer: 'Roleplayer',
};

function maxTierByPlaystyle(moments: IpMomentEntry[]): Record<IpMomentEntry['playstyle'], number | null> {
  const result: Record<IpMomentEntry['playstyle'], number | null> = {
    warrior: null, socializer: null, explorer: null, roleplayer: null,
  };
  for (const m of moments) {
    const cur = result[m.playstyle];
    if (cur === null || m.tier > cur) result[m.playstyle] = m.tier;
  }
  return result;
}

export function CurrentSessionTab() {
  const moments = usePlayerIpStore((s) => s.moments);
  const maxTiers = maxTierByPlaystyle(moments);

  const playstyleOrder: IpMomentEntry['playstyle'][] = ['warrior', 'socializer', 'explorer', 'roleplayer'];

  return (
    <div className="flex flex-col gap-4 p-4">
      {/* Per-playstyle max summary */}
      <div className="grid grid-cols-4 gap-1">
        {playstyleOrder.map((ps) => (
          <div
            key={ps}
            className={`rounded px-2 py-1 text-center text-xs font-mono ${PLAYSTYLE_COLORS[ps]}`}
          >
            <div className="uppercase tracking-wider opacity-70">{PLAYSTYLE_LABEL[ps].slice(0, 3)}</div>
            <div className="font-bold">{maxTiers[ps] ?? '—'}</div>
          </div>
        ))}
      </div>

      {/* Live feed */}
      <div className="flex flex-col gap-2">
        {moments.length === 0 ? (
          <p className="text-xs text-text-muted text-center py-4">
            No moments logged this session yet.
          </p>
        ) : (
          [...moments].reverse().map((m, i) => (
            <div key={i} className="flex items-start gap-2 text-xs">
              <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono uppercase tracking-wider ${PLAYSTYLE_COLORS[m.playstyle]}`}>
                {PLAYSTYLE_LABEL[m.playstyle].slice(0, 4)} T:{m.tier}
              </span>
              <span className="text-text-muted leading-relaxed">{m.note}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
