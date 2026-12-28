import { useEffect, useMemo, useState } from 'react';
import { LuckSpinner } from '@/components/dice/LuckSpinner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { fixerText, useFixers } from '@/components/market/marketAccess';
import { apiClient } from '@/lib/api';
import { characterChanged } from '@/lib/campaignCharacter';
import { luckToSpend, useLuckPoints, useLuckPool, withLuck } from '@/lib/luckPool';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { getEconomy } from '@shared/data/GameDataLoader';
import { consignmentFee, consignmentRates, cutRange, cutText, lessCut, SALE_ERRORS, SALE_LIMITS, type SaleOffer, type SaleResult, type SaleRoute } from '@shared/rules/selling';

interface Props {
  item: { id: string; name: string };
  characterId: string;
  /** Without a campaign there is no Fixer to sell to. */
  campaignId?: string;
  /** What the GM proposed: the fields start with it. */
  offer?: SaleOffer;
  onClose: () => void;
  onSold?: (result: SaleResult) => void;
}
const SELECT = 'w-full border border-border bg-surface px-3 py-2 text-sm text-text';
const whole = (text: string): number | null => (/^\d{1,7}$/.test(text.trim()) ? Number(text) : null);

/** #621: sells an inventory item to a Fixer or through one (FAQ p.7-8), or throws it away. */
export function SellDialog({ item, characterId, campaignId, offer, onClose, onSold }: Props) {
  const snapshot = useCatalogStore((s) => s.snapshotVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the snapshot invalidates the catalog read
  const rows = useMemo(() => getEconomy(), [snapshot]);
  const rates = useMemo(() => consignmentRates(rows), [rows]);
  const fixers = useFixers(campaignId);
  const pool = useLuckPool(campaignId);
  const [typedLuck, setLuck] = useLuckPoints(campaignId);
  const [worth, setWorth] = useState<{ name: string; quantity: number; lot: number | null; price: number | null; broken: boolean } | null>(null);
  const [many, setMany] = useState(String(offer?.quantity ?? 1));
  const [route, setRoute] = useState<SaleRoute>(offer?.route ?? (campaignId ? 'direct' : 'discard'));
  const [chosen, setChosen] = useState('');
  const [cut, setCut] = useState(offer?.cut === undefined ? '' : String(offer.cut));
  const [hours, setHours] = useState(String(offer?.hours ?? 1));
  const [rateName, setRate] = useState(offer?.rate ?? '');
  const [value, setValue] = useState(offer?.value === undefined ? '' : String(offer.value));
  const [cool, setCool] = useState(offer?.cool === undefined ? '' : String(offer.cool));
  const [trading, setTrading] = useState(offer?.trading === undefined ? '' : String(offer.trading));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sold, setSold] = useState<SaleResult | null>(null);

  useEffect(() => {
    let gone = false;
    apiClient.get<{ name: string; quantity: number; lot: number | null; price: number | null; broken: boolean }>(`/api/inventory/${encodeURIComponent(characterId)}/items/${encodeURIComponent(item.id)}/price`)
      .then((w) => {
        if (gone) return;
        setWorth(w);
        if (w.broken) setRoute('discard');
      }, (err: unknown) => { if (!gone) setError(err instanceof Error ? err.message : 'The price could not be read'); });
    return () => { gone = true; };
  }, [characterId, item.id]);

  const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
  const fixer = fixers.find((n) => n.id === chosen) ?? (chosen === '' && offer ? fixers.find((n) => same(n.name, offer.fixer)) : undefined);
  const range = fixer?.role_ability_rank ? cutRange(fixer.role_ability_rank, rows) : null;
  const rate = rates.find((r) => same(r.name, rateName)) ?? rates[0];
  const percent = range && range[0] === range[1] ? range[0] : whole(cut);
  const time = Number(hours);
  const count = worth?.quantity === 1 ? 1 : whole(many);
  const each = worth?.price ?? whole(value);
  const base = each === null || count === null ? null : each * count;
  const luck = luckToSpend(typedLuck, pool);
  const noCool = fixer !== undefined && fixer.stats?.COOL === undefined;
  const noTrading = fixer !== undefined && !Object.keys(fixer.skills ?? {}).some((s) => same(s, 'Trading'));
  const fee = rate && Number.isInteger(time * 4) && time > 0 && time <= SALE_LIMITS.hours ? consignmentFee(rate.cost, time) : null;

  const why = ((): string | null => {
    if (!worth) return error ? 'The price could not be read' : 'Reading the price…';
    if (count === null || count < 1 || count > worth.quantity) return `Say how many, 1 to ${worth.quantity.toLocaleString()}`;
    if (route === 'discard') return null;
    if (!campaignId) return SALE_ERRORS.NO_CAMPAIGN;
    if (worth.broken) return SALE_ERRORS.BROKEN;
    if (fixers.length === 0) return 'No Fixer among the contacts of this campaign';
    if (!fixer) return 'Choose a Fixer';
    if (worth.price === 0) return SALE_ERRORS.WORTHLESS;
    if (base === null || base < 1) return SALE_ERRORS.NO_PRICE;
    if (route === 'consignment') return !rate ? SALE_ERRORS.NO_TABLE : fee === null ? 'Hours in quarters, up to 24' : fee > base ? SALE_ERRORS.FEE : null;
    if (!fixer.role_ability_rank) return SALE_ERRORS.NO_RANK;
    if (!range) return SALE_ERRORS.NO_TABLE;
    if (percent === null || percent < range[0] || percent > range[1]) return `The GM says what the Fixer takes: ${cutText(range)}`;
    return noCool && whole(cool) === null ? 'The GM has to say the COOL of this Fixer' : null;
  })();

  async function go() {
    setBusy(true);
    setError(null);
    const terms = worth?.price === null && each !== null ? { value: each } : {};
    const what = { inventoryId: item.id, quantity: count };
    const body = route === 'discard' ? { ...what, route }
      : route === 'consignment' ? { ...what, route, npc_id: fixer!.id, hours: time, rate: rate!.name, ...terms }
        : withLuck({
          ...what, route, npc_id: fixer!.id, cut: percent, ...terms,
          ...(noCool ? { cool: whole(cool) } : {}), ...(noTrading && whole(trading) !== null ? { trading: whole(trading) } : {}),
        }, luck);
    try {
      const result = await apiClient.post<SaleResult>(`/api/inventory/${encodeURIComponent(characterId)}/sell`, body);
      setSold(result);
      setLuck(0);
      onSold?.(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sale failed');
    } finally {
      await Promise.all([
        refreshInventoryOf(characterId),
        ...(campaignId ? [characterChanged(campaignId), useCombatStore.getState().refreshFight(campaignId)] : []),
      ]).catch(() => undefined);
      setBusy(false);
    }
  }

  const field = (label: string, input: JSX.Element) => <label className="block space-y-1 text-xs text-text-muted"><span>{label}</span>{input}</label>;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="break-words">{sold ? 'Done' : `Sell ${worth?.name ?? item.name}`}</DialogTitle>
          <DialogDescription>
            {sold ? sold.text : worth === null ? (error ? 'The price could not be read.' : 'Reading the price…') : worth.broken ? `${SALE_ERRORS.BROKEN}.` : worth.price === null ? `${SALE_ERRORS.NO_PRICE}.` : `Worth ${worth.price.toLocaleString()} eb${worth.lot ? ` per lot of ${worth.lot} rounds` : worth.quantity > 1 ? ' each' : ''}.`}
          </DialogDescription>
        </DialogHeader>
        {!sold && (
          <div className="space-y-3">
            {field('How', (
              <select className={SELECT} value={route} disabled={busy} onChange={(e) => { setRoute(e.target.value as SaleRoute); setError(null); }}>
                <option value="direct" disabled={!campaignId}>To a Fixer, who haggles (COOL + Trading)</option>
                <option value="consignment" disabled={!campaignId}>On consignment, for a fee</option>
                <option value="discard">Throw it away</option>
              </select>
            ))}
            {worth !== null && worth.quantity > 1 && field(worth.lot ? `How many of ${worth.quantity.toLocaleString()} lots, ${worth.lot} rounds each` : `How many of ${worth.quantity.toLocaleString()}`, <Input value={many} inputMode="numeric" disabled={busy} onChange={(e) => setMany(e.target.value)} />)}
            {route !== 'discard' && (
              <>
                {field('Fixer', (
                  <select className={SELECT} value={fixer?.id ?? ''} disabled={busy} onChange={(e) => setChosen(e.target.value)}>
                    <option value="">Choose…</option>
                    {fixers.map((n) => <option key={n.id} value={n.id}>{fixerText(n)}</option>)}
                  </select>
                ))}
                {worth?.price === null && !worth.broken && field(worth.quantity > 1 ? 'What one is worth (eb), says the GM' : 'What it is worth (eb), says the GM', <Input value={value} inputMode="numeric" disabled={busy} onChange={(e) => setValue(e.target.value)} />)}
              </>
            )}
            {route === 'direct' && fixer && (
              <>
                {range && range[0] < range[1] && field(`The cut if the Fixer wins, in percent (${cutText(range)}, the GM decides)`, <Input value={cut} inputMode="numeric" disabled={busy} onChange={(e) => setCut(e.target.value)} />)}
                {noCool && field('COOL of the Fixer, says the GM', <Input value={cool} inputMode="numeric" disabled={busy} onChange={(e) => setCool(e.target.value)} />)}
                {noTrading && field('Trading of the Fixer, says the GM (blank: 0)', <Input value={trading} inputMode="numeric" disabled={busy} onChange={(e) => setTrading(e.target.value)} />)}
                <LuckSpinner pool={pool} points={typedLuck} onChange={setLuck} disabled={busy} />
              </>
            )}
            {route === 'consignment' && rates.length > 0 && (
              <div className="grid grid-cols-2 gap-2">
                {field('Hours of the Fixer, the GM decides', <Input value={hours} inputMode="decimal" disabled={busy} onChange={(e) => setHours(e.target.value)} />)}
                {field('Rate', (
                  <select className={SELECT} value={rate?.name ?? ''} disabled={busy} onChange={(e) => setRate(e.target.value)}>
                    {rates.map((r) => <option key={r.name} value={r.name}>{`${r.name}, ${r.cost.toLocaleString()} eb`}</option>)}
                  </select>
                ))}
              </div>
            )}
            {why === null && base !== null && route === 'direct' && percent !== null && (
              <p className="text-xs text-text-muted">Win the check: {base.toLocaleString()} eb. Lose or tie: {lessCut(base, percent).toLocaleString()} eb. The sale goes through either way.</p>
            )}
            {why === null && base !== null && route === 'consignment' && fee !== null && <p className="text-xs text-text-muted">You get {(base - fee).toLocaleString()} eb: {base.toLocaleString()} less a fee of {fee.toLocaleString()}.</p>}
            {why && <p role="status" className="text-xs text-warning">{why}</p>}
          </div>
        )}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <DialogFooter>
          {sold ? <Button onClick={onClose}>Close</Button> : (
            <>
              <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button onClick={() => void go()} disabled={busy || why !== null}>{busy ? '…' : route === 'direct' ? 'Haggle and sell' : route === 'consignment' ? 'Sell' : 'Throw away'}</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
