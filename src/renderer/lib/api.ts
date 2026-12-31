import type { NpcRow, NpcCreatePayload, NpcFromBlock, NpcRelationRow, NpcInteractionRow, IntelRow, IntelCreatePayload } from '@shared/types/npc';
import type { MapDetail, MapListResponse } from '@shared/types/maps';
import type { WorldEntry, WorldListResponse, WorldName, WorldSearchResponse, WorldType } from '@shared/world/entries';
import { isHex64, isValidUUID } from '@shared/utils/uuid';

export class ApiError extends Error {
  public data: Record<string, unknown>;

  constructor(public status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.data = data;
  }
}

const BASE_URL = import.meta.env.VITE_API_URL || '';

// Validate VITE_API_URL at startup if set
if (BASE_URL && !/^https?:\/\//.test(BASE_URL)) {
  console.error(
    `[api] Invalid VITE_API_URL: "${BASE_URL}". Must start with http:// or https://. Falling back to same-origin.`
  );
}

export const resolvedBaseUrl = BASE_URL && /^https?:\/\//.test(BASE_URL) ? BASE_URL : '';

// SEC: When ADMIN_TOKEN is configured server-side (network-exposed deployments),
// the frontend must send a matching Bearer token. Set VITE_ADMIN_TOKEN in the
// environment to enable this. In local single-player deployments (no ADMIN_TOKEN),
// this is unused.
// SEC WARNING: VITE_ADMIN_TOKEN is baked into the compiled JS bundle at build time (Vite static
// replacement). Anyone who can load the SPA can extract this token from browser DevTools.
// This is acceptable for localhost single-player deployments. DO NOT use if the app is exposed
// to a network where untrusted parties can reach the frontend. See .env.example for details.
const ADMIN_TOKEN = import.meta.env.VITE_ADMIN_TOKEN || '';

/** Returns auth headers for requests that bypass apiClient (e.g. multipart FormData uploads). */
export function getAuthHeaders(): Record<string, string> {
  if (!ADMIN_TOKEN) return {};
  return { Authorization: `Bearer ${ADMIN_TOKEN}` };
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (ADMIN_TOKEN) headers['Authorization'] = `Bearer ${ADMIN_TOKEN}`;
  const res = await fetch(`${resolvedBaseUrl}${path}`, {
    method,
    credentials: 'same-origin',
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    // SECURITY CONTRACT: Only allowlisted fields are forwarded to ApiError.data.
    // Backend error responses MUST NOT include internal details (stack traces,
    // file paths, SQL queries). The server error handler (server.ts:241-300)
    // enforces this via message whitelist and generic 500 fallback.
    // When adding new fields here, verify the backend only sends safe data.
    const { characterName, validation_errors } = err;
    throw new ApiError(res.status, err.error || res.statusText, {
      ...(characterName !== undefined && { characterName }),
      // validation_errors: string[] from approve-reextracted-item AJV failures — safe to expose
      ...(Array.isArray(validation_errors) && { validation_errors }),
    });
  }
  if (res.status === 204) {
    return undefined as unknown as T;
  }
  return res.json();
}

export const apiClient = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>('GET', path, undefined, signal),
  post: <T>(path: string, body?: unknown, signal?: AbortSignal) => request<T>('POST', path, body, signal),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
  delete: (path: string) => request<void>('DELETE', path),
};

const enc = encodeURIComponent;

// --- Sourcebook import status and recovery (#273) ---

/** 'queued' while the import waits on a slot, 'active' while it runs; absent otherwise (O22, O24). */
export type SourcebookStage = 'queued' | 'active';

/** `GET /api/sourcebooks/:id/status` for an id whose new edition was adopted or rejected (appendix §D.7). */
export interface SourcebookSupersededReply {
  id: string;
  superseded_by: string;
  /** A RECOVERY_WORDS word; never shown verbatim. */
  outcome: string;
}

export type SourcebookStatusReply =
  | SourcebookSupersededReply
  | { id: string; status: string; game_data_status: string; stage?: SourcebookStage };

/** `GET /api/sourcebooks/:id/recovery`: allowlisted words and counts only (plan Phase 6). */
export interface SourcebookRecovery {
  id: string;
  recovery: string;
  recovery_version?: number | null;
  current?: boolean;
  compose?: string;
  partial_reasons?: string[];
  counts?: Record<string, number>;
  hidden_counts?: Record<string, number>;
  regions: Record<string, number>;
  llm_assisted?: number;
  llm_queue?: string;
  page_box_mismatch_pages?: number;
  suppressed_content_words?: number;
  last_upload?: string | null;
  self_test: { result: string; reason: string | null; attempt: number } | null;
  /** #333: booleans only (no path, sha or version string). */
  source_pdf_kept?: boolean;
  conversion_current?: boolean;
  conversion_retry_stopped?: boolean;
  conversion_runs_here?: boolean;
  /** #335: OCR counts only (no text). */
  ocr?: SourcebookOcrCounts | null;
}

