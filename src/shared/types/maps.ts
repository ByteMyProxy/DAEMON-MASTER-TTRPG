// #50 (plan .omc/02_plans/resolved/issue-50.md Phase 3): the read-only maps API shapes (`GET /api/maps`,
// `GET /api/maps/:documentId/:regionId`). Maps are derived from sourcebook picture regions; ids are the document UUID
// and the 64-hex region id.

export type MapImageStatus = 'pending' | 'ready' | 'failed' | 'too_large';

export interface MapMarker {
  label: string;
  /** Centre as a 0..1 fraction of the map width, from the left. */
  x: number;
  /** Centre as a 0..1 fraction of the map height, from the top. */
  y: number;
}

export interface MapSummary {
  document_id: string;
  region_id: string;
  title: string;
  /** Absolute PDF page (1-based). */
  page: number;
  /** The sourcebook's `source_name`. */
  book: string;
  image_status: MapImageStatus;
  width: number | null;
  height: number | null;
}

export interface MapDetail extends MapSummary {
  labels: string[];
  markers: MapMarker[];
}

export interface MapListResponse {
  maps: MapSummary[];
}
