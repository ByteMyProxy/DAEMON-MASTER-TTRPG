import { useState, useMemo, useEffect, useRef } from 'react';
import { ChevronDown, ChevronRight, ArrowUpDown, Clock, Plus } from 'lucide-react';
import { useNpcStore } from '@/state/npcStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useWindowContext } from '@/components/layout/WindowFrame';
import { useCampaignStore } from '@/state/campaignStore';
import { NpcCard } from '@/components/npc/NpcCard';
import { NpcFilterSidebar } from '@/components/npc/NpcFilterSidebar';
import { NpcEmptyState } from '@/components/npc/NpcEmptyState';
import { NpcDetailView } from '@/components/npc/NpcDetailView';
import { NpcCreateModal } from '@/components/npc/NpcCreateModal';
import { CampaignIntelTab } from '@/components/npc/CampaignIntelTab';
import { NPC_ARCHETYPES } from '@/data/npcArchetypes';
import { baseRole } from '@/data/npcRoles';
import type { NpcRow, NpcCreatePayload } from '@shared/types/npc';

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

interface NpcPageProps {
  npcId?: string;
  defaultTab?: string;
  /** Changes with every link that is pressed, so the same link works again. */
  opened?: string;
}

export function NpcPage({ npcId: initialNpcId, defaultTab, opened }: NpcPageProps) {
  /** The page's own tab a link asks for; anything else is a tab of the person. */
  const listTab = defaultTab === 'Contacts' || defaultTab === 'Intel' ? defaultTab : null;
  const { windowId, pushHistory } = useWindowContext();

  // Keep a stable ref to pushHistory so effects don't re-run when the function identity changes
  const pushHistoryRef = useRef(pushHistory);
  pushHistoryRef.current = pushHistory;

  // History is the single source of truth for which NPC (if any) is active.
  // initialProps.npcId is only used to seed the first history push — after that,
  // all navigation (including "< Contacts") is driven by history entries.
  const historyRoute = useWindowManagerStore((s) => {
    const w = s.windows.find((w) => w.id === windowId);
    if (!w || w.historyIndex < 0 || w.history.length === 0) return null;
    return w.history[w.historyIndex];
  });
  const activeNpcId = historyRoute?.startsWith('npc:') ? historyRoute.slice(4) : null;

  // On mount: push the initial route so history is populated from the first render.
  const rootPushed = useRef(false);
  useEffect(() => {
    if (rootPushed.current) return;
    rootPushed.current = true;
    pushHistoryRef.current(initialNpcId ? `npc:${initialNpcId}` : 'npc-list');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A later link goes where it says (#117). The route that is shown is not pushed again: a delete goes one entry back.
  const [pageTab, setPageTab] = useState<'Contacts' | 'Intel'>(listTab ?? 'Contacts');
  const followed = useRef(opened); // the first one is the effect above
  useEffect(() => {
    if (!opened || followed.current === opened) return;
    followed.current = opened;
    if (listTab) setPageTab(listTab);
    const to = initialNpcId ? `npc:${initialNpcId}` : listTab ? 'npc-list' : null;
    if (to && to !== historyRoute) pushHistoryRef.current(to);
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps

  const campaignId = useCampaignStore.getState().activeCampaign?.id ?? '';

  // All hooks must run unconditionally before any conditional return.
  const { npcs, isLoading } = useNpcStore();
  const [search, setSearch] = useState('');
  const [relationFilter, setRelationFilter] = useState<string | null>(null);
  const [orgFilter, setOrgFilter] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<'recent' | 'name'>('recent');
  const [showCreate, setShowCreate] = useState(false);
  const [createPrefill, setCreatePrefill] = useState<Partial<NpcCreatePayload> | undefined>();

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
    if (roleFilter) r = r.filter((n) => baseRole(n.position) === roleFilter);
    return sortBy === 'recent'
      ? [...r].sort((a, b) => (b.last_interaction ?? '').localeCompare(a.last_interaction ?? ''))
      : [...r].sort((a, b) => a.name.localeCompare(b.name));
  }, [npcs, search, relationFilter, orgFilter, roleFilter, sortBy]);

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

  const allRoles = useMemo(
    () => [...new Set(npcs.map((n) => baseRole(n.position)).filter((p) => p !== ''))].sort(),
    [npcs]
  );

  // If an NPC is active (via prop or history), render detail view
  if (activeNpcId) {
    return <NpcDetailView key={activeNpcId} npcId={activeNpcId} campaignId={campaignId} defaultTab={listTab ? undefined : defaultTab} />;
  }

  function handleCreateClick(archetypeLabel?: string) {
    if (archetypeLabel) {
      const found = NPC_ARCHETYPES.find(
        (a) => a.label.toLowerCase() === archetypeLabel.toLowerCase()
      );
      setCreatePrefill(found ? {
        relationship: found.defaults.relationship,
        organization: found.defaults.organization ?? null,
        position: found.defaults.position ?? null,
        backstory: found.defaults.backstory ?? null,
      } : undefined);
    } else {
      setCreatePrefill(undefined);
    }
    setShowCreate(true);
  }

  if (!isLoading && npcs.length === 0 && pageTab === 'Contacts') {
    return (
      <>
        <div className="flex border-b border-border">
          {(['Contacts', 'Intel'] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setPageTab(tab)}
              className={`px-4 py-2 text-sm transition-colors ${pageTab === tab ? 'border-b-2 border-cyan-400 text-cyan-400' : 'text-muted-foreground hover:text-text'}`}
            >
              {tab}
            </button>
          ))}
        </div>
        <NpcEmptyState onCreateClick={handleCreateClick} />
        {showCreate && (
          <NpcCreateModal prefill={createPrefill} onClose={() => setShowCreate(false)} />
        )}
      </>
    );
  }

  if (pageTab === 'Intel') {
    return (
      <div className="flex flex-col h-full overflow-hidden">
        <div className="flex border-b border-border flex-shrink-0">
          {(['Contacts', 'Intel'] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setPageTab(tab)}
              className={`px-4 py-2 text-sm transition-colors ${pageTab === tab ? 'border-b-2 border-cyan-400 text-cyan-400' : 'text-muted-foreground hover:text-text'}`}
            >
              {tab}
            </button>
          ))}
        </div>
        <div className="flex-1 overflow-hidden">
          <CampaignIntelTab />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Top-level tab strip */}
      <div className="flex border-b border-border flex-shrink-0">
        {(['Contacts', 'Intel'] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setPageTab(tab)}
            className={`px-4 py-2 text-sm transition-colors ${pageTab === tab ? 'border-b-2 border-cyan-400 text-cyan-400' : 'text-muted-foreground hover:text-text'}`}
          >
            {tab}
          </button>
        ))}
      </div>

      <div className="flex flex-1 overflow-hidden">
      <NpcFilterSidebar
        orgs={allOrgs}
        roles={allRoles}
        activeRelationship={relationFilter}
        onRelationshipChange={setRelationFilter}
        activeOrg={orgFilter}
        onOrgChange={setOrgFilter}
        activeRole={roleFilter}
        onRoleChange={setRoleFilter}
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

      </div>{/* end flex-1 (filter + list) */}

      {showCreate && (
        <NpcCreateModal prefill={createPrefill} onClose={() => setShowCreate(false)} />
      )}
    </div>
  );
}
