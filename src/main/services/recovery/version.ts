// #273 Phase 0: format and algorithm versions (plan .omc/02_plans/resolved/issue-273.md, Phase 0).
// Bumping `SIDECAR_FORMAT` or `RECOVERY_VERSION` makes every existing sidecar recovery-stale (`isSidecarCurrent`), so
// Phase R rebuilds the book on the next boot. Bumping `DOCLING_FORMAT`, `TEXTLAYER_FORMAT` or one of the #333
// conversion versions below makes it conversion-stale (`isConversionCurrent`): startup Phase D re-converts it from
// the kept PDF. They are compared with `===`.

/** `<name>.regions.json` sidecar shape. */
export const SIDECAR_FORMAT = 1;
/** `<name>.docling.md` content (marker grammar, placeholder mode, neutralisation). */
export const DOCLING_FORMAT = 1;
/** `<name>.textlayer.json.gz` codec (appendix §B.1). */
export const TEXTLAYER_FORMAT = 1;
/**
 * The compose/classify/format algorithm, and (#334) the chunking of a nonce book: any change to compose output or to
 * the chunk output of a nonce book bumps it (an output-identical rewrite, e.g. #426, does not). One Phase R pass per
 * value.
 */
export const RECOVERY_VERSION = 6;

/** docling-serve image tag; must equal docker-compose.yml (test). Bump with the pin. */
export const DOCLING_SERVE_VERSION = 'v1.13.0';
/**
 * Docling request options, converter code under pdf/, neutraliseDoclingMd and the placeholder grammar.
 * 2: #423 (the pdf-parse fallback converter replaced by the isolated mupdf page-text child).
 */
export const CONVERTER_VERSION = 2;
/** mupdf text-layer extraction (pdf/textlayer/). Distinct from TEXTLAYER_FORMAT (the gz codec). */
export const TEXTLAYER_VERSION = 1;
/** What an absent stamp means: the stack that wrote every pre-#333 sidecar. History: never edit; bump CONVERTER_VERSION to force. */
export const CONVERSION_BASELINE = Object.freeze({
  converter_kind: 'docling-http', docling_version: 'v1.13.0', converter_version: 1, textlayer_version: 1,
} as const);
