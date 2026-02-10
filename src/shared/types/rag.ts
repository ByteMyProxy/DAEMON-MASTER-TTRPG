export interface PDFDocument {
  id: string;
  campaign_id: string;
  filename: string;
  file_hash: string;
  page_count: number;
  file_size_bytes: number;
  uploaded_at: string;
  status: PDFStatus;
  error_message: string | null;
}

export type PDFStatus =
  | 'uploaded'
  | 'extracting'
  | 'chunking'
  | 'vectorizing'
  | 'ready'
  | 'error';

export interface TextChunk {
  id: string;
  document_id: string;
  chunk_index: number;
  content: string;
  page_start: number;
  page_end: number;
  token_count: number;
}

export interface ChunkMetadata {
  document_id: string;
  chunk_index: number;
  page_start: number;
  page_end: number;
  filename: string;
}

export interface ChunkResult {
  chunk_id: string;
  content: string;
  score: number;
  metadata: ChunkMetadata;
}
