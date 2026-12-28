import { useMemo, useState } from 'react';
import { apiClient } from '@/lib/api';
import { characterChanged } from '@/lib/campaignCharacter';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { getEconomy } from '@shared/data/GameDataLoader';
import { priceService, serviceText, type ServiceOffer } from '@shared/rules/services';
import { useGmControlled } from '../character/GmControl';

/** #623: pays the service the GM's newest message offers, at the price of the catalog. */
export function ServiceButton({ campaignId, messageId, offer, newest }: { campaignId: string; messageId: string; offer: ServiceOffer; newest: boolean }) {
  const snapshot = useCatalogStore((s) => s.snapshotVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the snapshot invalidates the catalog read
  const priced = useMemo(() => priceService(getEconomy(), offer), [snapshot, offer.name, offer.quantity]);
  // Before the status is read nobody knows whether this one was paid; the server decides anyway
  const known = useCombatStore((s) => s.statusFor === campaignId && s.status !== null);
  const paid = useCombatStore((s) => s.statusFor === campaignId && s.status?.service_done === messageId);
  const gmControlled = useGmControlled(campaignId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const what = typeof priced === 'string' ? serviceText(offer.name, offer.quantity) : serviceText(priced.row.name, offer.quantity);

  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.post('/api/game/service', { campaign_id: campaignId, message_id: messageId });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The service could not be paid');
    } finally {
      const payer = useCombatStore.getState().status?.inventory_character_id;
      await Promise.all([characterChanged(campaignId), refreshInventoryOf(payer), useCombatStore.getState().refreshFight(campaignId)]).catch(() => undefined);
      setBusy(false);
    }
  };

  if (paid) return <p role="status" className="mt-2 text-xs font-mono text-text-muted">Paid: {what}</p>;
  if (!newest || !known) return null;
  if (typeof priced === 'string') return <p role="status" className="mt-2 text-xs font-mono text-text-muted break-words">{what}: {priced}</p>;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-3">
      <button
        type="button" onClick={() => void pay()} disabled={busy || gmControlled}
        className="px-3 py-1.5 text-xs border border-neon-cyan/50 text-neon-cyan hover:bg-neon-cyan/10 transition-colors font-mono disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {busy ? 'Paying…' : `Pay ${priced.eb.toLocaleString()} eb: ${what}`}
      </button>
      {error && <span role="alert" className="text-xs text-red-400">{error}</span>}
    </div>
  );
}
