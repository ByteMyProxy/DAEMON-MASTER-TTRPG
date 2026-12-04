// #50 (plan .omc/02_plans/resolved/issue-50.md Phase 3): the read-only maps API shapes (`GET /api/maps`,
// `GET /api/maps/:documentId/:regionId`). Maps are derived from sourcebook picture regions; ids are the document UUID
// and the 64-hex region id.

import type { MapArea } from '../utils/mapMarkers.js';

export type MapImageStatus = 'pending' | 'ready' | 'failed' | 'too_large';

export interface MapMarker {
  label: string;
  /** Centre as a 0..1 fraction of the map width, from the left. */
  x: number;
  /** Centre as a 0..1 fraction of the map height, from the top. */
  y: number;
  /** #339: the linked legend entry's name (<= 60 code points, cleaned). */
  name?: string;
  /** #339: the book page the legend entry refers to (1..9999). */
  ref_page?: number;
  /** #339: the nearest non-legend map label (<= 40 code points, cleaned). */
  near?: string;
  /** #339: coarse area within the extent of the map's markers. */
  area?: MapArea;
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
