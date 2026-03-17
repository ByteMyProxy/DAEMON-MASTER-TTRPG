import { useState, useMemo, useEffect, useRef } from 'react';
import { ChevronDown, ChevronRight, ArrowUpDown, Clock, Plus } from 'lucide-react';
import { useNpcStore } from '@/state/npcStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useWindowContext } from '@/components/layout/WindowFrame';
import { NpcCard } from '@/components/npc/NpcCard';
import { NpcFilterSidebar } from '@/components/npc/NpcFilterSidebar';
import { NpcEmptyState } from '@/components/npc/NpcEmptyState';
import type { NpcRow } from '@shared/types/npc';

// Phase 3: NpcDetailView and NpcCreateModal will be real components.
// For now, render a placeholder so the window opens correctly with the npcId prop.
function NpcDetailPlaceholder({ npcId }: { npcId: string }) {
  return (
    <div className="flex items-center justify-center h-full text-text-muted text-sm">
      <div className="text-center">
        <div className="font-mono text-neon-cyan/50 mb-2">NPC // {npcId.slice(0, 8)}</div>
        <div>Detail view available in next update.</div>
      </div>
    </div>
  );
}

function NpcCreateModal({ archetype, onClose }: { archetype?: string; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
      <div className="bg-surface border border-border rounded-sm p-6 w-96 text-center">
        <div className="text-text-muted text-sm mb-4">
          NPC creation form coming in Phase 3.
          {archetype && <div className="mt-1 text-neon-cyan/70">Archetype: {archetype}</div>}
        </div>
        <button
          className="text-xs border border-border px-3 py-1.5 text-text-muted hover:text-text rounded-sm"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </div>
  );
}

function CollapsibleOrgSection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section>
      <button
        className="flex items-center gap-1.5 w-full text-left mb-2 group"
        onClick={() => setOpen((o) => !o)}
      >
        {open
          ? <ChevronDown className="w-3.5 h-3.5 text-text-muted" />
          : <ChevronRight className="w-3.5 h-3.5 text-text-muted" />
        }
        <span className="text-xs font-semibold text-text-muted uppercase tracking-wide">
          {title}
        </span>
        <span className="text-xs text-text-muted/60 ml-1">({count})</span>
      </button>
      {open && <div className="space-y-1.5">{children}</div>}
    </section>
  );
}

