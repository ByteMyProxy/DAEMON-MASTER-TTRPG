import { useMemo, useState } from 'react';
import { ApiError, apiClient } from '@/lib/api';
import { livingLines } from '@/lib/livingText';
import { useCatalogStore } from '@/state/catalogStore';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { useGmControlledSheet } from '../GmControl';
import { getEconomy } from '@shared/data/GameDataLoader';
import { lifestyleRow, lifestyleRows, readLiving } from '@shared/rules/living';
import type { CyberpunkCharacter } from '@shared/types/character';

interface LivingPanelProps {
  character: CyberpunkCharacter;
  characterId?: string;
  /** Absent = read-only. */
  onSaved?: () => void | Promise<void>;
}

/** The home and the Lifestyle with what they cost each month (#616, Core PDF p.378-379). */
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

  async function choose(name: string) {
    if (!characterId || name === '') return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.put(`/api/inventory/${encodeURIComponent(characterId)}/lifestyle`, { name });
      await onSaved?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change the Lifestyle');
    } finally {
      setBusy(false);
    }
  }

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
                disabled={busy || gmControlled}
                onChange={(e) => void choose(e.target.value)}
              >
                {!listed && <option value="">{chosen ? `${chosen} (not in catalog)` : 'Choose...'}</option>}
                {tiers.map((t) => <option key={t.name} value={t.name}>{`${t.name}, ${t.cost.toLocaleString()} eb a month`}</option>)}
              </select>
            </label>
          ))}
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      </div>
    </ScanPanel>
  );
}
