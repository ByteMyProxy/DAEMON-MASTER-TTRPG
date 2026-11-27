import { useCatalogStore } from '@/state/catalogStore';
import type { CatalogAvailability } from './catalogAvailability';

interface CatalogNoticeProps {
  availability: CatalogAvailability;
  /** Fixed, code-supplied section name (for example "weapons"). Never catalog or user text. */
  label: string;
  /** True when a sourcebook filter is active and matches nothing in this section. */
  filteredEmpty?: boolean;
  /** Fixed, code-supplied second line for the empty/examples notices. Never catalog or user text. */
  detail?: string;
}

const BOX = 'border border-l-2 bg-surface-raised px-3 py-2 font-mono text-xs';

/** Fixed-text notice for one catalog section (loading, error, empty, examples only, filter with no match). */
export function CatalogNotice({ availability, label, filteredEmpty = false, detail }: CatalogNoticeProps) {
  if (availability === 'loading') {
    return (
      <div role="status" className={`${BOX} border-neon-cyan/40 border-l-neon-cyan text-neon-cyan`}>
        Loading {label}...
      </div>
    );
  }
  if (availability === 'error') {
    return (
      <div role="alert" className={`${BOX} flex flex-wrap items-center gap-3 border-danger/60 border-l-danger text-danger`}>
        <span>Could not load the game catalog. The {label} list will appear once it loads.</span>
        <button
          type="button"
          onClick={() => { void useCatalogStore.getState().load(); }}
          className="border border-neon-cyan/50 px-3 py-1 text-neon-cyan transition-colors hover:bg-neon-cyan/10"
        >
          Retry
        </button>
      </div>
    );
  }
  if (availability === 'empty') {
    return (
      <div role="status" className={`${BOX} border-warning/50 border-l-warning text-warning`}>
        No {label} in the catalog yet. Import the Core Rulebook to unlock {label}.
        {detail && <div className="mt-1">{detail}</div>}
      </div>
    );
  }
  return (
    <>
      {availability === 'examples' && (
        <div role="status" className={`${BOX} border-warning/50 border-l-warning text-warning`}>
          Showing example {label} only. Import the Core Rulebook to unlock the full list.
          {detail && <div className="mt-1">{detail}</div>}
        </div>
      )}
      {filteredEmpty && (
        <div role="status" className={`${BOX} border-neon-cyan/40 border-l-neon-cyan text-text-muted`}>
          No {label} from the selected sourcebook. Choose All Sourcebooks to see every item.
        </div>
      )}
    </>
  );
}
