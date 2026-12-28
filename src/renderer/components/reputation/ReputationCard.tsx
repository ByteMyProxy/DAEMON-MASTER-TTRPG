// #625: the character's Reputation on the Reputation page: level, deed, history, and an award or a correction by hand. The rule is the server's.
import { useState } from 'react';
import { apiClient, ApiError } from '@/lib/api';
import { awardText } from '@/lib/gmReputation';
import { isOtherCampaign } from '@/state/activeCampaign';
import { useReputationStore } from '@/state/reputationStore';
import type { ReputationStatus } from '@shared/types/reputation';
import {
  cleanDeed, deedText, eventText, mayReplace, REPUTATION_DEED_MAX, REPUTATION_ERRORS, REPUTATION_MAX, REPUTATION_REFUSALS, type AwardResult,
} from '@shared/rules/reputation';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';

const LABEL = 'text-xs font-mono text-text-muted';

function Tick({ id, checked, onChange, children }: { id: string; checked: boolean; onChange: (on: boolean) => void; children: string }) {
  return (
    <div className="flex items-start gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} className="mt-0.5" />
      <label htmlFor={id} className={LABEL}>{children}</label>
    </div>
  );
}

/** Keyed by campaign: what was typed for one never goes to another. */
export function ReputationForm({ campaignId, status }: { campaignId: string; status: ReputationStatus }) {
  const [correction, setCorrection] = useState(false);
  const [level, setLevel] = useState('');
  const [deed, setDeed] = useState('');
  const [negative, setNegative] = useState(false);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);

  const min = correction ? 0 : 1;
  const wanted = /^\d{1,2}$/.test(level.trim()) ? Number(level) : NaN;
  const levelOk = wanted >= min && wanted <= REPUTATION_MAX;
  const canSend = levelOk && (correction || cleanDeed(deed) !== '');
  const choice = !correction && levelOk && mayReplace(status, wanted, negative);

  /** A correction starts from what is stored, so a changed level does not cost the deed or the flag. */
  function choose(mode: boolean) {
    setCorrection(mode);
    setNote(null);
    setLevel(mode ? String(status.base) : '');
    setDeed(mode ? status.deed ?? '' : '');
    setNegative(mode && status.negative === true);
    setReplace(false);
  }

  async function send() {
    setBusy(true);
    setNote(null);
    try {
      const result = await apiClient.post<AwardResult>('/api/game/reputation', {
        campaign_id: campaignId, level: wanted, deed, negative, ...(choice ? { replace } : {}), ...(correction ? { correction } : {}),
      });
      if (isOtherCampaign(campaignId)) return;
      setNote({ text: awardText(result), error: false });
      setCorrection(false); setLevel(''); setDeed(''); setNegative(false); setReplace(false);
      await useReputationStore.getState().fetch(campaignId);
    } catch (err) {
      setNote({ text: err instanceof ApiError && REPUTATION_REFUSALS.has(err.message) ? err.message : REPUTATION_ERRORS.FAILED, error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-2 border-t border-border pt-3" onSubmit={(e) => { e.preventDefault(); if (canSend && !busy) void send(); }}>
      <div className="flex gap-1">
        {[false, true].map((mode) => (
          <Button
            key={String(mode)} type="button" size="sm" variant={correction === mode ? 'default' : 'outline'} aria-pressed={correction === mode}
            className="text-xs font-mono" onClick={() => { if (mode !== correction) choose(mode); }}
          >
            {mode ? 'Correct' : 'Award'}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor="rep-level" className={LABEL}>Level {min}-{REPUTATION_MAX}</label>
          <Input id="rep-level" type="number" inputMode="numeric" min={min} max={REPUTATION_MAX} step={1} value={level} onChange={(e) => setLevel(e.target.value)} className="w-20 font-mono" />
        </div>
        <div className="flex-1 min-w-40">
          <label htmlFor="rep-deed" className={LABEL}>Deed{correction ? ' (optional)' : ''}</label>
          <Input id="rep-deed" value={deed} maxLength={REPUTATION_DEED_MAX} onChange={(e) => setDeed(e.target.value)} className="font-mono" />
        </div>
      </div>
      <Tick id="rep-negative" checked={negative} onChange={setNegative}>Shameful deed: counts against the character</Tick>
      {choice && <Tick id="rep-replace" checked={replace} onChange={setReplace}>Replaces the good Reputation although its level is not higher (the GM’s decision)</Tick>}
      <Button type="submit" size="sm" disabled={!canSend || busy} className="text-xs font-mono">{correction ? 'Set Reputation' : 'Award Reputation'}</Button>
      {note && <p role="status" className={`text-xs font-mono break-words ${note.error ? 'text-danger' : 'text-neon-cyan'}`}>{note.text}</p>}
    </form>
  );
}

export function ReputationCard({ campaignId, status }: { campaignId: string | undefined; status: ReputationStatus }) {
  const awards = status.events.filter((e) => e.faction === undefined).reverse();
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-xs uppercase tracking-wider text-text-muted">Reputation</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-baseline gap-3">
          <span className={`font-mono text-5xl font-bold ${status.negative ? 'text-danger' : 'text-neon-cyan'}`}>{status.base}</span>
          <span className="text-sm text-text-muted font-mono">/ {REPUTATION_MAX}</span>
          {status.negative && <span className="text-xs px-1.5 py-0.5 font-mono border border-danger/50 bg-danger/10 text-danger">NEGATIVE</span>}
        </div>
        <p className="text-xs font-mono text-text break-words">{deedText(status)}</p>
        {awards.length > 0 && (
          <ul className="text-xs font-mono space-y-1 max-h-40 overflow-y-auto border-t border-border pt-2" aria-label="Reputation history">
            {awards.map((e, i) => (
              <li key={`${e.at}-${i}`} className="break-words">
                <span className="text-text-muted">{e.at.slice(0, 10)}</span> <span className="font-bold">{eventText(e)}</span> {e.reason || 'Deed unknown'}
              </li>
            ))}
          </ul>
        )}
        {campaignId && <ReputationForm key={campaignId} campaignId={campaignId} status={status} />}
      </CardContent>
    </Card>
  );
}
