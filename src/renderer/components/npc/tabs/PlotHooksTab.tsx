import { useState } from 'react';
import { Plus, X, Square, CheckSquare } from 'lucide-react';
import type { NpcRow, NpcCreatePayload } from '@shared/types/npc';

const DONE_PREFIX = '[x] ';

function isDone(hook: string) {
  return hook.startsWith(DONE_PREFIX);
}

function hookText(hook: string) {
  return isDone(hook) ? hook.slice(DONE_PREFIX.length) : hook;
}

export function PlotHooksTab({
  npc,
  onUpdate,
}: {
  npc: NpcRow;
  onUpdate: (updates: Partial<NpcCreatePayload>) => Promise<void>;
}) {
  const [hooks, setHooks] = useState<string[]>(npc.plot_hooks ?? []);
  const [newHook, setNewHook] = useState('');
  const [saving, setSaving] = useState(false);

  async function save(updated: string[]) {
    setSaving(true);
    try {
      await onUpdate({ plot_hooks: updated });
      setHooks(updated);
    } finally {
      setSaving(false);
    }
  }

  async function addHook() {
    const trimmed = newHook.trim();
    if (!trimmed) return;
    await save([...hooks, trimmed]);
    setNewHook('');
  }

  async function toggleDone(index: number) {
    const updated = hooks.map((h, i) => {
      if (i !== index) return h;
      return isDone(h) ? hookText(h) : `${DONE_PREFIX}${h}`;
    });
    // Move done hooks to end, active hooks to front
    const active = updated.filter((h) => !isDone(h));
    const done = updated.filter((h) => isDone(h));
    await save([...active, ...done]);
  }

  async function removeHook(index: number) {
    await save(hooks.filter((_, i) => i !== index));
  }

  const activeHooks = hooks.filter((h) => !isDone(h));
  const doneHooks = hooks.filter((h) => isDone(h));

  return (
    <div className="p-3 space-y-3">
      <div className="space-y-1.5">
        {activeHooks.length === 0 && doneHooks.length === 0 && (
          <p className="text-xs text-text-muted/50 italic">No plot hooks yet.</p>
        )}
        {activeHooks.map((hook) => {
          const i = hooks.indexOf(hook);
          return (
            <div
              key={i}
              className="flex items-start gap-2 px-2 py-1.5 rounded-sm bg-surface/50 border border-border/50 group"
            >
              <button
                className="mt-0.5 flex-shrink-0 text-text-muted/40 hover:text-neon-cyan/60 transition-colors"
                onClick={() => void toggleDone(i)}
                disabled={saving}
                title="Mark done"
              >
                <Square className="w-3.5 h-3.5" />
              </button>
              <span className="text-sm text-text-primary flex-1">{hook}</span>
              <button
                className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-red-400 flex-shrink-0 transition-opacity p-0.5"
                onClick={() => void removeHook(i)}
                disabled={saving}
                title="Remove hook"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}
      </div>

      {doneHooks.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs text-text-muted/40 font-mono uppercase tracking-wider">Archived</p>
          <div className="space-y-1">
            {doneHooks.map((hook) => {
              const i = hooks.indexOf(hook);
              return (
                <div
                  key={i}
                  className="flex items-start gap-2 px-2 py-1.5 rounded-sm bg-surface/30 border border-border/30 group opacity-60"
                >
                  <button
                    className="mt-0.5 flex-shrink-0 text-neon-cyan/50 hover:text-neon-cyan transition-colors"
                    onClick={() => void toggleDone(i)}
                    disabled={saving}
                    title="Mark active"
                  >
                    <CheckSquare className="w-3.5 h-3.5" />
                  </button>
                  <span className="text-sm text-text-muted line-through flex-1">{hookText(hook)}</span>
                  <button
                    className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-red-400 flex-shrink-0 transition-opacity p-0.5"
                    onClick={() => void removeHook(i)}
                    disabled={saving}
                    title="Remove hook"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex gap-2">
        <input
          className="flex-1 bg-muted border border-border px-2 py-1.5 text-xs text-text-primary focus:outline-none focus:border-neon-cyan/40 rounded-sm"
          placeholder="Add a plot hook..."
          value={newHook}
          onChange={(e) => setNewHook(e.target.value)}
          maxLength={500}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void addHook();
            }
          }}
          disabled={saving}
        />
        <button
          disabled={saving || !newHook.trim()}
          className="p-1.5 border border-neon-cyan/30 text-neon-cyan hover:bg-neon-cyan/10 rounded-sm disabled:opacity-50 flex-shrink-0"
          onClick={() => void addHook()}
          title="Add hook"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
