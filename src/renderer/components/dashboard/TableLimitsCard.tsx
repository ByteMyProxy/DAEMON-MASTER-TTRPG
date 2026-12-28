import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ApiError } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { TABLE_ERRORS } from '@shared/rules/tableRules';
import type { Campaign } from '@shared/types/campaign';
import { TableLimitsFields, limitsDraft, limitsOf, type TableLimitsDraft } from './TableLimitsFields';

/** #643: the lines and veils of the active campaign. Give it the campaign's id as its key, so a draft never moves to another campaign. */
export function TableLimitsCard({ campaign }: { campaign: Campaign }) {
  const updateCampaign = useCampaignStore((s) => s.updateCampaign);
  const [draft, setDraft] = useState<TableLimitsDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lines, veils] = [campaign.lines ?? [], campaign.veils ?? []];

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      await updateCampaign(campaign.id, limitsOf(draft));
      setDraft(null);
    } catch (err) {
      setError(err instanceof ApiError && err.message === TABLE_ERRORS.ENTRIES ? TABLE_ERRORS.ENTRIES : 'Not saved. The GM still goes by the old lists.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between">
          <div>
            <CardTitle className="text-base">Lines and Veils</CardTitle>
            <p className="text-xs text-text-muted mt-1">Your limits for this campaign. The GM is told them again with every message.</p>
          </div>
          {!draft && <Button size="sm" variant="outline" onClick={() => setDraft(limitsDraft(campaign))}>Edit</Button>}
        </div>
      </CardHeader>
      <CardContent>
        {draft ? (
          <div className="space-y-4">
            <TableLimitsFields draft={draft} onChange={setDraft} disabled={saving} />
            {error && <p role="alert" className="text-xs text-danger">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setDraft(null); setError(null); }}>Cancel</Button>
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
