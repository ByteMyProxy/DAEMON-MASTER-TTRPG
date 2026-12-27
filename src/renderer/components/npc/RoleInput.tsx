import { useState, useEffect } from 'react';
import { NPC_ROLES, parseRole, buildRole } from '@/data/npcRoles';

/**
 * Two-part role input: a base-role select + optional free-text flavor.
 * Serializes to `"Fixer — Black Market"` or `"Fixer"` if no flavor.
 * value/onChange work with the combined position string.
 */
export function RoleInput({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (combined: string | null) => void;
  className?: string;
}) {
  const { base: initBase, flavor: initFlavor } = parseRole(value || null);
  const [base, setBase] = useState(initBase);
  const [flavor, setFlavor] = useState(initFlavor);

  // Sync when value changes externally (e.g. prefill)
  useEffect(() => {
    const { base: b, flavor: f } = parseRole(value || null);
    setBase(b);
    setFlavor(f);
  }, [value]);

  function handleBaseChange(newBase: string) {
    setBase(newBase);
    onChange(buildRole(newBase, flavor));
  }

  function handleFlavorChange(newFlavor: string) {
    setFlavor(newFlavor);
    onChange(buildRole(base, newFlavor));
  }

  return (
    <div className={`flex gap-1.5 ${className ?? ''}`}>
      <select
        className="bg-muted border border-border text-text-muted text-xs px-2 py-1.5 rounded-sm focus:outline-none focus:border-neon-cyan/40 flex-shrink-0"
        value={base}
        onChange={(e) => handleBaseChange(e.target.value)}
      >
        <option value="">Job…</option>
        {base && !(NPC_ROLES as readonly string[]).includes(base) && <option value={base}>{base}</option>}
        {NPC_ROLES.map((r) => (
          <option key={r} value={r}>{r}</option>
        ))}
      </select>
      <input
        className="flex-1 min-w-0 bg-muted border border-border px-2 py-1.5 text-xs text-text-muted focus:outline-none focus:border-neon-cyan/40 rounded-sm"
        placeholder="Specialty (e.g. Black Market, Street)"
        value={flavor}
        onChange={(e) => handleFlavorChange(e.target.value)}
        maxLength={80}
      />
    </div>
  );
}
