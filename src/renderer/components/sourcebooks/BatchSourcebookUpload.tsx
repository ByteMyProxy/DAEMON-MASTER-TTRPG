import { useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { AlertCircle, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { selectListState, useSourcebookStore } from '@/state/sourcebookStore';
import {
  deriveSlug, findHint, registryHints, rowConfirm, uploadBlocked, uploadBlockedCause, isConfirmed,
  type BlockedCause, type Confirm, type MatchKind, type PendingRow,
} from '@/lib/sourcebookRegistry';
import type { SourcebookRegistryEntry } from '@shared/types/sourcebook-registry';

type FileState = 'pending' | 'uploading' | 'done' | 'error';

interface StagedFile {
  key: string;
  file: File;
  slug: string;
  customSlug: boolean;
  /** The matched or chosen hint; null when none. */
  hint: SourcebookRegistryEntry | null;
  /** How the slug was derived from the filename; null after a manual choice (F4). */
  kind: MatchKind | null;
  /** True once the user picked or typed a slug. */
  manual: boolean;
  /** The confirmation the user ticked (S1d); counts only while it equals the row's current rowConfirm. */
  confirmed: Confirm | null;
  state: FileState;
  errorMsg?: string;
}

/** A8: one fixed message per blocked cause. */
const BLOCKED_TEXT: Record<BlockedCause, string> = {
  loading: 'Checking imported sourcebooks...',
  slug: 'Some files need a valid sourcebook slug',
  duplicate: 'Two files use the same sourcebook slug',
  confirm: 'Tick the confirmation for each marked file',
};

const NOT_MATCHED_NOTE = 'Not matched to a known book; if this is the Core Rulebook, choose it from the list';

function confirmText(c: Confirm): string {
  if (c.reason === 'replace') return `Replace ${c.name}`;
  if (c.reason === 'core') return 'Import as the Core Rulebook';
  return `Import as ${c.name} (could not check imported books)`;
}

function gateRow(s: StagedFile): PendingRow {
  return { slug: s.slug, fileName: s.file.name, kind: s.kind, confirmed: s.confirmed };
}

function makeKey(file: File): string {
  return `${file.name}-${file.size}`;
}

export function BatchSourcebookUpload() {
  const { uploadSourcebook, startPolling } = useSourcebookStore();
  const listState = useSourcebookStore(useShallow(selectListState));
  const [staged, setStaged] = useState<StagedFile[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  function addFiles(files: FileList | File[]) {
    const incoming = Array.from(files);
    const pdfs = incoming.filter(
      f => f.name.toLowerCase().endsWith('.pdf') && f.type === 'application/pdf'
    );
    setStaged(prev => {
      const existingKeys = new Set(prev.map(s => makeKey(s.file)));
      const newEntries: StagedFile[] = pdfs
        .filter(f => !existingKeys.has(makeKey(f)))
        .map(f => {
          const d = deriveSlug(f.name);
          return {
            key: makeKey(f),
            file: f,
            slug: d.slug,
            customSlug: false,
            hint: d.hint,
            kind: d.kind,
            manual: false,
            confirmed: null,
            state: 'pending' as const,
          };
        });
      return [...prev, ...newEntries];
    });
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    if (e.target.files) addFiles(e.target.files);
    e.target.value = '';
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    addFiles(e.dataTransfer.files);
  }

  function removeStaged(key: string) {
    setStaged(prev => prev.filter(s => s.key !== key));
  }

  // F4: any dropdown/custom change is an explicit choice: kind null, hint = the chosen entry, tick cleared.
  function updateSlug(key: string, slug: string) {
    if (slug === '__custom') {
      setStaged(prev => prev.map(s => s.key === key ? { ...s, slug: '', customSlug: true, hint: null, kind: null, manual: true, confirmed: null } : s));
    } else {
      setStaged(prev => prev.map(s => s.key === key ? { ...s, slug, hint: findHint(slug) ?? null, kind: null, manual: true, confirmed: null } : s));
    }
  }

  // S1d: the tick stores the {reason, name} the user saw.
  function toggleConfirm(key: string, checked: boolean) {
    setStaged(prev => prev.map(s => s.key === key
      ? { ...s, confirmed: checked ? rowConfirm(gateRow(s), listState) : null }
      : s));
  }

  async function handleUploadAll() {
    // I-1: re-check against live store state, never a value from the last render.
    const pendingRows = staged.filter(s => s.state === 'pending').map(gateRow);
    if (uploadBlocked(pendingRows, selectListState(useSourcebookStore.getState()))) return;
    setUploading(true);
    for (const entry of staged) {
      if (entry.state !== 'pending' || !entry.slug) continue;
      setStaged(prev => prev.map(s => s.key === entry.key ? { ...s, state: 'uploading' } : s));
      try {
        const id = await uploadSourcebook(entry.file, entry.slug);
        startPolling(id);
        setStaged(prev => prev.map(s => s.key === entry.key ? { ...s, state: 'done' } : s));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Upload failed';
        setStaged(prev =>
          prev.map(s => s.key === entry.key ? { ...s, state: 'error', errorMsg: msg } : s)
        );
      }
    }
    setUploading(false);
    // Remove completed entries; leave errors so user can see what failed
    setStaged(prev => prev.filter(s => s.state !== 'done'));
  }

  const pending = staged.filter(s => s.state === 'pending');
  const pendingCount = pending.length;
  const blockedCause = uploadBlockedCause(pending.map(gateRow), listState);

  if (staged.length === 0) {
    return (
      <div
        className={`border-2 border-dashed rounded-md p-3 mb-4 text-center transition-colors cursor-pointer ${
          dragOver ? 'border-neon-cyan bg-neon-cyan/10' : 'border-border hover:border-border/80'
        }`}
        onDragOver={e => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={e => e.key === 'Enter' && inputRef.current?.click()}
        aria-label="Drop multiple PDFs or click to browse for batch import"
      >
        <input
          ref={inputRef}
          type="file"
          accept=".pdf"
          multiple
          className="hidden"
          onChange={handleChange}
          aria-label="Select multiple PDF files to import"
        />
        <div className="flex items-center justify-center gap-2 text-text-muted">
          <Upload className="w-4 h-4" />
          <span className="text-sm">Drop multiple PDFs or click to batch import</span>
        </div>
      </div>
    );
  }

  return (
    <div className="border border-border rounded-md mb-4 overflow-hidden">
      <div
        className={`px-3 py-2 border-b border-border transition-colors ${
          dragOver ? 'bg-neon-cyan/10' : 'bg-surface'
        }`}
        onDragOver={e => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".pdf"
          multiple
          className="hidden"
          onChange={handleChange}
          aria-label="Select multiple PDF files to import"
        />
        <div className="flex items-center justify-between">
          <span className="text-xs text-text-muted">
            Batch import — {staged.length} file{staged.length !== 1 ? 's' : ''} queued
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="text-xs h-6"
            onClick={() => inputRef.current?.click()}
          >
            <Upload className="w-3 h-3 mr-1" />
            Add more
          </Button>
        </div>
      </div>

      <div className="divide-y divide-border">
        {staged.map(entry => {
          const needed = entry.state === 'pending' ? rowConfirm(gateRow(entry), listState) : null;
          // F4: a manual choice shows the chosen hint's name or no note.
          const note = entry.state !== 'pending' ? null
            : entry.manual ? (entry.hint ? `Chosen: ${entry.hint.display_name}` : null)
            : entry.hint ? `Matched to ${entry.hint.display_name}` : NOT_MATCHED_NOTE;
          const derivedOption = entry.slug !== '' && findHint(entry.slug) === undefined;
          return (
          <div key={entry.key} className="px-3 py-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="flex-1 truncate text-text min-w-0" title={entry.file.name}>
              {entry.file.name}
            </span>
            {entry.state === 'pending' && (
              entry.customSlug
                ? (
                  <input
                    type="text"
                    autoFocus
                    value={entry.slug}
                    placeholder="my-sourcebook-slug"
                    onChange={e => updateSlug(entry.key, e.target.value)}
                    className="text-xs bg-surface border border-border rounded px-1 py-0.5 text-text shrink-0 w-[200px]"
                    aria-label={`Custom sourcebook slug for ${entry.file.name}`}
                  />
                ) : (
                  <select
                    value={entry.slug}
                    onChange={e => updateSlug(entry.key, e.target.value)}
                    className="text-xs bg-surface border border-border rounded px-1 py-0.5 text-text shrink-0 max-w-[200px]"
                    aria-label={`Sourcebook for ${entry.file.name}`}
                  >
                    <option value="">— select sourcebook —</option>
                    {derivedOption && <option value={entry.slug}>{entry.slug}</option>}
                    {registryHints().map(r => (
                      <option key={r.slug} value={r.slug}>{r.display_name}</option>
                    ))}
                    <option value="__custom">Custom slug...</option>
                  </select>
                )
            )}
            {entry.state === 'uploading' && (
              <span className="text-neon-cyan shrink-0">Uploading...</span>
            )}
            {entry.state === 'done' && (
              <span className="text-neon-green shrink-0">Done</span>
            )}
            {entry.state === 'error' && (
              <span
                className="text-danger flex items-center gap-1 shrink-0"
                title={entry.errorMsg}
              >
                <AlertCircle className="w-3 h-3" />
                Error
              </span>
            )}
            {entry.state !== 'uploading' && (
              <button
                onClick={() => removeStaged(entry.key)}
                className="text-text-muted hover:text-text shrink-0 ml-1"
                aria-label={`Remove ${entry.file.name}`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {note && <p className="mt-1 text-text-muted">{note}</p>}
          {needed && (
            <label className="mt-1 flex items-start gap-1.5 text-amber-400 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={isConfirmed(gateRow(entry), listState)}
                onChange={e => toggleConfirm(entry.key, e.target.checked)}
                disabled={uploading}
              />
              <span>
                {confirmText(needed)}
                {needed.reason === 'replace' && (
                  <span className="block text-text-muted">This replaces the imported book with this file as a new edition.</span>
                )}
              </span>
            </label>
          )}
          </div>
          );
        })}
      </div>

      <div className="flex items-center justify-between px-3 py-2 border-t border-border bg-surface">
        {pendingCount > 0 && blockedCause ? (
          <span className="text-xs text-amber-400 flex items-center gap-1">
            <AlertCircle className="w-3 h-3" />
            {BLOCKED_TEXT[blockedCause]}
          </span>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="text-xs h-7"
            onClick={() => setStaged([])}
            disabled={uploading}
          >
            Clear
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="text-xs h-7 gap-1"
            onClick={handleUploadAll}
            disabled={uploading || pendingCount === 0 || blockedCause !== null}
          >
            <Upload className="w-3 h-3" />
            {uploading ? 'Uploading...' : `Upload ${pendingCount}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
