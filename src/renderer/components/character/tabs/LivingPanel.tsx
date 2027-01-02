import { hasRole } from '@shared/rules/roleRanks';
import { useMemo, useState } from 'react';
import { ApiError, apiClient } from '@/lib/api';
import { dueNow, eventLines, homeChoices, livingLines } from '@/lib/livingText';
import { useCatalogStore } from '@/state/catalogStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { Button } from '@/components/ui/button';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { useGmControlledSheet } from '../GmControl';
import { getEconomy } from '@shared/data/GameDataLoader';
import { lifestyleRow, lifestyleRows, readLiving, type HomeAct } from '@shared/rules/living';
import type { BillKind } from '@shared/rules/livingEvents';
import type { CyberpunkCharacter } from '@shared/types/character';

interface LivingPanelProps {
  character: CyberpunkCharacter;
  characterId?: string;
  /** #618: the in-game day; null outside a campaign, where nothing falls due. */
  gameDate?: string | null;
  /** Absent = read-only. */
  /** They owe nothing any more, whatever they died of. */
  dead?: boolean;
  onSaved?: () => void | Promise<void>;
}

/** The home and the Lifestyle with what they cost each month (#616), and moving (#617, Core PDF p.154, p.378-381). */
export function LivingPanel({ character, characterId, gameDate = null, dead = false, onSaved }: LivingPanelProps) {
  const snapshot = useCatalogStore((s) => s.snapshotVersion);
  const rows = useMemo(() => getEconomy(), [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  const gmControlled = useGmControlledSheet(); // #557
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const living = readLiving(character.living);
  const tiers = lifestyleRows(rows);
  const chosen = living?.lifestyle?.next ?? living?.lifestyle?.name ?? '';
  const listed = lifestyleRow(rows, chosen);
  const homes = homeChoices(living, character, rows);
  const [picked, setPicked] = useState('');
  const home = homes.find((h) => h.name === picked);
  const off = busy || gmControlled;
  const due = dueNow(living, dead ? null : gameDate, rows);
  const events = eventLines(living?.events ?? []).reverse().slice(0, 5);

  async function send(request: (id: string) => Promise<unknown>, failed: string) {
    if (!characterId) return;
    setBusy(true);
    setError(null);
    try {
      await request(encodeURIComponent(characterId));
      await onSaved?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : failed);
    } finally {
      setBusy(false);
    }
  }
  const choose = (name: string) => (name === '' ? undefined
    : send((id) => apiClient.put(`/api/inventory/${id}/lifestyle`, { name }), 'Could not change the Lifestyle'));
  const move = (act: HomeAct, name: string) => send(async (id) => {
    const { balance } = await apiClient.post<{ balance: number }>(`/api/inventory/${id}/home`, { act, name });
    if (characterId) useInventoryStore.getState().noteBalance(characterId, balance);
    setPicked('');
  }, 'Could not move');
  const pay = (what: BillKind) => send(async (id) => {
    const { balance } = await apiClient.post<{ balance: number }>(`/api/inventory/${id}/pay-bill`, { what });
    if (characterId) useInventoryStore.getState().noteBalance(characterId, balance);
  }, 'Could not pay');
  const payFirst = (what: BillKind) => send((id) => apiClient.put(`/api/inventory/${id}/pay-first`, { what }), 'Could not change what is paid first');
  const setMember = (member: boolean) => send((id) => apiClient.put(`/api/inventory/${id}/corporation`, { member }), 'Could not change the Corporation');

  const early = dead || living?.hunger?.failed || due?.bills.some((b) => b.what === 'hospital') ? 0 : (living?.hospital_debts ?? []).reduce((sum, d) => sum + d.eb, 0); // #623: before it is due

  return (
    <ScanPanel>
      <SectionLabel label="Home and Lifestyle" />
      <div className="px-3 py-2 space-y-2">
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {livingLines(living, rows).map(({ label, value, detail }) => (
            <div key={label}>
              <dt className="text-[10px] tracking-[0.14em] uppercase text-[#5a8a9a]">{label}</dt>
              <dd className="text-xs text-[#a8c4d4] break-words">{value}</dd>
              {detail && <dd className="text-xs text-[#5a8a9a] break-words">{detail}</dd>}
            </div>
          ))}
        </dl>
        {due && (
          <div role="alert" className="border border-danger/50 px-2 py-2 space-y-2">
            <p className="text-xs text-danger">{due.text}</p>
            {characterId && onSaved && due.bills.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {due.bills.map((b) => (
                  <Button key={b.what} size="sm" variant="outline" disabled={busy || b.eb === null} onClick={() => void pay(b.what)} className="h-7 px-3 text-xs rounded-none">
                    {`Pay ${b.what === 'rent' ? 'the rent' : b.what === 'hospital' ? 'the hospital' : b.name}${b.eb === null ? ' (cost not in catalog)' : `, ${b.eb.toLocaleString()} eb`}`}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}
        {characterId && onSaved && early > 0 && (
          <Button size="sm" variant="outline" disabled={off} onClick={() => void pay('hospital')} className="h-7 px-3 text-xs rounded-none">
            {`Pay the hospital now, ${early.toLocaleString()} eb`}
          </Button>
        )}
        {characterId && onSaved && (tiers.length === 0
          ? <p className="text-xs text-[#5a8a9a]">The Lifestyle table is not in the catalog. Import the Core Rulebook to choose one.</p>
          : (
            <label className="block text-xs text-[#5a8a9a] space-y-1">
              <span>{due?.bills.some((b) => b.what === 'lifestyle') ? 'Lifestyle for this month' : living?.lifestyle ? 'Lifestyle from next month' : 'Lifestyle'}</span>
              <select
                className="w-full border border-border bg-surface px-3 py-2 text-sm text-text"
                value={listed?.name ?? ''}
                disabled={off}
                onChange={(e) => void choose(e.target.value)}
              >
                {!listed && <option value="">{chosen ? `${chosen} (not in catalog)` : 'Choose...'}</option>}
                {tiers.map((t) => <option key={t.name} value={t.name}>{`${t.name}, ${t.cost.toLocaleString()} eb a month`}</option>)}
              </select>
            </label>
          ))}
        {characterId && onSaved && gameDate !== null && living?.home?.tenure === 'rented' && (
          <label className="block text-xs text-[#5a8a9a] space-y-1">
            <span>If the money does not cover both on the 1st, pay first</span>
            <select
              className="w-full border border-border bg-surface px-3 py-2 text-sm text-text"
              value={living.pay_first ?? 'lifestyle'}
              disabled={busy}
              onChange={(e) => void payFirst(e.target.value as BillKind)}
            >
              <option value="lifestyle">The Lifestyle (better evicted than starved)</option>
              <option value="rent">The rent</option>
            </select>
          </label>
        )}
        {characterId && onSaved && homes.length > 0 && (
          <div className="space-y-2">
            <label className="block text-xs text-[#5a8a9a] space-y-1">
              <span>Another home</span>
              <select
                className="w-full border border-border bg-surface px-3 py-2 text-sm text-text"
                value={home?.name ?? ''}
                disabled={off}
                onChange={(e) => setPicked(e.target.value)}
              >
                <option value="">Choose...</option>
                {homes.map((h) => <option key={h.name} value={h.name}>{h.name}</option>)}
              </select>
            </label>
            {home && (
              <div className="flex flex-wrap items-center gap-2">
                {home.choices.map((c) => (
                  <Button key={c.act} size="sm" variant="outline" disabled={off} onClick={() => void move(c.act, home.name)} className="h-7 px-3 text-xs rounded-none">{c.label}</Button>
                ))}
                {home.why && <p className="text-xs text-[#5a8a9a]">{home.why}</p>}
              </div>
            )}
          </div>
        )}
        {characterId && onSaved && hasRole(character, 'Exec') && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void setMember(living?.left_corporation === true)} className="h-7 px-3 text-xs rounded-none">
            {living?.left_corporation ? 'Joined a Corporation' : 'Left the Corporation'}
          </Button>
        )}
        {events.length > 0 && (
          <ul aria-label="What the months brought" className="text-xs text-[#5a8a9a] space-y-0.5">
            {events.map((line, i) => <li key={`${i}-${line}`} className="break-words">{line}</li>)}
          </ul>
        )}
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      </div>
    </ScanPanel>
  );
}
