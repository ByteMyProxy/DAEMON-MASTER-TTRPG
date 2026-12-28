import { useEffect, useRef, useState } from 'react';
import { apiClient } from '@/lib/api';
import { nightMarketChanged, useMarketDoor } from '@/lib/nightMarket';
import { refreshInventoryOf, useInventoryStore } from '@/state/inventoryStore';
import { NIGHT_MARKET_ERRORS, type MarketOffer, type WayIn } from '@shared/rules/nightMarket';
import { useGmControlled } from '../character/GmControl';

const BUTTON = 'px-3 py-1.5 text-xs border border-neon-cyan/50 text-neon-cyan hover:bg-neon-cyan/10 transition-colors font-mono disabled:opacity-50 disabled:cursor-not-allowed';

/** #121: the entrance of the Night Market the GM's newest message leads to, with every way in the character has. */
export function NightMarketDoor({ campaignId, messageId, offer, newest }: { campaignId: string; messageId: string; offer: MarketOffer; newest: boolean }) {
  const door = useMarketDoor(newest ? campaignId : undefined);
  const gmControlled = useGmControlled(campaignId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enter = async (by: WayIn, id?: string) => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.post('/api/game/night-market', { campaign_id: campaignId, message_id: messageId, by, ...(id ? { id } : {}) });
      if (by === 'invitation') void refreshInventoryOf(useInventoryStore.getState().characterId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The Night Market could not be entered');
    } finally {
      nightMarketChanged();
      setBusy(false);
    }
  };

  // It is known only after the chat has scrolled to its end
  const box = useRef<HTMLDivElement>(null);
  const shown = newest && door !== null;
  useEffect(() => { if (shown) box.current?.scrollIntoView?.({ block: 'nearest' }); }, [shown]);

  if (!newest || door === null) return null;
  const been = door.been === messageId;
  const ways: { by: WayIn; id?: string; label: string }[] = [
    ...(offer.password ? [{ by: 'password' as const, label: 'Give the password' }] : []),
    ...door.ways.map((w) => ({ by: w.by, id: w.id, label: w.by === 'contact' ? `${w.name} vouches for you` : `Hand over: ${w.name}` })),
  ];
  return (
    <div ref={box} className="mt-2 space-y-2 border border-border px-3 py-2 text-xs font-mono">
      <p className="text-text-muted break-words">Night Market: {offer.place}. Run by {offer.host}, open for {offer.hours} {offer.hours === 1 ? 'hour' : 'hours'}.</p>
      {been ? (
        <p role="status" className="text-neon-cyan">{door.market ? 'You are in. What is for sale is on the character sheet, under Market.' : 'This Night Market is gone.'}</p>
      ) : ways.length === 0 ? (
        <p>{NIGHT_MARKET_ERRORS.NO_WAY_IN}.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {ways.map((w) => (
            <button key={`${w.by}:${w.id ?? ''}`} type="button" className={BUTTON} disabled={busy || gmControlled} onClick={() => void enter(w.by, w.id)}>{w.label}</button>
          ))}
        </div>
      )}
      {error && <p role="alert" className="text-red-400">{error}</p>}
    </div>
  );
}
