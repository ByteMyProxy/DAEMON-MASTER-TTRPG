export type DocumentSourceType = 'pdf' | 'markdown';

export type DocumentStatus =
  | 'uploaded'
  | 'extracting'
  | 'chunking'
  | 'vectorizing'
  | 'ready'
  | 'error';

export type DocumentScope = 'campaign' | 'global';

export interface RAGDocument {
  id: string;
  scope: DocumentScope;
  campaign_id: string | null;   // null for global docs
  source_name: string | null;   // e.g. 'core-rulebook'; null for campaign docs
  filename: string;
  file_hash: string;
  page_count: number;
  file_size_bytes: number;
  uploaded_at: string;
  status: DocumentStatus;
  error_message: string | null;
  source_type: DocumentSourceType;
}

// Legacy aliases for backward compatibility during transition
export type PDFDocument = RAGDocument;
export type PDFStatus = DocumentStatus;

export interface TextChunk {
  id: string;
  document_id: string;
  chunk_index: number;
  content: string;
  page_start: number;
  page_end: number;
  token_count: number;
  section_title?: string;   // H1/H2 header; "Page N" for PDFs
  section_path?: string;    // "H1 > H2" full breadcrumb; undefined for PDFs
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

export type EntityType = 'npc' | 'location' | 'corporation' | 'gear';

/** Valid entity types as a Set, for runtime validation in application code */
export const VALID_ENTITY_TYPES = new Set<EntityType>(['npc', 'location', 'corporation', 'gear']);

export interface NPCProperties {
  role?: string;
  faction?: string;
  stats?: Record<string, number>;
}

export interface LocationProperties {
  district?: string;
  type?: string;
  dangerLevel?: string;
}

export interface CorporationProperties {
  industry?: string;
  size?: string;
  reputation?: string;
}

export interface GearProperties {
  category?: string;
  cost?: string;
  availability?: string;
}

export type EntityProperties = NPCProperties | LocationProperties | CorporationProperties | GearProperties;

export interface Entity {
  id: string;
  document_id: string;
  chunk_id: string | null;
  name: string;
  entity_type: EntityType;
  description: string;
  properties: EntityProperties;
  source_text: string;
  created_at: string;
}

export interface ExtractionResult {
  entities: Array<{
    name: string;
    entity_type: EntityType;
    description: string;
    properties: EntityProperties;
    source_text: string;
  }>;
}

// === Unified Search Types ===

export interface SearchQuery {
  query: string;
  campaign_id?: string;         // optional: omit for global-only search
  max_results?: number;
  entity_types?: EntityType[];
  document_filter?: string;
}

export interface EntitySearchResult {
  entity: Entity;
  match_type: 'name' | 'description';
  relevance: number;
}

export interface UnifiedSearchResult {
  chunks: ChunkResult[];
  entities: EntitySearchResult[];
  query: string;
  total_results: number;
}

/** Alias for acceptance criteria naming */
export type SearchResult = UnifiedSearchResult;