export interface SourcebookOcrCounts {
  art: number;
  map_like: number;
  candidate: number;
  recovered: number;
  rejected: number;
  failed: number;
  capped: number;
  waiting: number;
}

export function getSourcebookRecovery(id: string, signal?: AbortSignal): Promise<SourcebookRecovery> {
  return apiClient.get<SourcebookRecovery>(`/api/sourcebooks/${enc(id)}/recovery`, signal);
}

function toQS(params?: Record<string, string | undefined>): string {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) sp.set(k, v);
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

// --- Maps API (#50) ---

export function listMaps(
  params?: { q?: string; documentId?: string; limit?: number },
  signal?: AbortSignal,
): Promise<MapListResponse> {
  return apiClient.get<MapListResponse>(`/api/maps${toQS({
    q: params?.q,
    document_id: params?.documentId,
    limit: params?.limit !== undefined ? String(params.limit) : undefined,
  })}`, signal);
}

/** #438 item 4: fixed text for a map id that is not a v4 UUID plus a 64-hex region id. */
export const MAP_ID_ERROR = 'Invalid map id';

/** #438 item 4: true when the ids can be put in a map URL (v4 UUID document id, 64-hex region id). */
export function isMapImageIds(documentId: unknown, regionId: unknown): boolean {
  return isValidUUID(documentId) && isHex64(regionId);
}

export function getMap(documentId: string, regionId: string, signal?: AbortSignal): Promise<MapDetail> {
  if (!isMapImageIds(documentId, regionId)) return Promise.reject(new Error(MAP_ID_ERROR));
  return apiClient.get<MapDetail>(`/api/maps/${enc(documentId)}/${enc(regionId)}`, signal);
}

/** Image URL for an `<img src>`; only meaningful when `image_status === 'ready'`. Throws `MAP_ID_ERROR` for bad ids. */
export function mapImageUrl(documentId: string, regionId: string): string {
  if (!isMapImageIds(documentId, regionId)) throw new Error(MAP_ID_ERROR);
  return `${resolvedBaseUrl}/api/maps/${enc(documentId)}/${enc(regionId)}/image`;
}

// --- World API (#25) ---

export interface WorldQuery { type?: WorldType; documentId?: string }

export function listWorld(query: WorldQuery, offset: number, signal?: AbortSignal): Promise<WorldListResponse> {
  return apiClient.get<WorldListResponse>(`/api/world/entities${toQS({
    type: query.type, document_id: query.documentId, offset: offset > 0 ? String(offset) : undefined,
  })}`, signal);
}

export function getWorldEntry(id: string, signal?: AbortSignal): Promise<WorldEntry> {
  return apiClient.get<WorldEntry>(`/api/world/entities/${enc(id)}`, signal);
}

export function searchWorld(q: string, query: WorldQuery, signal?: AbortSignal): Promise<WorldSearchResponse> {
  return apiClient.get<WorldSearchResponse>(`/api/world/search${toQS({ q, type: query.type, document_id: query.documentId })}`, signal);
}

export function listWorldNames(): Promise<{ entities: WorldName[] }> {
  return apiClient.get<{ entities: WorldName[] }>('/api/world/names');
}

// --- NPC API ---

export function listNpcs(campaignId: string, params?: {
  search?: string; relationship?: string;
}): Promise<NpcRow[]> {
  return apiClient.get<NpcRow[]>(
    `/api/campaigns/${enc(campaignId)}/npcs${toQS(params)}`
  );
}

export function createNpc(campaignId: string, data: NpcCreatePayload | NpcFromBlock): Promise<NpcRow> {
  return apiClient.post<NpcRow>(`/api/campaigns/${enc(campaignId)}/npcs`, data);
}

export function getNpc(campaignId: string, npcId: string): Promise<NpcRow> {
  return apiClient.get<NpcRow>(`/api/campaigns/${enc(campaignId)}/npcs/${enc(npcId)}`);
}

export function updateNpc(campaignId: string, npcId: string, data: Partial<NpcCreatePayload>): Promise<NpcRow> {
  return apiClient.patch<NpcRow>(
    `/api/campaigns/${enc(campaignId)}/npcs/${enc(npcId)}`, data
  );
}

