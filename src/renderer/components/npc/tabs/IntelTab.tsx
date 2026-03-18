import { useEffect, useState } from 'react';
import { Unlink } from 'lucide-react';
import { listIntel, resolveIntel, unattributeIntel, deleteIntel } from '@/lib/api';
import { useIntelRevisionStore } from '@/state/intelRevisionStore';
import type { NpcRow, IntelRow } from '@shared/types/npc';

const SOURCE_BADGE_CLASSES: Record<IntelRow['source'], string> = {
  netrun:  'text-xs font-mono px-1.5 py-0.5 rounded bg-cyan-900/40 text-cyan-400 border border-cyan-700/40',
  mission: 'text-xs font-mono px-1.5 py-0.5 rounded bg-amber-900/40 text-amber-400 border border-amber-700/40',
  manual:  'text-xs font-mono px-1.5 py-0.5 rounded bg-muted text-text-muted border border-border',
};

function IntelItemRow({
  item,
  campaignId,
  onRemove,
}: {
  item: IntelRow;
  campaignId: string;
  onRemove: (id: string) => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleUnlink() {
    setLoading(true);
    try {
      await unattributeIntel(campaignId, item.id);
      onRemove(item.id);
      useIntelRevisionStore.getState().bump();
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
          </div>
          <p className="text-sm">{item.description}</p>
          {item.estimated_value && (
            <p className="text-xs text-text-muted mt-0.5">Value: {item.estimated_value}</p>
          )}
          <p className="text-xs text-text-muted/50 mt-1">{item.acquired_at}</p>
        </div>
        <div className="flex flex-col gap-1 items-end flex-shrink-0">
          <button
            disabled={loading}
            className="text-xs px-2 py-1 rounded border border-green-700/40 text-green-400 hover:bg-green-900/20 transition-colors whitespace-nowrap disabled:opacity-50"
            onClick={async () => {
              setLoading(true);
              try {
                const updated = await resolveIntel(campaignId, item.id);
                if (updated.resolved_at) {
                  onRemove(item.id);
                  useIntelRevisionStore.getState().bump();
                }
              } finally {
                setLoading(false);
              }
            }}
          >
            Mark Resolved ✓
          </button>
          <div className="flex items-center gap-0.5">
            <button
              disabled={loading}
              title="Remove attribution"
              onClick={() => void handleUnlink()}
              className="text-text-muted/40 hover:text-amber-400 transition-colors p-1 disabled:opacity-50"
            >
              <Unlink className="w-3.5 h-3.5" />
            </button>
            {confirmDelete ? (
              <div className="flex items-center gap-1">
                <button
                  disabled={loading}
                  onClick={async () => {
                    setLoading(true);
                    try {
                      await deleteIntel(campaignId, item.id);
                      onRemove(item.id);
                      useIntelRevisionStore.getState().bump();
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
          </div>
        </div>
      </div>
    </div>
  );
}

export function IntelTab({ npc, campaignId }: { npc: NpcRow; campaignId: string }) {
  const [items, setItems] = useState<IntelRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listIntel(campaignId)
      .then((data) =>
        setItems(
          data.filter((i) => i.attributed_npc_id === npc.id && !i.resolved_at)
        )
      )
      .catch((err) => setError(String(err)))
      .finally(() => setLoading(false));
  }, [campaignId, npc.id]);

  if (error) {
    return <div className="p-3 text-sm text-red-400">{error}</div>;
  }

  if (loading) {
    return <div className="p-3 text-xs text-text-muted/50 italic">Loading…</div>;
  }

  if (items.length === 0) {
    return (
      <div className="p-4 text-center">
        <p className="text-sm text-text-muted/60">No pending intel items</p>
        <p className="text-xs text-text-muted/40 mt-1">
          Attribute items to {npc.name} from the Intel tab.
        </p>
      </div>
    );
  }

  return (
    <div className="p-3 space-y-2">
      {items.map((item) => (
        <IntelItemRow
          key={item.id}
          item={item}
          campaignId={campaignId}
          onRemove={(id) => setItems((prev) => prev.filter((i) => i.id !== id))}
        />
      ))}
    </div>
  );
}
