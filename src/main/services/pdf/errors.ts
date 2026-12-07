/**
 * #273, #423: a converter's markdown passed `MAX_INDEX_MD_BYTES`. `convertAndCompose` maps any instance (Docling or
 * the mupdf fallback) to `over_cap`. The message is fixed text.
 */
export class MdOverCapError extends Error {
  constructor(message = 'converted markdown exceeds MAX_INDEX_MD_BYTES') {
    super(message);
    this.name = 'MdOverCapError';
  }
}
