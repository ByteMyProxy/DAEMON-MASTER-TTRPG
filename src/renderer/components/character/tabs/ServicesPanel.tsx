import { useMemo, useState } from 'react';
import { ApiError, apiClient } from '@/lib/api';
import { characterChanged } from '@/lib/campaignCharacter';
import { useCatalogStore } from '@/state/catalogStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { getEconomy } from '@shared/data/GameDataLoader';
import { livingEventText, type LivingEvent } from '@shared/rules/livingEvents';
import { priceService, services, SERVICE_ERRORS, SERVICE_QUANTITY_MAX } from '@shared/rules/services';
import { useGmControlledSheet } from '../GmControl';

/** #623: drinks, rides and hired help from the services list (Core PDF p.377), paid at the printed price. */
export function ServicesPanel({ campaignId, characterId, onChanged }: { campaignId: string; characterId: string; onChanged?: () => void | Promise<void> }) {
  const snapshot = useCatalogStore((s) => s.snapshotVersion);
  const rows = useMemo(() => getEconomy(), [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  const gmControlled = useGmControlledSheet(); // #557
  const [name, setName] = useState('');
  const [count, setCount] = useState('1');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);
  const listed = services(rows);
  const quantity = /^\d{1,2}$/.test(count.trim()) ? Number(count) : 0;
  const priced = name === '' ? null : priceService(rows, { name, quantity });

  async function pay() {
    setBusy(true);
    setNote(null);
    try {
      const { event, balance } = await apiClient.post<{ event: LivingEvent; balance: number }>('/api/game/service', { campaign_id: campaignId, name, quantity });
      useInventoryStore.getState().noteBalance(characterId, balance);
      setNote({ text: livingEventText(event), failed: false });
      setCount('1');
      await characterChanged(campaignId).catch(() => undefined);
      await onChanged?.();
    } catch (err) {
      setNote({ text: err instanceof ApiError ? err.message : 'The service could not be paid', failed: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScanPanel>
      <SectionLabel label="Services" />
      <div className="px-3 py-2 space-y-2">
        {listed.length === 0 ? <p className="text-xs text-[#5a8a9a]">{SERVICE_ERRORS.NO_TABLE}.</p> : (
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex-1 min-w-48 text-xs text-[#5a8a9a] space-y-1">
              <span>Pay for</span>
              <select
                className="w-full border border-border bg-surface px-3 py-2 text-sm text-text"
                value={name} disabled={busy || gmControlled} onChange={(e) => { setName(e.target.value); setNote(null); }}
              >
                <option value="">Choose...</option>
                {listed.map((r) => <option key={r.name} value={r.name}>{`${r.name}, ${r.cost.toLocaleString()} eb`}</option>)}
              </select>
            </label>
            <label className="text-xs text-[#5a8a9a] space-y-1">
              <span className="block">How many</span>
              <Input value={count} onChange={(e) => setCount(e.target.value)} maxLength={2} inputMode="numeric" aria-label={`How many, 1 to ${SERVICE_QUANTITY_MAX}`} className="w-16" />
            </label>
            <Button size="sm" variant="outline" disabled={busy || gmControlled || priced === null || typeof priced === 'string'} onClick={() => void pay()} className="rounded-none">
              {priced !== null && typeof priced !== 'string' ? `Pay ${priced.eb.toLocaleString()} eb` : 'Pay'}
            </Button>
          </div>
        )}
        {typeof priced === 'string' && <p role="status" className="text-xs text-[#5a8a9a]">{priced}</p>}
        {note && <p role={note.failed ? 'alert' : 'status'} className={`text-xs break-words ${note.failed ? 'text-danger' : 'text-[#a8c4d4]'}`}>{note.text}</p>}
      </div>
    </ScanPanel>
  );
}
