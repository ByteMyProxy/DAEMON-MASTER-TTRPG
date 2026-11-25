// #273 Phase 0: format and algorithm versions (plan .omc/02_plans/resolved/issue-273.md, Phase 0).
// Bumping any of these makes every existing sidecar stale (`isSidecarCurrent`, appendix §H.0), so Phase R
// rebuilds the book on the next boot. They are integers compared with `===`.

/** `<name>.regions.json` sidecar shape. */
export const SIDECAR_FORMAT = 1;
/** `<name>.docling.md` content (marker grammar, placeholder mode, neutralisation). */
export const DOCLING_FORMAT = 1;
/** `<name>.textlayer.json.gz` codec (appendix §B.1). */
export const TEXTLAYER_FORMAT = 1;
/** The compose/classify/format algorithm; one Phase R pass per value. */
export const RECOVERY_VERSION = 3;
