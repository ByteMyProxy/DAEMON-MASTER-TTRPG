/**
 * One row of the optional sourcebook hint table (`src/shared/data/sourcebook-registry.json`, #255). Hints only suggest
 * a slug and a display name for a known book at upload time; nothing requires a book to be listed, and extraction does
 * not read the table. Read it only through `src/renderer/lib/sourcebookRegistry.ts`.
 */
export interface SourcebookRegistryEntry {
  slug: string;           // e.g. "woodchippers-garage"
  display_name: string;
  publisher: string;
  categories: string[];   // e.g. ["weapons", "gear"]
  consolidated_in?: string; // slug of Interface RED volume that collected this DLC, e.g. "interface-red-vol-3"
}
