import { useRef, useState } from 'react';
import { AlertCircle, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useSourcebookStore } from '@/state/sourcebookStore';
import { bestRegistryMatch } from '@/lib/slugMatch';
import registryData from '@shared/data/cyberpunk-red/sourcebook-registry.json';
import type { SourcebookRegistryEntry } from '@shared/types/sourcebook-registry';

const registry = registryData as SourcebookRegistryEntry[];

const SOURCE_NAME_REGEX = /^[a-z0-9-]{1,45}$/;

type FileState = 'pending' | 'uploading' | 'done' | 'error';

interface StagedFile {
  key: string;
  file: File;
  slug: string;
  customSlug: boolean;
  state: FileState;
  errorMsg?: string;
}

function makeKey(file: File): string {
  return `${file.name}-${file.size}`;
}

export function BatchSourcebookUpload() {
  const { uploadSourcebook, startPolling } = useSourcebookStore();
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
        .map(f => ({
          key: makeKey(f),
          file: f,
          slug: bestRegistryMatch(f.name)?.slug ?? '',
          customSlug: false,
          state: 'pending' as const,
        }));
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

  function updateSlug(key: string, slug: string) {
    if (slug === '__custom') {
      setStaged(prev => prev.map(s => s.key === key ? { ...s, slug: '', customSlug: true } : s));
    } else {
      setStaged(prev => prev.map(s => s.key === key ? { ...s, slug } : s));
    }
  }

  async function handleUploadAll() {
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

  const pendingCount = staged.filter(s => s.state === 'pending').length;
  const hasUnsluggedPending = staged.some(
    s => s.state === 'pending' && (!s.slug || s.slug === '__custom' || !SOURCE_NAME_REGEX.test(s.slug))
  );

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
        {staged.map(entry => (
          <div key={entry.key} className="flex items-center gap-2 px-3 py-2 text-xs">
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
                    {registry.map(r => (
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
        ))}
      </div>

      <div className="flex items-center justify-between px-3 py-2 border-t border-border bg-surface">
        {hasUnsluggedPending ? (
          <span className="text-xs text-amber-400 flex items-center gap-1">
            <AlertCircle className="w-3 h-3" />
            Some files need a sourcebook assigned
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
            disabled={uploading || pendingCount === 0 || hasUnsluggedPending}
          >
            <Upload className="w-3 h-3" />
            {uploading ? 'Uploading...' : `Upload ${pendingCount}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
