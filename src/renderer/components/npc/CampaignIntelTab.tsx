import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { listIntel, createIntel } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { useIntelRevisionStore } from '@/state/intelRevisionStore';
import { IntelQueueCard } from '@/components/npc/IntelQueueCard';
import type { IntelRow } from '@shared/types/npc';

function ManualIntelEntryForm({
  campaignId,
  onSave,
  onCancel,
}: {
  campaignId: string;
  onSave: (item: IntelRow) => void;
  onCancel: () => void;
}) {
  const [description, setDescription] = useState('');
  const [acquiredAt, setAcquiredAt] = useState(new Date().toISOString().split('T')[0]);
  const [hot, setHot] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!description.trim()) return;
    setSubmitting(true);
    setErr(null);
    try {
      const created = await createIntel(campaignId, {
        source: 'manual',
        description: description.trim(),
        acquired_at: acquiredAt,
        hot,
      });
      onSave(created);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to create intel item');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="border border-border rounded p-3 bg-card/50 space-y-2">
      <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wide">Add Manual Intel</h4>
      {err && <p className="text-xs text-red-400">{err}</p>}
      <textarea
        required
        className="w-full text-sm bg-muted rounded px-2 py-1.5 border border-border focus:border-neon-cyan/40 outline-none resize-none"
        placeholder="Describe the intel item..."
        rows={2}
        maxLength={1000}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <div className="flex items-center gap-3">
        <label className="text-xs text-text-muted">
          Acquired:
          <input
            type="date"
            className="ml-1.5 bg-muted border border-border rounded px-1.5 py-0.5 text-xs focus:border-neon-cyan/40 outline-none"
            value={acquiredAt}
            onChange={(e) => setAcquiredAt(e.target.value)}
          />
        </label>
        <label className="flex items-center gap-1 text-xs text-text-muted cursor-pointer">
          <input
            type="checkbox"
            checked={hot}
            onChange={(e) => setHot(e.target.checked)}
            className="accent-red-400"
          />
          Hot
        </label>
      </div>
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={submitting || !description.trim()}
          className="text-xs px-3 py-1 rounded bg-neon-cyan/10 border border-neon-cyan/40 text-neon-cyan hover:bg-neon-cyan/20 transition-colors disabled:opacity-50"
        >
          {submitting ? 'Saving…' : 'Save Intel'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="text-xs px-3 py-1 rounded border border-border text-text-muted hover:text-text transition-colors"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

export function CampaignIntelTab() {
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id);
  const revision = useIntelRevisionStore((s) => s.revision);
  const [items, setItems] = useState<IntelRow[]>([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [unattributedOpen, setUnattributedOpen] = useState(true);
  const [attributedOpen, setAttributedOpen] = useState(true);
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setItems([]); setError(null); }, [campaignId]); // nothing of a campaign that was left
  useEffect(() => {
    if (!campaignId) return undefined;
    let gone = false;
    listIntel(campaignId)
      .then((data) => { if (!gone) { setItems(data); setError(null); } })
      .catch((err) => { if (!gone) setError(String(err)); });
    return () => { gone = true; };
  }, [campaignId, revision]);

  if (error) {
    return <div className="p-4 text-sm text-red-400">{error}</div>;
  }

  const unresolved = items.filter((i) => !i.resolved_at);
  const unattributed = unresolved.filter((i) => !i.attributed_npc_id);
  const attributed = unresolved.filter((i) => i.attributed_npc_id);
  const resolved = items.filter((i) => i.resolved_at);

  function handleUpdate(updated: IntelRow) {
    setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
    useIntelRevisionStore.getState().bump(); // the Agent counts what is open (#117)
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 border-b border-border flex-shrink-0">
        <span className="text-xs font-semibold text-text-muted uppercase tracking-wide">
          Intel Queue
          {unresolved.length > 0 && (
            <span className="ml-1.5 px-1.5 py-0.5 rounded-full bg-neon-cyan/10 text-neon-cyan text-xs font-mono">
              {unresolved.length}
            </span>
          )}
        </span>
        <button
          onClick={() => setShowAddForm((v) => !v)}
          className="text-xs px-2.5 py-1 rounded border border-border text-text-muted hover:text-text hover:border-neon-cyan/40 transition-colors"
        >
          {showAddForm ? 'Cancel' : '+ Add manually'}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {showAddForm && campaignId && (
          <ManualIntelEntryForm
            campaignId={campaignId}
            onSave={(item) => {
              setItems((prev) => [item, ...prev]);
              useIntelRevisionStore.getState().bump();
              setShowAddForm(false);
            }}
            onCancel={() => setShowAddForm(false)}
          />
        )}

        {unattributed.length > 0 && (
          <section>
            <button
              className="flex items-center gap-1.5 w-full text-xs font-semibold text-text-muted uppercase tracking-wide mb-2 hover:text-text transition-colors"
              onClick={() => setUnattributedOpen((v) => !v)}
            >
              {unattributedOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
              Unattributed ({unattributed.length})
            </button>
            {unattributedOpen && (
              <div className="space-y-2">
                {unattributed.map((item) => (
                  <IntelQueueCard key={item.id} item={item} onUpdate={handleUpdate} />
                ))}
              </div>
            )}
          </section>
        )}

        {attributed.length > 0 && (
          <section>
            <button
              className="flex items-center gap-1.5 w-full text-xs font-semibold text-text-muted uppercase tracking-wide mb-2 hover:text-text transition-colors"
              onClick={() => setAttributedOpen((v) => !v)}
            >
              {attributedOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
              Attributed — Pending Resolution ({attributed.length})
            </button>
            {attributedOpen && (
              <div className="space-y-2">
                {attributed.map((item) => (
                  <IntelQueueCard key={item.id} item={item} onUpdate={handleUpdate} />
                ))}
              </div>
            )}
          </section>
        )}

        {resolved.length > 0 && (
          <section>
            <button
              className="flex items-center gap-1.5 w-full text-xs font-semibold text-text-muted/60 uppercase tracking-wide mb-2 hover:text-text-muted transition-colors"
              onClick={() => setResolvedOpen((v) => !v)}
            >
              {resolvedOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
              Resolved ({resolved.length})
            </button>
            {resolvedOpen && (
              <div className="space-y-2">
                {resolved.map((item) => (
                  <IntelQueueCard key={item.id} item={item} onUpdate={handleUpdate} />
                ))}
              </div>
            )}
          </section>
        )}

        {unresolved.length === 0 && !showAddForm && (
          <div className="text-center py-8">
            <p className="text-sm text-text-muted/60">No pending intel items</p>
            <p className="text-xs text-text-muted/40 mt-1">
              Intel is generated from netrunning dives and missions, or add items manually.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
