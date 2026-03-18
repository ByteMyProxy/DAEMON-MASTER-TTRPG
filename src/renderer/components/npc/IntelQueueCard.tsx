import { useState, useRef, useEffect } from 'react';
import { Unlink } from 'lucide-react';
import { attributeIntel, unattributeIntel, resolveIntel, deleteIntel } from '@/lib/api';
import { useNpcStore } from '@/state/npcStore';
import { useCampaignStore } from '@/state/campaignStore';
import type { IntelRow } from '@shared/types/npc';

const SOURCE_BADGE_CLASSES: Record<IntelRow['source'], string> = {
  netrun:  'text-xs font-mono px-1.5 py-0.5 rounded bg-cyan-900/40 text-cyan-400 border border-cyan-700/40',
  mission: 'text-xs font-mono px-1.5 py-0.5 rounded bg-amber-900/40 text-amber-400 border border-amber-700/40',
  manual:  'text-xs font-mono px-1.5 py-0.5 rounded bg-muted text-text-muted border border-border',
};

const RELATIONSHIP_COLORS: Record<string, string> = {
  friendly: 'text-green-400',
  allied:   'text-green-400',
  neutral:  'text-yellow-400',
  hostile:  'text-red-400',
  enemy:    'text-red-400',
};

export function IntelQueueCard({
  item,
  onUpdate,
}: {
  item: IntelRow;
  onUpdate: (updated: IntelRow) => void;
}) {
  const npcs = useNpcStore((s) => s.npcs);
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id);
  const [attributing, setAttributing] = useState(false);
  const [search, setSearch] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const filteredNpcs = npcs.filter((n) =>
    n.name.toLowerCase().includes(search.toLowerCase()) ||
    (n.organization ?? '').toLowerCase().includes(search.toLowerCase())
  );

  const attributedNpc = item.attributed_npc_id
    ? npcs.find((n) => n.id === item.attributed_npc_id)
    : null;

  // Close dropdown on outside click
  useEffect(() => {
    if (!dropdownOpen) return;
    function handleClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [dropdownOpen]);

  // Focus input when attribution mode opens
  useEffect(() => {
    if (attributing) {
      setTimeout(() => inputRef.current?.focus(), 0);
    } else {
      setSearch('');
      setDropdownOpen(false);
    }
  }, [attributing]);

  async function handleSelect(npcId: string) {
    if (!campaignId) return;
    setLoading(true);
    try {
      const updated = await attributeIntel(campaignId, item.id, npcId);
      onUpdate(updated);
      setAttributing(false);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="border border-border rounded p-3 bg-card/50">
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap mb-1">
            <span className={SOURCE_BADGE_CLASSES[item.source]}>
              {item.source.toUpperCase()}
            </span>
            {item.hot && (
              <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-red-900/40 text-red-400 border border-red-700/40">
                🔥 HOT
              </span>
            )}
            {item.source_ref && (
              <span className="text-xs text-text-muted/60 truncate">{item.source_ref}</span>
            )}
          </div>
          <p className="text-sm">{item.description}</p>
          {item.estimated_value && (
            <p className="text-xs text-text-muted mt-0.5">Value: {item.estimated_value}</p>
          )}
          {attributedNpc && (
            <p className="text-xs text-green-400 mt-1">
              → {attributedNpc.name}
              <span className={`ml-1 ${RELATIONSHIP_COLORS[attributedNpc.relationship] ?? 'text-text-muted'}`}>
                ({attributedNpc.relationship})
              </span>
            </p>
          )}
          <p className="text-xs text-text-muted/50 mt-1">{item.acquired_at}</p>
        </div>

        <div className="flex flex-col gap-1 flex-shrink-0 items-end">
          {!item.attributed_npc_id && (
            <button
              onClick={() => setAttributing((v) => !v)}
              className={`text-xs px-2 py-1 rounded border transition-colors whitespace-nowrap ${
                attributing
                  ? 'border-neon-cyan/40 text-neon-cyan bg-neon-cyan/5'
                  : 'border-border hover:border-neon-cyan/40 hover:text-neon-cyan'
              }`}
            >
              {attributing ? 'Cancel' : 'Attribute →'}
            </button>
          )}
          {item.attributed_npc_id && !item.resolved_at && (
            <button
              disabled={loading}
              onClick={async () => {
                if (!campaignId) return;
                setLoading(true);
                try {
                  const updated = await resolveIntel(campaignId, item.id);
                  onUpdate(updated);
                } finally {
                  setLoading(false);
                }
              }}
              className="text-xs px-2 py-1 rounded border border-green-700/40 text-green-400 hover:bg-green-900/20 transition-colors whitespace-nowrap disabled:opacity-50"
            >
              Mark Resolved ✓
            </button>
          )}
          {/* Unlink + Delete row */}
          <div className="flex items-center gap-0.5">
          {item.attributed_npc_id && (
            <button
              disabled={loading}
              title="Remove attribution"
              onClick={async () => {
                if (!campaignId) return;
                setLoading(true);
                try {
                  const updated = await unattributeIntel(campaignId, item.id);
                  onUpdate(updated);
                } finally {
                  setLoading(false);
                }
              }}
              className="text-text-muted/40 hover:text-amber-400 transition-colors p-1 disabled:opacity-50"
            >
              <Unlink className="w-3.5 h-3.5" />
            </button>
          )}
          {confirmDelete ? (
            <div className="flex items-center gap-1">
              <button
                disabled={loading}
                onClick={async () => {
                  if (!campaignId) return;
                  setLoading(true);
                  try {
                    await deleteIntel(campaignId, item.id);
                    onUpdate({ ...item, resolved_at: '__deleted__' });
                  } finally {
                    setLoading(false);
                    setConfirmDelete(false);
                  }
                }}
                className="text-xs px-2 py-1 rounded border border-red-700/40 text-red-400 hover:bg-red-900/20 transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                Confirm
              </button>
              <button
                onClick={() => setConfirmDelete(false)}
                className="text-xs px-2 py-1 rounded border border-border text-text-muted hover:text-text transition-colors"
              >
                ✕
              </button>
            </div>
          ) : (
            <button
              title="Delete intel item"
              onClick={() => setConfirmDelete(true)}
              className="text-xs text-text-muted/40 hover:text-red-400 transition-colors p-1"
            >
              🗑
            </button>
          )}
          </div>{/* end Unlink + Delete row */}
        </div>
      </div>

      {attributing && (
        <div className="mt-2 pt-2 border-t border-border">
          <div ref={containerRef} className="relative">
            <input
              ref={inputRef}
              placeholder="Type a contact name…"
              value={search}
              maxLength={100}
              onChange={(e) => {
                setSearch(e.target.value);
                setDropdownOpen(true);
              }}
              onFocus={() => setDropdownOpen(true)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setDropdownOpen(false);
                  setAttributing(false);
                }
              }}
              className="w-full text-xs bg-muted rounded px-2.5 py-1.5 border border-border focus:border-neon-cyan/40 outline-none pr-7"
            />
            {search && (
              <button
                tabIndex={-1}
                onClick={() => { setSearch(''); inputRef.current?.focus(); }}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted/50 hover:text-text-muted text-xs leading-none"
              >
                ✕
              </button>
            )}

            {dropdownOpen && (
              <div className="absolute z-50 top-full left-0 right-0 mt-1 bg-surface-raised border border-border rounded shadow-lg max-h-48 overflow-y-auto">
                {filteredNpcs.length === 0 ? (
                  <div className="px-3 py-2 text-xs text-text-muted/50 italic">
                    {search ? 'No contacts match' : 'No contacts yet'}
                  </div>
                ) : (
                  filteredNpcs.map((n) => (
                    <button
                      key={n.id}
                      disabled={loading}
                      onMouseDown={(e) => {
                        // mousedown fires before blur — prevent input from losing focus first
                        e.preventDefault();
                        handleSelect(n.id);
                      }}
                      className="w-full text-left text-xs px-3 py-2 flex items-center gap-2 hover:bg-muted/70 transition-colors disabled:opacity-50"
                    >
                      <span className="font-medium flex-1 truncate">{n.name}</span>
                      <span className={`flex-shrink-0 ${RELATIONSHIP_COLORS[n.relationship] ?? 'text-text-muted'}`}>
                        {n.relationship}
                      </span>
                      {n.organization && (
                        <span className="flex-shrink-0 text-text-muted/60 truncate max-w-[80px]">
                          {n.organization}
                        </span>
                      )}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
