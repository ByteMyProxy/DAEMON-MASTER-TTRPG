/** Source names that can never be a sourcebook slug, expansion file name or collection name (#258). */
export const RESERVED_SOURCE_NAMES: ReadonlySet<string> = new Set(['null', 'undefined', 'true', 'false', 'template']);

/**
 * Names refused at the import entry points (POST /api/sourcebooks/import, global POST /api/rag/upload).
 * 'gamedata' is the internal game-data RAG collection (VectorizationService.syncGameData writes to
 * global_gamedata_chunks), so a sourcebook named 'gamedata' would share it and deleting that sourcebook would wipe the
 * game-data index. It must stay valid for getCollectionName, so it is deliberately NOT in RESERVED_SOURCE_NAMES.
 */
export const RESERVED_IMPORT_NAMES: ReadonlySet<string> = new Set([...RESERVED_SOURCE_NAMES, 'gamedata']);
