import { useState, useMemo, useEffect } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { apiClient } from '@/lib/api';
import { usePlayerIpStore } from '@/state/playerIpStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useSessionStore } from '@/state/sessionStore';
import { isOtherCampaign } from '@/state/activeCampaign';
import { IP_AWARD_ERRORS, IP_PLAYSTYLES, IP_STEPS, MAX_AWARD_PLAYSTYLES, type IpPlaystyle } from '@shared/rules/ipAward';
import { characterChanged } from '@/lib/campaignCharacter';

const SESSION_TIER_LABELS: Record<number, string> = {
  10: 'Attempted — engaged but objective not met',
  20: 'Partial — meaningful progress, incomplete',
  30: 'Success — primary objective achieved',
  40: 'Clean — objective achieved, no major complications',
  50: 'Exceptional — exceeded the brief',
  60: 'Pivotal — changed the campaign trajectory',
  70: 'Legendary — truly defining session',
  80: 'Incredible — once-in-a-campaign moment',
};
const PLAYSTYLE_LABEL: Record<IpPlaystyle, string> = {
  warrior: 'Warrior', socializer: 'Socializer', explorer: 'Explorer', roleplayer: 'Roleplayer',
};
const TIER_CRITERIA: Record<number, string> = {
  10: 'Attempted',
  20: 'Effective',
  30: 'Frequent & effective',
  40: 'Out of ordinary',
  50: 'Very clever',
  60: 'Critical to character',
  70: 'Critical to party',
  80: 'Incredible',
};

const EARN_TABLE: Array<{ playstyle: string; tiers: Record<number, string> }> = [
  { playstyle: 'Warrior', tiers: { 10: 'Tried to fight', 20: 'Won a fight', 30: 'Won fights regularly', 40: 'Impressive tactic', 50: 'Brilliant combat move', 60: 'Defining combat moment', 70: 'Saved the party', 80: 'Legendary feat' } },
  { playstyle: 'Socializer', tiers: { 10: 'Tried to persuade', 20: 'Persuaded someone', 30: 'Regularly charmed/bargained', 40: 'Unusual social solution', 50: 'Masterful manipulation', 60: 'Key social breakthrough', 70: 'United the group', 80: 'Changed the world with words' } },
  { playstyle: 'Explorer', tiers: { 10: 'Investigated something', 20: 'Found useful info', 30: 'Consistently uncovered leads', 40: 'Surprising discovery', 50: 'Clever deduction', 60: 'Game-changing intel', 70: 'Critical path revealed', 80: 'Uncovered deep truth' } },
  { playstyle: 'Roleplayer', tiers: { 10: 'Stayed in character', 20: 'Made a character-driven choice', 30: 'Consistently roleplayed', 40: 'Strong emotional moment', 50: 'Memorable scene', 60: 'Deep character development', 70: 'Inspired the whole table', 80: 'Unforgettable performance' } },
  { playstyle: 'Group', tiers: Object.fromEntries(IP_STEPS.map((t) => [t, SESSION_TIER_LABELS[t].split(' — ')[0]])) },
];

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

