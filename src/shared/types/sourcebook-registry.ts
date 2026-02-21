export interface SourcebookRegistryEntry {
  slug: string;           // e.g. "woodchippers-garage"
  display_name: string;
  publisher: string;
  categories: string[];   // e.g. ["weapons", "gear"]
  is_baseline: boolean;
  consolidated_in?: string; // slug of Interface RED volume that collected this DLC, e.g. "interface-red-vol-3"
}
