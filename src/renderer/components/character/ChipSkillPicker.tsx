import { useMemo, useState } from 'react';
import { getSkills } from '@shared/data/GameDataLoader';
import { readChipSkill } from '@shared/data/skillChip';
import { buildSkillCatalogMap, isSpecialisationBase, specialisationPrompt } from '@shared/rules/improvement';
import { useCatalogStore } from '@/state/catalogStore';

interface ChipSkillPickerProps {
  /** The chip's catalog name: an (x2) chip is for Skills with (x2) cost, the other one for the rest. */
  chipName: string;
  /** What the button says about the choice: it is final on a bought chip. */
  action: string;
  onChoose: (skill: string) => void;
  disabled?: boolean;
}

const FIELD = 'bg-void border border-border px-1.5 py-0.5 text-xs text-text-primary focus:outline-none focus:border-neon-green/50';

/** Which Skill a Skill Chip was made for (#550, Core PDF p.361). A Skill learned per specialty asks for the specialty. */
export function ChipSkillPicker({ chipName, action, onChoose, disabled }: ChipSkillPickerProps) {
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  const [picked, setPicked] = useState('');
  const [specialty, setSpecialty] = useState('');
  const catalog = useMemo(() => buildSkillCatalogMap(getSkills()), [snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const options = useMemo(() => [...catalog.values()].map((s) => s.name)
    .filter((n) => 'skill' in readChipSkill(isSpecialisationBase(n) ? `${n} (x)` : n, chipName, catalog))
    .sort((a, b) => a.localeCompare(b)), [catalog, chipName]);
  const needsSpecialty = isSpecialisationBase(picked);
  const chosen = readChipSkill(needsSpecialty ? `${picked} (${specialty.trim()})` : picked, chipName, catalog);
  const skill = 'skill' in chosen ? chosen.skill : null;

  if (options.length === 0) return <p className="text-xs text-text-muted">The skill list is not in the catalog yet.</p>;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select value={picked} onChange={(e) => { setPicked(e.target.value); setSpecialty(''); }} disabled={disabled} className={FIELD} aria-label={`Skill of the ${chipName}`}>
        <option value="">Choose its Skill…</option>
        {options.map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
      {needsSpecialty && (
        <input
          value={specialty} onChange={(e) => setSpecialty(e.target.value)} maxLength={40} disabled={disabled}
          placeholder={specialisationPrompt(picked)} aria-label={specialisationPrompt(picked)} className={FIELD}
        />
      )}
      <button
        type="button" disabled={disabled || skill === null} onClick={() => { if (skill !== null) onChoose(skill); }}
        className="border border-neon-green/40 px-2 py-0.5 text-xs text-neon-green disabled:opacity-40"
      >
        {action}
      </button>
    </div>
  );
}