export function NpcPage({ npcId: initialNpcId, defaultTab }: { npcId?: string; defaultTab?: string }) {
  const { windowId, pushHistory } = useWindowContext();

  // Derive active npcId: prefer initialProps (entity-chip open), then current history route
  const historyNpcId = useWindowManagerStore((s) => {
    const w = s.windows.find((w) => w.id === windowId);
    if (!w || w.historyIndex < 0) return null;
    const route = w.history[w.historyIndex];
    return route?.startsWith('npc:') ? route.slice(4) : null;
  });
  const activeNpcId = initialNpcId ?? historyNpcId;

  // Push a root history entry so the list sits at index 0 and NPC detail at index 1,
  // making the window back-button active when drilling into a detail view.
  const rootPushed = useRef(false);
  useEffect(() => {
    if (!initialNpcId && !rootPushed.current) {
      rootPushed.current = true;
      pushHistory('npc-list');
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // If an NPC is active (via prop or history), render detail view
  if (activeNpcId) return <NpcDetailPlaceholder npcId={activeNpcId} />;

  const { npcs, isLoading } = useNpcStore();
  const [search, setSearch] = useState('');
  const [relationFilter, setRelationFilter] = useState<string | null>(null);
  const [orgFilter, setOrgFilter] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<'recent' | 'name'>('recent');
  const [showCreate, setShowCreate] = useState(false);
  const [createArchetype, setCreateArchetype] = useState<string | undefined>();

  const filtered = useMemo(() => {
    let r: NpcRow[] = npcs;
    if (search.trim()) {
      const q = search.toLowerCase();
      r = r.filter((n) =>
        n.name.toLowerCase().includes(q) ||
        n.organization?.toLowerCase().includes(q)
      );
    }
    if (relationFilter) r = r.filter((n) => n.relationship === relationFilter);
    if (orgFilter) r = r.filter((n) => n.organization === orgFilter);
    return sortBy === 'recent'
      ? [...r].sort((a, b) => (b.last_interaction ?? '').localeCompare(a.last_interaction ?? ''))
      : [...r].sort((a, b) => a.name.localeCompare(b.name));
  }, [npcs, search, relationFilter, orgFilter, sortBy]);

  const pinned = filtered.filter((n) => n.pinned);
  const unpinned = filtered.filter((n) => !n.pinned);

  const grouped = useMemo(() => {
    const map = new Map<string, NpcRow[]>();
    for (const npc of unpinned) {
      const key = npc.organization ?? '— No Organization';
      map.set(key, [...(map.get(key) ?? []), npc]);
    }
    return map;
  }, [unpinned]);

  const allOrgs = useMemo(
    () => [...new Set(npcs.map((n) => n.organization).filter((o): o is string => o !== null))],
    [npcs]
  );

  function handleCreateClick(archetype?: string) {
    setCreateArchetype(archetype);
    setShowCreate(true);
  }

  if (!isLoading && npcs.length === 0) {
    return (
      <>
        <NpcEmptyState onCreateClick={handleCreateClick} />
        {showCreate && (
          <NpcCreateModal archetype={createArchetype} onClose={() => setShowCreate(false)} />
        )}
      </>
    );
  }

  return (
    <div className="flex h-full overflow-hidden">
      <NpcFilterSidebar
        orgs={allOrgs}
        activeRelationship={relationFilter}
        onRelationshipChange={setRelationFilter}
        activeOrg={orgFilter}
        onOrgChange={setOrgFilter}
      />

      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Header: search + sort + add */}
        <div className="flex gap-2 p-3 border-b border-border items-center">
          <input
            className="flex-1 bg-muted rounded px-3 py-1.5 text-sm border border-border focus:border-neon-cyan/40 outline-none"
            placeholder="Search contacts..."
            value={search}
            maxLength={200}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button
            className="p-1.5 rounded hover:bg-muted transition-colors text-text-muted hover:text-text"
            title={sortBy === 'recent' ? 'Sort by name' : 'Sort by recent'}
            onClick={() => setSortBy((s) => s === 'recent' ? 'name' : 'recent')}
          >
            {sortBy === 'recent'
              ? <ArrowUpDown className="w-4 h-4" />
              : <Clock className="w-4 h-4" />
            }
          </button>
          <button
            className="flex items-center gap-1 text-xs px-2.5 py-1.5 border border-neon-cyan/30 text-neon-cyan hover:bg-neon-cyan/10 rounded-sm transition-colors"
            onClick={() => handleCreateClick()}
          >
            <Plus className="w-3.5 h-3.5" />
            Add NPC
          </button>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto p-3 space-y-4">
          {isLoading && (
            <div className="text-center text-text-muted text-sm py-8">Loading contacts...</div>
          )}

          {!isLoading && filtered.length === 0 && (
            <div className="text-center text-text-muted text-sm py-8">No contacts match your filters.</div>
          )}

          {pinned.length > 0 && (
            <section>
              <h3 className="text-xs font-semibold text-neon-cyan/70 uppercase tracking-wider mb-2">
                Pinned
              </h3>
              <div className="space-y-1.5">
                {pinned.map((n) => <NpcCard key={n.id} npc={n} />)}
              </div>
            </section>
          )}

          {[...grouped.entries()].map(([org, list]) => (
            <CollapsibleOrgSection key={org} title={org} count={list.length}>
              {list.map((n) => <NpcCard key={n.id} npc={n} />)}
            </CollapsibleOrgSection>
          ))}
        </div>
      </div>

      {showCreate && (
        <NpcCreateModal archetype={createArchetype} onClose={() => setShowCreate(false)} />
      )}
    </div>
  );
}
