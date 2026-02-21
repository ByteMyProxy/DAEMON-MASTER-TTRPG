import { useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useSourcebookStore } from '@/state/sourcebookStore';

interface SourcebookUploadProps {
  slug: string;
  displayName: string;
}

export function SourcebookUpload({ slug, displayName }: SourcebookUploadProps) {
  const { uploadSourcebook, startPolling } = useSourcebookStore();
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleFile(file: File) {
    if (!file.name.endsWith('.pdf')) return;
    setUploading(true);
    try {
      const id = await uploadSourcebook(file, slug);
      startPolling(id);
    } catch {
      // Error shown via store
    } finally {
      setUploading(false);
    }
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
    // Reset so same file can be re-uploaded after delete
    e.target.value = '';
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }

  return (
    <div
      className={`border-2 border-dashed rounded-md p-3 text-center transition-colors ${
        dragOver ? 'border-neon-cyan bg-neon-cyan/10' : 'border-border'
      }`}
      onDragOver={e => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      <input
        ref={inputRef}
        type="file"
        accept=".pdf"
        className="hidden"
        onChange={handleChange}
        aria-label={`Upload ${displayName} PDF`}
      />
      <Button
        variant="outline"
        size="sm"
        disabled={uploading}
        onClick={() => inputRef.current?.click()}
        className="gap-1"
      >
        <Upload className="w-3 h-3" />
        {uploading ? 'Uploading...' : 'Import PDF'}
      </Button>
      <p className="text-xs text-text-muted mt-1">or drag & drop</p>
    </div>
  );
}
