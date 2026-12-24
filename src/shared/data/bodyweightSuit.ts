/** What a Bodyweight Suit is called (#379, Core PDF p.350). One rule for the extraction and the cyberdeck slots (#571). */
const NAME_RE = /\bbodyweight[ \t]{0,3}suit\b/i;
// Supplements print the armor type, e.g. Black Chrome's Lotos Netsuit: "Bodyweight Suit (Body & Head)".
const TYPE_RE = /\bbodyweight[ \t]{0,3}suit[ \t]{0,3}\([ \t]{0,3}body[ \t]{0,3}(?:&|and)[ \t]{0,3}head[ \t]{0,3}\)/i;

const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 2000) : '');

/** True for a Bodyweight Suit row: by name, or by its printed armor type. */
export function isBodyweightSuit(o: Record<string, unknown>): boolean {
  return NAME_RE.test(text(o.name)) || [o.category, o.notes, o.description].some((v) => TYPE_RE.test(text(v)));
}
