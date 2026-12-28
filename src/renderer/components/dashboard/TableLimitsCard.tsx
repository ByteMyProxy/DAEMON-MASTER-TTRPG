import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ApiError } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { TABLE_ERRORS } from '@shared/rules/tableRules';
import type { Campaign } from '@shared/types/campaign';
import { TableLimitsFields, limitsDraft, limitsOf, type TableLimitsDraft } from './TableLimitsFields';

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((e, i) => e === b[i]);

/** #643: the lines and veils of the active campaign. Give it the campaign's id as its key, so a draft never moves to another campaign. */
export function TableLimitsCard({ campaign }: { campaign: Campaign }) {
  const updateCampaign = useCampaignStore((s) => s.updateCampaign);
  const fetchActiveCampaign = useCampaignStore((s) => s.fetchActiveCampaign);
  const [draft, setDraft] = useState<TableLimitsDraft | null>(null);
  const [before, setBefore] = useState(limitsOf(limitsDraft()));
  // The lists of a save that got no answer: the server may have either version until one of them is saved for certain
  const [unsure, setUnsure] = useState<{ lines?: boolean; veils?: boolean }>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lines, veils] = [campaign.lines ?? [], campaign.veils ?? []];

  async function save() {
    if (!draft) return;
    // Only a list that was changed here: another window may have saved the other one meanwhile
    const now = limitsOf(draft);
    const changed: Partial<typeof now> = {};
    if (unsure.lines || !same(now.lines, before.lines)) changed.lines = now.lines;
    if (unsure.veils || !same(now.veils, before.veils)) changed.veils = now.veils;
    setSaving(true);
    setError(null);
    try {
      if (changed.lines || changed.veils) await updateCampaign(campaign.id, changed);
      setUnsure({});
      setDraft(null);
    } catch (err) {
      const refused = err instanceof ApiError && err.status >= 400 && err.status < 500;
      if (!refused) setUnsure({ lines: unsure.lines || !!changed.lines, veils: unsure.veils || !!changed.veils });
      if (refused && err.message === TABLE_ERRORS.ENTRIES) setError(TABLE_ERRORS.ENTRIES);
      else if (refused && !unsure.lines && !unsure.veils) setError('Not saved. The GM still goes by the old lists.');
      else setError('It is not certain that this was saved. Please save again.');
    } finally {
      setSaving(false);
    }
  }

  function cancel() {
    setDraft(null);
    setError(null);
    if (unsure.lines || unsure.veils) void fetchActiveCampaign(); // what the server has after all
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between">
          <div>
            <CardTitle className="text-base">Lines and Veils</CardTitle>
            <p className="text-xs text-text-muted mt-1">Your limits for this campaign. The GM is told them again with every message.</p>
          </div>
          {!draft && <Button size="sm" variant="outline" onClick={() => { const from = limitsDraft(campaign); setDraft(from); setBefore(limitsOf(from)); }}>Edit</Button>}
        </div>
      </CardHeader>
      <CardContent>
        {draft ? (
          <div className="space-y-4">
            <TableLimitsFields draft={draft} onChange={setDraft} disabled={saving} />
            {error && <p role="alert" className="text-xs text-danger">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={saving} onClick={cancel}>Cancel</Button>
              <Button size="sm" disabled={saving} onClick={() => { void save(); }}>{saving ? 'Saving...' : 'Save'}</Button>
            </div>
          </div>
        ) : (
          <dl className="space-y-1 text-sm">
            {([['Lines', lines], ['Veils', veils]] as const).map(([label, list]) => (
              <div key={label} className="flex gap-2">
                <dt className="text-text-muted w-12 shrink-0">{label}</dt>
                <dd className="text-text break-words min-w-0">{list.length > 0 ? list.join(' · ') : 'None'}</dd>
              </div>
            ))}
          </dl>
        )}
      </CardContent>
    </Card>
  );
}
