import { getStages } from './importStages';
import type { UploadedSourcebook } from '@/state/sourcebookStore';

function sb(over: Partial<UploadedSourcebook>): UploadedSourcebook {
  return {
    id: 'id-1',
    source_name: 'test-book',
    status: 'uploaded',
    game_data_status: 'pending',
    enabled: false,
    error_message: null,
    uploaded_at: '2026-01-01T00:00:00.000Z',
    extraction_categories_done: null,
    extraction_categories_total: null,
    ...over,
  };
}

const pdf = (s: UploadedSourcebook) => getStages(s)[0];
const rag = (s: UploadedSourcebook) => getStages(s)[1];

describe('getStages RAG vectorization stage (#107)', () => {
  it('does not report an error for a legacy/unknown status such as "processing"', () => {
    // Issue #107: the backend placeholder row used status 'processing' while Docling converted.
    const s = sb({ status: 'processing' as never });
    expect(rag(s).state).not.toBe('error');
    expect(rag(s).errorMessage).toBeUndefined();
    expect(pdf(s).state).toBe('in_progress');
  });

  it('shows PDF conversion in progress and RAG pending for "uploaded"', () => {
    const s = sb({ status: 'uploaded' });
    expect(pdf(s).state).toBe('in_progress');
    expect(rag(s).state).toBe('pending');
  });

  it.each(['extracting', 'chunking', 'vectorizing'] as const)('shows RAG in progress for %s', status => {
    expect(rag(sb({ status })).state).toBe('in_progress');
    expect(pdf(sb({ status })).state).toBe('complete');
  });

  it('shows RAG complete for "ready"', () => {
    expect(rag(sb({ status: 'ready' })).state).toBe('complete');
  });

  it('keeps a genuine failure stable and shows its message', () => {
    const s = sb({ status: 'error', error_message: 'boom' });
    expect(rag(s).state).toBe('error');
    expect(rag(s).errorMessage).toBe('boom');
  });
});
