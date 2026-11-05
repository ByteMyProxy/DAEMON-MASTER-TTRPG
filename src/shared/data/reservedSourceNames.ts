/** Source names that can never be a sourcebook slug, expansion file name or collection name (#258). */
export const RESERVED_SOURCE_NAMES: ReadonlySet<string> = new Set(['null', 'undefined', 'true', 'false', 'template']);