export function IpAwardPanel({ isOpen, onClose }: Props) {
  const moments = usePlayerIpStore((s) => s.moments);
  const sessionOutcome = usePlayerIpStore((s) => s.sessionOutcome);
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id);
  const currentSession = useSessionStore((s) => s.currentSession);

  const awarded = usePlayerIpStore((s) => currentSession != null && s.awardedSessions.includes(currentSession.id));

  // Compute max tier per playstyle from session moments
  const maxTiers = useMemo(() => {
    const result: Partial<Record<IpPlaystyle, number>> = {};
    for (const m of moments) {
      const cur = result[m.playstyle] ?? 0;
      if (m.tier > cur) result[m.playstyle] = m.tier;
    }
    return result;
  }, [moments]);

  // Sort playstyles by max tier desc; pre-check top 2
  const sorted = useMemo(() =>
    [...IP_PLAYSTYLES].sort((a, b) => (maxTiers[b] ?? 0) - (maxTiers[a] ?? 0)),
    [maxTiers]
  );

  const [checked, setChecked] = useState<Record<IpPlaystyle, boolean>>({
    warrior: false, socializer: false, explorer: false, roleplayer: false,
  });

  // Re-initialize state each time the panel opens (moments may have loaded after first mount)
  useEffect(() => {
    if (!isOpen) return;
    const init: Record<IpPlaystyle, boolean> = {
      warrior: false, socializer: false, explorer: false, roleplayer: false,
    };
    sorted.slice(0, MAX_AWARD_PLAYSTYLES).forEach((ps) => { if (maxTiers[ps]) init[ps] = true; });
    setChecked(init);
    setError(null); // what was refused then is not about this session
    // Pre-fill session outcome tier from GM suggestion if available
    setGroupTier(sessionOutcome?.tier ?? 0);
    if (campaignId) void usePlayerIpStore.getState().fetchHistory(campaignId); // whether this session is awarded
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const [groupTier, setGroupTier] = useState<number>(0);
  const [notes, setNotes] = useState('');
  const [showTable, setShowTable] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const full = IP_PLAYSTYLES.filter((ps) => checked[ps]).length >= MAX_AWARD_PLAYSTYLES;
  const totalIp = IP_PLAYSTYLES.reduce((sum, ps) => sum + (checked[ps] ? (maxTiers[ps] ?? 0) : 0), 0) + groupTier;

  async function handleAward() {
    if (!campaignId || !currentSession) return;
    setSubmitting(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        session_id: currentSession.id,
        total_ip: totalIp,
        group_ip: groupTier || undefined,
        notes: notes || undefined,
      };
      IP_PLAYSTYLES.forEach((ps) => {
        if (checked[ps] && maxTiers[ps]) body[`${ps}_ip`] = maxTiers[ps];
      });
      await apiClient.post(`/api/campaigns/${campaignId}/ip/award`, body);
      await characterChanged(campaignId);
      if (!isOtherCampaign(campaignId)) {
        usePlayerIpStore.getState().clear();
        await usePlayerIpStore.getState().fetchHistory(campaignId);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to award IP');
      await usePlayerIpStore.getState().fetchHistory(campaignId);
    } finally {
      setSubmitting(false);
    }
  }

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="bg-surface border border-white/10 rounded-lg w-full max-w-lg max-h-[90vh] overflow-y-auto shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <h2 className="text-sm font-mono uppercase tracking-wider text-neon-cyan">Award Session IP</h2>
          <button onClick={onClose} className="text-text-muted hover:text-text text-xs">✕</button>
        </div>

        <div className="p-4 flex flex-col gap-4">
          {/* Playstyle rows */}
          <div className="flex flex-col gap-2">
            <div className="text-xs text-text-muted uppercase tracking-wider mb-1">Playstyle Awards (top two count)</div>
            {sorted.map((ps) => {
              const tier = maxTiers[ps];
              const off = !checked[ps] && (full || !tier);
              return (
                <label key={ps} className={`flex items-center justify-between gap-3 px-3 py-2 rounded border transition-colors ${off ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'} ${
                  checked[ps] ? 'border-neon-cyan/40 bg-neon-cyan/5' : 'border-white/10 bg-white/2'
                }`}>
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked[ps]}
                      disabled={off}
                      onChange={(e) => setChecked((c) => ({ ...c, [ps]: e.target.checked }))}
                      className="accent-neon-cyan"
                    />
                    <span className="text-sm font-mono">{PLAYSTYLE_LABEL[ps]}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {tier ? (
                      <>
                        <span className="text-xs text-text-muted">{TIER_CRITERIA[tier]}</span>
                        <span className={`text-sm font-bold font-mono ${checked[ps] ? 'text-neon-green' : 'text-text-muted'}`}>
                          {tier} IP
                        </span>
                      </>
                    ) : (
                      <span className="text-xs text-text-muted">No moments logged</span>
                    )}
                  </div>
                </label>
              );
            })}
          </div>

          {/* Group tier */}
          <div className="flex flex-col gap-2">
            <div className="text-xs text-text-muted uppercase tracking-wider">Session Outcome (optional)</div>
            {sessionOutcome && (
              <div className="flex items-start gap-2 px-3 py-2 rounded border border-neon-cyan/20 bg-neon-cyan/5 text-xs">
                <span className="text-neon-cyan font-mono shrink-0">GM →</span>
                <div className="flex flex-col gap-0.5">
                  <span className="text-neon-cyan font-bold">{sessionOutcome.tier} — {SESSION_TIER_LABELS[sessionOutcome.tier]?.split(' — ')[0]}</span>
                  <span className="text-text-muted italic">{sessionOutcome.rationale}</span>
                </div>
              </div>
            )}
            <div className="flex flex-wrap gap-1">
              {IP_STEPS.map((t) => (
                <button
                  key={t}
                  onClick={() => setGroupTier((cur) => cur === t ? 0 : t)}
                  className={`px-2 py-1 text-xs font-mono rounded border transition-colors ${
                    groupTier === t
                      ? 'border-neon-cyan text-neon-cyan bg-neon-cyan/10'
                      : 'border-white/10 text-text-muted hover:border-white/30'
                  }`}
                  title={SESSION_TIER_LABELS[t]}
                >
                  {t}
                </button>
              ))}
            </div>
            <div className="text-xs text-text-muted">
              {groupTier > 0
                ? <span className="text-neon-cyan">{SESSION_TIER_LABELS[groupTier]}</span>
                : <span className="italic">How well did the session go? Select a tier or accept the GM suggestion above.</span>
              }
            </div>
          </div>

          {/* Notes */}
          <div className="flex flex-col gap-1">
            <div className="text-xs text-text-muted uppercase tracking-wider">Narrative Notes</div>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={2000}
              rows={3}
              placeholder="Session highlights, memorable moments..."
              className="w-full bg-surface-raised border border-white/10 rounded px-3 py-2 text-sm text-text placeholder-text-muted resize-none focus:outline-none focus:border-neon-cyan/40"
            />
            <span className="text-xs text-text-muted text-right">{notes.length}/2000</span>
          </div>

          {/* Total */}
          <div className="flex justify-between items-center py-2 border-t border-white/10">
            <span className="text-sm text-text-muted font-mono">Total IP</span>
            <span className="text-xl font-bold font-mono text-neon-green">{totalIp}</span>
          </div>

          {awarded
            ? <p className="text-xs text-text-muted" role="status">{IP_AWARD_ERRORS.AWARDED}</p>
            : error && <p className="text-xs text-red-400" role="alert">{error}</p>}

          <button
            onClick={() => void handleAward()}
            disabled={submitting || awarded || totalIp === 0 || !currentSession}
            className="w-full py-2 text-sm font-mono uppercase tracking-wider rounded border border-neon-cyan text-neon-cyan hover:bg-neon-cyan/10 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          >
            {submitting ? 'Awarding...' : `Award ${totalIp} IP`}
          </button>

          {/* Collapsible reference table */}
          <div className="border border-white/10 rounded">
            <button
              onClick={() => setShowTable((v) => !v)}
              className="w-full flex items-center justify-between px-3 py-2 text-xs text-text-muted hover:text-text"
            >
              <span className="uppercase tracking-wider">Full Earning Table Reference</span>
              {showTable ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
            {showTable && (
              <div className="overflow-x-auto">
                <table className="w-full text-xs font-mono border-t border-white/10">
                  <thead>
                    <tr className="border-b border-white/10">
                      <th className="text-left px-2 py-1 text-text-muted">Playstyle</th>
                      {IP_STEPS.map((t) => (
                        <th key={t} className="px-2 py-1 text-text-muted text-center">{t}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {EARN_TABLE.map((row) => (
                      <tr key={row.playstyle} className="border-b border-white/5">
                        <td className="px-2 py-1 text-text">{row.playstyle}</td>
                        {IP_STEPS.map((t) => (
                          <td key={t} className="px-2 py-1 text-text-muted text-center">{row.tiers[t] ?? ''}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
