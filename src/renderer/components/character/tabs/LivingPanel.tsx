import { useMemo, useState } from 'react';
import { ApiError, apiClient } from '@/lib/api';
import { homeChoices, livingLines } from '@/lib/livingText';
import { useCatalogStore } from '@/state/catalogStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { Button } from '@/components/ui/button';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { useGmControlledSheet } from '../GmControl';
import { getEconomy } from '@shared/data/GameDataLoader';
import { lifestyleRow, lifestyleRows, readLiving, type HomeAct } from '@shared/rules/living';
import type { CyberpunkCharacter } from '@shared/types/character';

interface LivingPanelProps {
  character: CyberpunkCharacter;
  characterId?: string;
  /** Absent = read-only. */
  onSaved?: () => void | Promise<void>;
}

/** The home and the Lifestyle with what they cost each month (#616), and moving (#617, Core PDF p.154, p.378-381). */
export function LivingPanel({ character, characterId, onSaved }: LivingPanelProps) {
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
  const setMember = (member: boolean) => send((id) => apiClient.put(`/api/inventory/${id}/corporation`, { member }), 'Could not change the Corporation');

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
        {characterId && onSaved && (tiers.length === 0
          ? <p className="text-xs text-[#5a8a9a]">The Lifestyle table is not in the catalog. Import the Core Rulebook to choose one.</p>
          : (
            <label className="block text-xs text-[#5a8a9a] space-y-1">
              <span>{living?.lifestyle ? 'Lifestyle from next month' : 'Lifestyle'}</span>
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
        {characterId && onSaved && character.role === 'Exec' && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void setMember(living?.left_corporation === true)} className="h-7 px-3 text-xs rounded-none">
            {living?.left_corporation ? 'Joined a Corporation' : 'Left the Corporation'}
          </Button>
        )}
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      </div>
    </ScanPanel>
  );
}
