import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { apiClient } from '@/lib/api';
import { characterChanged } from '@/lib/campaignCharacter';
import { nightMarketChanged } from '@/lib/nightMarket';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf, useInventoryStore } from '@/state/inventoryStore';
import { BARTER_LIMITS, goodName, type Good, type Trade } from '@shared/rules/barter';
import { stockKey } from '@shared/rules/nightMarket';
import { getEconomy } from '@shared/data/GameDataLoader';
import { pricedAs } from '@shared/data/weaponQuality';
import { parseJsonObject } from '@shared/utils/rawObject';
import { canLeave, isBroken, listPrice, lotSize, salePrice, saleTitle } from '@shared/rules/selling';
import type { CatalogCategory } from '@shared/types/gamedata';
import { snapshotCategories } from './marketCatalog';

interface Props {
  want: Good & { cost: number };
  host: string;
  campaignId: string;
  characterId: string;
  onClose: () => void;
}
const eb = (n: number): string => `${n.toLocaleString('en-US')} eb`;

/** #122: offers gear for something at the Night Market. The host says yes, no, or what they would give instead. */
export function TradeDialog({ want, host, campaignId, characterId, onClose }: Props) {
  const rows = useInventoryStore((s) => (s.characterId === characterId ? s.items : null));
  const version = useCatalogStore((s) => s.snapshotVersion);
  const [picked, setPicked] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<{ trade: Trade; text?: string } | null>(null);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- the snapshot invalidates the catalog read
  const catalog = useMemo(() => new Map(Object.entries(snapshotCategories()).flatMap(([category, items]) => items.map((i) => [stockKey(category as CatalogCategory, String(i.name)), i as Record<string, unknown>] as const))), [version]);
  const own = useMemo(() => (rows ?? []).filter((r) => canLeave(r, rows ?? []) && !isBroken(r)).map((r) => {
    const price = salePrice(r, rows ?? [], (row) => listPrice({ ...row, quantity: 1 }, pricedAs(parseJsonObject(row.item_data), catalog.get(row.item_key.toLowerCase()) ?? null, getEconomy())));
    return { id: r.id, name: saleTitle(r, rows ?? []), quantity: r.quantity, lot: lotSize(r), worn: r.equipped === 1, each: price };
  }).sort((a, b) => a.name.localeCompare(b.name)), [rows, catalog]);

  const give = own.filter((o) => Object.hasOwn(picked, o.id)).map((o) => ({ ...o, count: /^\d{1,5}$/.test(picked[o.id].trim()) ? Number(picked[o.id]) : 0 }));
  const total = give.reduce((sum, g) => sum + (g.each ?? 0) * g.count, 0);
  const why = give.length === 0 ? 'Choose what to offer'
    : give.length > BARTER_LIMITS.give ? `At most ${BARTER_LIMITS.give} different items`
      : give.some((g) => g.count < 1 || g.count > g.quantity) ? 'Say how many, no more than there are' : null;

  async function send(path: string, body: object) {
    setBusy(true);
    setError(null);
    try {
      setAnswer(await apiClient.post<{ trade: Trade; text?: string }>(`/api/game/night-market/${encodeURIComponent(campaignId)}/${path}`, body));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The trade failed');
    } finally {
      nightMarketChanged();
      await Promise.all([refreshInventoryOf(characterId), characterChanged(campaignId), useCombatStore.getState().refreshFight(campaignId)]).catch(() => undefined);
      setBusy(false);
    }
  }
  const offer = () => send('trade', { give: give.map((g) => ({ inventoryId: g.id, quantity: g.count })), want: { key: want.key, ...(want.ammo_type === undefined ? {} : { ammo_type: want.ammo_type }), ...(want.quality === undefined ? {} : { quality: want.quality }) } });

  const trade = answer?.trade;
  const open = trade?.decision === 'counter' && !trade.done;
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="break-words">{trade?.done ? 'Traded' : `Trade for ${goodName(want)}`}</DialogTitle>
          <DialogDescription>{trade?.done ? answer?.text : `Worth ${eb(want.cost)}. Everything counts at its full listed price; ${host} decides.`}</DialogDescription>
        </DialogHeader>
        {trade && (
          <div role="status" className="space-y-2 border-l-2 border-neon-cyan/50 pl-3 text-sm">
            <p className="break-words"><span className="text-text-muted">{host}: </span>{trade.line}</p>
            {open && <p className="break-words text-text">You give: {trade.offered.join(', ')}</p>}
            {open && <p className="break-words text-text">Would give: {trade.goods?.map((g) => { const cost = pricedAs(g, catalog.get(g.key) ?? null, getEconomy())?.cost; return `${goodName(g)}${typeof cost === 'number' ? ` (${eb(cost)})` : ''}`; }).join(', ')}</p>}
            {trade.decision === 'decline' && <p className="text-xs text-text-muted">No deal. Nothing was traded.</p>}
          </div>
        )}
        {!trade && (
          <>
            <ul aria-label="Your gear" className="max-h-72 space-y-1 overflow-y-auto text-xs">
              {rows === null ? <li className="text-text-muted">Reading the inventory…</li> : own.length === 0 ? <li className="text-text-muted">Nothing to offer.</li> : own.map((o) => (
                <li key={o.id} className="flex items-center gap-2">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <Checkbox
                      checked={Object.hasOwn(picked, o.id)} disabled={busy}
                      onCheckedChange={(on) => setPicked(({ [o.id]: _, ...rest }) => (on === true ? { ...rest, [o.id]: '1' } : rest))}
                    />
                    <span className="min-w-0 break-words">{o.name}{o.worn ? ', equipped' : ''}</span>
                  </label>
                  {Object.hasOwn(picked, o.id) && o.quantity > 1 && (
                    <Input
                      aria-label={`How many of ${o.name}${o.lot ? `, in lots of ${o.lot} rounds` : ''}`} className="h-7 w-16 px-2 text-xs" inputMode="numeric" disabled={busy}
                      value={picked[o.id]} onChange={(e) => setPicked((p) => ({ ...p, [o.id]: e.target.value }))}
                    />
                  )}
                  <span className="w-28 shrink-0 text-right font-mono text-text-muted">{o.each === null ? 'no listed price' : `${eb(o.each)}${o.lot ? ' a lot' : o.quantity > 1 ? ' each' : ''}`}</span>
                </li>
              ))}
            </ul>
            <p className="text-sm">Offered: {eb(total)}{give.some((g) => g.each === null) ? ' and what the host makes of the rest' : ''}, for {eb(want.cost)}</p>
            {why && <p className="text-xs text-warning">{why}</p>}
          </>
        )}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <DialogFooter>
          {trade?.done ? <Button onClick={onClose}>Close</Button> : (
            <>
              <Button variant="outline" onClick={onClose} disabled={busy}>{open ? 'Decline' : 'Close'}</Button>
              {trade && <Button variant={open ? 'outline' : 'default'} onClick={() => { setAnswer(null); setError(null); }} disabled={busy}>Offer something else</Button>}
              {open && <Button onClick={() => void send(`trade/${trade.id}/take`, {})} disabled={busy}>{busy ? '…' : 'Take it'}</Button>}
              {!trade && <Button onClick={() => void offer()} disabled={busy || why !== null}>{busy ? `${host} thinks about it…` : 'Offer trade'}</Button>}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