export function deleteNpc(campaignId: string, npcId: string): Promise<void> {
  return apiClient.delete(`/api/campaigns/${enc(campaignId)}/npcs/${enc(npcId)}`);
}

export function listNpcRelations(campaignId: string, npcId: string): Promise<NpcRelationRow[]> {
  return apiClient.get<NpcRelationRow[]>(
    `/api/campaigns/${enc(campaignId)}/npcs/${enc(npcId)}/relations`
  );
}

export function addNpcRelation(
  campaignId: string, npcId: string, data: Partial<NpcRelationRow>
): Promise<NpcRelationRow> {
  return apiClient.post<NpcRelationRow>(
    `/api/campaigns/${enc(campaignId)}/npcs/${enc(npcId)}/relations`, data
  );
}

export function patchNpcRelation(
  campaignId: string, npcId: string, relationId: string, data: Partial<NpcRelationRow>
): Promise<NpcRelationRow> {
  return apiClient.patch<NpcRelationRow>(
    `/api/campaigns/${enc(campaignId)}/npcs/${enc(npcId)}/relations/${enc(relationId)}`, data
  );
}

export function deleteNpcRelation(
  campaignId: string, npcId: string, relationId: string
): Promise<void> {
  return apiClient.delete(
    `/api/campaigns/${enc(campaignId)}/npcs/${enc(npcId)}/relations/${enc(relationId)}`
  );
}

export function listNpcInteractions(campaignId: string, npcId: string): Promise<NpcInteractionRow[]> {
  return apiClient.get<NpcInteractionRow[]>(
    `/api/campaigns/${enc(campaignId)}/npcs/${enc(npcId)}/interactions`
  );
}

export function addNpcInteraction(
  campaignId: string, npcId: string,
  data: { summary: string; sessionId?: string }
): Promise<NpcInteractionRow> {
  return apiClient.post<NpcInteractionRow>(
    `/api/campaigns/${enc(campaignId)}/npcs/${enc(npcId)}/interactions`, data
  );
}

export function patchNpcInteraction(
  campaignId: string, npcId: string, interactionId: string, summary: string
): Promise<NpcInteractionRow> {
  return apiClient.patch<NpcInteractionRow>(
    `/api/campaigns/${enc(campaignId)}/npcs/${enc(npcId)}/interactions/${enc(interactionId)}`,
    { summary }
  );
}

export function deleteNpcInteraction(
  campaignId: string, npcId: string, interactionId: string
): Promise<void> {
  return apiClient.delete(
    `/api/campaigns/${enc(campaignId)}/npcs/${enc(npcId)}/interactions/${enc(interactionId)}`
  );
}

export function aiCreateNpc(campaignId: string, prompt: string): Promise<NpcRow> {
  return apiClient.post<NpcRow>(`/api/campaigns/${enc(campaignId)}/npcs/generate`, { prompt });
}

export function aiPreviewNpc(campaignId: string, prompt: string): Promise<Partial<NpcCreatePayload>> {
  return apiClient.post<Partial<NpcCreatePayload>>(`/api/campaigns/${enc(campaignId)}/npcs/preview`, { prompt });
}

// --- Intel API ---

export function listIntel(campaignId: string): Promise<IntelRow[]> {
  return apiClient.get<IntelRow[]>(`/api/campaigns/${enc(campaignId)}/intel`);
}

export function createIntel(campaignId: string, data: IntelCreatePayload): Promise<IntelRow> {
  return apiClient.post<IntelRow>(`/api/campaigns/${enc(campaignId)}/intel`, data);
}

export function attributeIntel(campaignId: string, intelId: string, npcId: string): Promise<IntelRow> {
  return apiClient.patch<IntelRow>(
    `/api/campaigns/${enc(campaignId)}/intel/${enc(intelId)}`,
    { attributed_npc_id: npcId }
  );
}

export function unattributeIntel(campaignId: string, intelId: string): Promise<IntelRow> {
  return apiClient.patch<IntelRow>(
    `/api/campaigns/${enc(campaignId)}/intel/${enc(intelId)}`,
    { attributed_npc_id: null }
  );
}

export function resolveIntel(campaignId: string, intelId: string): Promise<IntelRow> {
  return apiClient.patch<IntelRow>(
    `/api/campaigns/${enc(campaignId)}/intel/${enc(intelId)}`,
    { resolved: true }
  );
}

export function deleteIntel(campaignId: string, intelId: string): Promise<void> {
  return apiClient.delete(`/api/campaigns/${enc(campaignId)}/intel/${enc(intelId)}`);
}
